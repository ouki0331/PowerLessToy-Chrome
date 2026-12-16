/**
 * High-level Dictionary Service (DICT-LOOKUP-001, DICT-SETTINGS-001, DICT-AI-001)
 *
 * Responsibilities:
 * - Settings & BYOK API key management (with strict boundary isolation).
 * - Multi-layer search orchestration (command parse -> language detect -> indexed lookup).
 * - Optional on-demand BYOK AI context explanations (with local caching).
 */

import {
  DEFAULT_DICT_SETTINGS,
  DICT_SETTINGS_STORAGE_KEY,
  DICT_AI_KEY_STORAGE_KEY,
  DICT_AI_MODELS_CACHE_KEY
} from "./dict-constants.js";
import { parseDictCommand, detectLanguage } from "./lang-detector.js";
import {
  lookupWord,
  lookupEnglishToJapanese,
  ensureReverseIndexForPack,
  getInstalledPacks,
  installPack,
  installPackFromChunks,
  uninstallPack,
  getAiCache,
  setAiCache,
  clearAiCache,
  addHistory,
  clearHistory,
  computeStringSha256
} from "./dict-db.js";

const memoryStorage = new Map();

/**
 * Storage helpers supporting chrome.storage.local, localStorage, or in-memory fallback
 */
async function getStorageItem(key) {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      const res = await chrome.storage.local.get(key);
      return res?.[key];
    } catch {}
  }
  try {
    if (typeof localStorage !== "undefined") {
      const item = localStorage.getItem(key);
      if (item !== null && item !== undefined) return JSON.parse(item);
    }
  } catch {}
  return memoryStorage.get(key);
}

async function setStorageItem(key, value) {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
    try {
      await chrome.storage.local.set({ [key]: value });
      return;
    } catch {}
  }
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, JSON.stringify(value));
      return;
    }
  } catch {}
  memoryStorage.set(key, value);
}

/**
 * Get current dictionary settings.
 */
export async function getDictSettings() {
  const stored = await getStorageItem(DICT_SETTINGS_STORAGE_KEY);
  if (!stored || typeof stored !== "object") {
    return { ...DEFAULT_DICT_SETTINGS };
  }
  const merged = {
    ...DEFAULT_DICT_SETTINGS,
    ...stored,
    installedPacks: {
      ...DEFAULT_DICT_SETTINGS.installedPacks,
      ...(stored.installedPacks || {})
    }
  };
  const provider = merged.aiProvider || "gemini";
  if (provider === "gemini" && merged.aiModel === "gemini-1.5-flash") {
    merged.aiModel = "gemini-2.5-flash";
  }
  if (!stored.translateModel || !String(stored.translateModel).trim()) {
    merged.translateModel = provider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash-lite";
  }
  if (!["all", "free", "paid"].includes(merged.modelTierFilter)) {
    merged.modelTierFilter = "all";
  }
  merged.ttsEngine = merged.ttsEngine === "server" ? "server" : "browser";
  merged.ttsBrowserVoiceEn = typeof merged.ttsBrowserVoiceEn === "string" ? merged.ttsBrowserVoiceEn : "";
  merged.ttsBrowserVoiceJa = typeof merged.ttsBrowserVoiceJa === "string" ? merged.ttsBrowserVoiceJa : "";
  merged.ttsServerUrl = (typeof merged.ttsServerUrl === "string" && merged.ttsServerUrl.trim())
    ? merged.ttsServerUrl.trim()
    : DEFAULT_DICT_SETTINGS.ttsServerUrl;
  merged.ttsServerVoiceEn = (typeof merged.ttsServerVoiceEn === "string" && merged.ttsServerVoiceEn.trim())
    ? merged.ttsServerVoiceEn.trim()
    : DEFAULT_DICT_SETTINGS.ttsServerVoiceEn;
  merged.ttsServerVoiceJa = (typeof merged.ttsServerVoiceJa === "string" && merged.ttsServerVoiceJa.trim())
    ? merged.ttsServerVoiceJa.trim()
    : DEFAULT_DICT_SETTINGS.ttsServerVoiceJa;
  merged.ttsServerModel = (typeof merged.ttsServerModel === "string" && merged.ttsServerModel.trim())
    ? merged.ttsServerModel.trim()
    : DEFAULT_DICT_SETTINGS.ttsServerModel;
  const parsedSpeed = Number(merged.ttsSpeed);
  merged.ttsSpeed = Number.isFinite(parsedSpeed) ? Math.min(2.0, Math.max(0.5, parsedSpeed)) : DEFAULT_DICT_SETTINGS.ttsSpeed;
  return merged;
}

/**
 * Save dictionary settings.
 */
export async function saveDictSettings(patch) {
  const current = await getDictSettings();
  const safePatch = patch && typeof patch === "object" ? { ...patch } : {};
  if (safePatch.ttsEngine !== undefined) {
    safePatch.ttsEngine = safePatch.ttsEngine === "server" ? "server" : "browser";
  }
  if (safePatch.ttsSpeed !== undefined) {
    const parsedSpeed = Number(safePatch.ttsSpeed);
    safePatch.ttsSpeed = Number.isFinite(parsedSpeed)
      ? Math.min(2.0, Math.max(0.5, parsedSpeed))
      : current.ttsSpeed;
  }
  const updated = {
    ...current,
    ...safePatch,
    installedPacks: {
      ...current.installedPacks,
      ...(safePatch.installedPacks || {})
    }
  };
  await setStorageItem(DICT_SETTINGS_STORAGE_KEY, updated);
  return updated;
}

/**
 * BYOK AI Key accessors (strictly segregated from general settings).
 */
export async function getAiApiKey() {
  return (await getStorageItem(DICT_AI_KEY_STORAGE_KEY)) || "";
}

export async function getAiApiKeyStatus() {
  const key = await getAiApiKey();
  return { hasKey: Boolean(key) };
}

export async function saveAiApiKey(key) {
  await setStorageItem(DICT_AI_KEY_STORAGE_KEY, (key || "").trim());
  return true;
}

/**
 * Execute dictionary search.
 */
export async function searchDictionary(rawQuery, { context = "", htmlLang = "" } = {}) {
  const settings = await getDictSettings();

  // 1. If dictionary is disabled, return early
  if (!settings.enabled) {
    return {
      isEnabled: false,
      query: rawQuery,
      entries: [],
      message: "Dictionary module is currently disabled. Enable it in Settings → Dictionary."
    };
  }

  // 2. Parse command prefix (e.g. "dict ja <word>", "dict en <word>", "辞書 <word>")
  const cmd = parseDictCommand(rawQuery);
  const targetWord = cmd.query;
  if (!targetWord) {
    return { isEnabled: true, query: "", entries: [], message: "" };
  }

  // 3. Language detection
  const detection = detectLanguage(targetWord, {
    context,
    htmlLang,
    explicitLang: cmd.explicitLang || (settings.defaultSourceLang !== "auto" ? settings.defaultSourceLang : null)
  });

  // 4. Handle unsupported languages (e.g. Chinese)
  if (!detection.supported) {
    return {
      isEnabled: true,
      query: targetWord,
      detectedLang: detection.lang,
      supported: false,
      entries: [],
      message: detection.message || "This language is not supported in the offline dictionary."
    };
  }

  const lang = detection.lang;
  const installedPacks = await getInstalledPacks();
  const toPackInfo = (p) => (p ? {
    packId: p.packId,
    name: p.name,
    source: p.source,
    license: p.license,
    attribution: p.attribution
  } : null);

  if (lang === "en") {
    const enPack = installedPacks.find((p) => p.language === "en" || p.packId === "en_wordnet");
    const jaPack = installedPacks.find((p) => p.language === "ja" || p.packId === "ja_jmdict");

    if (!enPack && !jaPack) {
      return {
        isEnabled: true,
        query: targetWord,
        detectedLang: lang,
        supported: true,
        packInstalled: false,
        entries: [],
        enJaEntries: [],
        enEnEntries: [],
        hasEnJa: false,
        hasEnEn: false,
        message: "The English (WordNet) or Japanese (JMdict) dictionary pack is not installed yet. You can install it from Settings → Dictionary."
      };
    }

    if (jaPack && !jaPack.reverseIndexed) {
      await ensureReverseIndexForPack(jaPack.packId);
    }

    const [enEnEntries, enJaEntries] = await Promise.all([
      enPack ? lookupWord(targetWord, { lang: "en", limit: 10 }) : Promise.resolve([]),
      jaPack ? lookupEnglishToJapanese(targetWord, { limit: 10 }) : Promise.resolve([])
    ]);

    const entries = enEnEntries.length > 0 ? enEnEntries : enJaEntries;
    if (enEnEntries.length > 0 || enJaEntries.length > 0) {
      addHistory(targetWord, lang).catch(() => {});
    }

    const enPackInfo = toPackInfo(enPack);
    const jaPackInfo = toPackInfo(jaPack);

    return {
      isEnabled: true,
      query: targetWord,
      detectedLang: lang,
      ambiguous: detection.ambiguous,
      supported: true,
      packInstalled: true,
      packInfo: enPackInfo || jaPackInfo,
      enPackInfo,
      jaPackInfo,
      entries,
      enJaEntries,
      enEnEntries,
      hasEnJa: enJaEntries.length > 0,
      hasEnEn: enEnEntries.length > 0
    };
  }

  const packForLang = installedPacks.find((p) => p.language === lang || (lang === "ja" && p.packId === "ja_jmdict"));

  // 5. If pack is not installed, prompt user to install it
  if (!packForLang) {
    const langName = lang === "ja" ? "Japanese (JMdict)" : "English (WordNet)";
    return {
      isEnabled: true,
      query: targetWord,
      detectedLang: lang,
      supported: true,
      packInstalled: false,
      entries: [],
      message: `The ${langName} dictionary pack is not installed yet. You can install it from Settings → Dictionary.`
    };
  }

  // 6. Point lookup in IndexedDB
  const rawMatches = await lookupWord(targetWord, { lang, limit: 10 });
  const matches = lang === "ja"
    ? rawMatches.map((entry) => ({ ...entry, direction: "ja-en" }))
    : rawMatches;

  // Record lookup history
  if (matches.length > 0) {
    addHistory(targetWord, lang).catch(() => {});
  }

  return {
    isEnabled: true,
    query: targetWord,
    detectedLang: lang,
    ambiguous: detection.ambiguous,
    supported: true,
    packInstalled: true,
    packInfo: toPackInfo(packForLang),
    entries: matches
  };
}

/**
 * On-demand BYOK AI Context Explanation (DICT-AI-001)
 * Strictly bounded: sends only target word, language, max 1 surrounding sentence, and dictionary glosses.
 */
export async function explainWithAi({
  word,
  language,
  contextSentence = "",
  definitions = [],
  modelOverride = "",
  allowFallback = true
}) {
  const settings = await getDictSettings();
  if (!settings.enabled || !settings.aiEnabled) {
    throw new Error("AI context explanation is disabled in Dictionary Settings.");
  }

  const apiKey = await getAiApiKey();
  if (!apiKey) {
    throw new Error("No API key configured. Please enter your API key in Settings → Dictionary.");
  }

  const provider = settings.aiProvider || "gemini";
  const override = typeof modelOverride === "string" ? modelOverride.trim() : "";
  const model = override || settings.aiModel || (provider === "gemini" ? "gemini-2.5-flash" : "gpt-4o-mini");

  const boundedSentence = (contextSentence || "").trim().slice(0, 300);
  const cachePayload = `${provider}_${model}_${word}_${boundedSentence}`;
  const cacheKey = await computeStringSha256(cachePayload);

  // Check local cache first
  const cached = await getAiCache(cacheKey);
  if (cached) {
    return { text: cached, cached: true, provider, model };
  }

  const prompt = [
    `You are a concise linguistic dictionary assistant.`,
    `Explain the meaning, nuance, and contextual usage of the word "${word}" in the given context.`,
    `Language: ${language}`,
    boundedSentence ? `Surrounding sentence: "${boundedSentence}"` : "",
    definitions.length > 0 ? `Dictionary definitions: ${definitions.join("; ")}` : "",
    `Keep your explanation concise (2 to 3 sentences maximum), focusing on the exact contextual meaning.`
  ].filter(Boolean).join("\n");

  let explanationText = "";
  let usedModel = model;
  let autoSwitchedFrom = "";

  if (provider === "gemini") {
    const geminiResult = await executeGeminiWithFallback({
      primaryModel: model,
      apiKey,
      prompt,
      maxOutputTokens: 250,
      temperature: 0.2,
      allowFallback,
      isExplicitOverride: Boolean(override),
      settingsField: "aiModel",
      defaultFallbackText: "No explanation returned."
    });
    explanationText = geminiResult.text;
    usedModel = geminiResult.model;
    autoSwitchedFrom = geminiResult.autoSwitchedFrom || "";
  } else {
    // OpenAI fallback
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are a concise linguistic dictionary assistant." },
          { role: "user", content: prompt }
        ],
        max_tokens: 250,
        temperature: 0.2
      })
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`OpenAI API error (${res.status}): ${errBody.slice(0, 150)}`);
    }
    const data = await res.json();
    explanationText = data.choices?.[0]?.message?.content?.trim() || "No explanation returned.";
  }

  // Save to local cache under the model that actually produced the response
  const finalCacheKey = usedModel === model
    ? cacheKey
    : await computeStringSha256(`${provider}_${usedModel}_${word}_${boundedSentence}`);
  await setAiCache(finalCacheKey, explanationText);

  const response = { text: explanationText, cached: false, provider, model: usedModel };
  if (autoSwitchedFrom) {
    response.autoSwitchedFrom = autoSwitchedFrom;
  }
  return response;
}

const RECOMMENDED_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-3.8-flash",
  "gemini-2.0-flash",
  "gemini-4-hydrogen",
  "gemini-2.5-pro"
];

const RECOMMENDED_OPENAI_MODELS = [
  "gpt-4o-mini",
  "gpt-4o",
  "gpt-4.1-mini",
  "gpt-4.1"
];

const GEMINI_NON_TEXT_SPECIALIZED_RE = /(?:tts|image|omni|robotics|transcribe|vision|embedding|aqa|veo|lyria|banana)/i;
const GEMINI_BUILTIN_FALLBACKS = [
  "gemini-2.5-flash-lite",
  "gemini-2.5-flash",
  "gemini-2.0-flash"
];
const MAX_FALLBACK_CANDIDATES = 5;
const MAX_RUNTIME_ATTEMPTS = 4;

function getQuotaStatusRank(model) {
  if (model?.quotaStatus === "verified") return 0;
  if (model?.quotaStatus === "unavailable") return 2;
  return 1;
}

function compareModelsByQuotaAndTier(a, b, provider = "gemini") {
  const rankDiff = getQuotaStatusRank(a) - getQuotaStatusRank(b);
  if (rankDiff !== 0) return rankDiff;

  if (provider === "gemini") {
    if (Boolean(a.highQuota) !== Boolean(b.highQuota)) {
      return a.highQuota ? -1 : 1;
    }
    const idxA = RECOMMENDED_GEMINI_MODELS.indexOf(a.id);
    const idxB = RECOMMENDED_GEMINI_MODELS.indexOf(b.id);
    if (idxA !== -1 && idxB !== -1) return idxA - idxB;
    if (idxA !== -1) return -1;
    if (idxB !== -1) return 1;
    if (a.tier !== b.tier) return a.tier === "free" ? -1 : 1;
    return String(a.id || "").localeCompare(String(b.id || ""));
  }

  const idxA = RECOMMENDED_OPENAI_MODELS.indexOf(a.id);
  const idxB = RECOMMENDED_OPENAI_MODELS.indexOf(b.id);
  if (idxA !== -1 && idxB !== -1) return idxA - idxB;
  if (idxA !== -1) return -1;
  if (idxB !== -1) return 1;
  return String(a.id || "").localeCompare(String(b.id || ""));
}

/**
 * Classify an AI model ID into pricing/quota tiers.
 */
export function classifyModelTier(modelId, provider = "gemini") {
  const id = String(modelId || "").toLowerCase();
  if (provider === "openai") {
    return { tier: "paid", highQuota: false };
  }
  if (provider === "gemini") {
    if (GEMINI_NON_TEXT_SPECIALIZED_RE.test(id)) {
      return { tier: "paid", highQuota: false };
    }
    if (id.includes("flash-lite")) {
      return { tier: "free", highQuota: true };
    }
    if (id.includes("flash") || id.includes("hydrogen")) {
      return { tier: "free", highQuota: false };
    }
    return { tier: "paid", highQuota: false };
  }
  return { tier: "paid", highQuota: false };
}

/**
 * Filter a list of enriched models by tier ("all" | "free" | "paid"),
 * excluding unavailable models in "free" mode (unless all are unavailable)
 * and sorting verified models to the top.
 */
export function filterModelsByTier(models, tierFilter = "all") {
  if (!Array.isArray(models)) return [];
  let filtered;
  if (tierFilter === "free") {
    const freeModels = models.filter((m) => m && m.tier === "free");
    const availableFree = freeModels.filter((m) => m.quotaStatus !== "unavailable");
    filtered = availableFree.length > 0 ? availableFree : freeModels;
  } else if (tierFilter === "paid") {
    filtered = models.filter((m) => m && m.tier === "paid");
  } else {
    filtered = models.filter(Boolean);
  }
  return [...filtered].sort((a, b) => getQuotaStatusRank(a) - getQuotaStatusRank(b));
}

/**
 * Build up to 5 ordered candidate models for runtime fallback:
 * primaryModel -> verified working models -> free highQuota -> free standard -> built-in fallbacks.
 * Skips fallback candidates already marked quotaStatus === "unavailable".
 */
export function buildFallbackCandidates(primaryModel, cachedModels = [], provider = "gemini") {
  const candidates = [];
  const seen = new Set();
  const list = Array.isArray(cachedModels)
    ? cachedModels.filter((m) => m && typeof m.id === "string" && m.id.trim())
    : [];
  const unavailableIds = new Set(
    list.filter((m) => m.quotaStatus === "unavailable").map((m) => m.id)
  );

  const primary = typeof primaryModel === "string" ? primaryModel.trim() : "";
  if (primary) {
    candidates.push(primary);
    seen.add(primary);
  }

  const pushIfEligible = (modelId) => {
    if (candidates.length >= MAX_FALLBACK_CANDIDATES) return;
    if (!modelId || seen.has(modelId) || unavailableIds.has(modelId)) return;
    seen.add(modelId);
    candidates.push(modelId);
  };

  const verified = list.filter((m) => m.quotaStatus === "verified");
  verified.sort((a, b) => compareModelsByQuotaAndTier(a, b, provider));
  for (const m of verified) {
    pushIfEligible(m.id);
  }

  if (provider === "gemini") {
    for (const m of list) {
      if (m.tier === "free" && m.highQuota && m.quotaStatus !== "unavailable") {
        pushIfEligible(m.id);
      }
    }
    for (const m of list) {
      if (m.tier === "free" && !m.highQuota && m.quotaStatus !== "unavailable") {
        pushIfEligible(m.id);
      }
    }
    for (const id of GEMINI_BUILTIN_FALLBACKS) {
      pushIfEligible(id);
    }
  }

  return candidates.slice(0, MAX_FALLBACK_CANDIDATES);
}

/**
 * Update a model's live quota status ("verified" | "unavailable") in storage cache,
 * floating verified models to the top and dropping unavailable models to the bottom.
 */
export async function markModelQuotaStatus(provider, modelId, status) {
  const resolvedProvider = String(provider || "").trim();
  const resolvedId = typeof modelId === "string" ? modelId.trim() : "";
  if (!resolvedProvider || !resolvedId || (status !== "verified" && status !== "unavailable")) {
    return null;
  }

  const cached = await getStorageItem(DICT_AI_MODELS_CACHE_KEY);
  const sameProvider = cached && typeof cached === "object" && cached.provider === resolvedProvider;
  const existingModels = sameProvider && Array.isArray(cached.models)
    ? cached.models.map((m) => ({ ...m }))
    : [];

  const checkedAt = Date.now();
  const idx = existingModels.findIndex((m) => m && m.id === resolvedId);
  if (idx !== -1) {
    existingModels[idx] = {
      ...existingModels[idx],
      quotaStatus: status,
      quotaCheckedAt: checkedAt
    };
  } else {
    const { tier, highQuota } = classifyModelTier(resolvedId, resolvedProvider);
    existingModels.push({
      id: resolvedId,
      displayName: resolvedId,
      tier,
      highQuota,
      quotaStatus: status,
      quotaCheckedAt: checkedAt
    });
  }

  existingModels.sort((a, b) => compareModelsByQuotaAndTier(a, b, resolvedProvider));

  const nextCache = {
    ...(sameProvider ? cached : {}),
    provider: resolvedProvider,
    models: existingModels,
    fetchedAt: (sameProvider && cached.fetchedAt) ? cached.fetchedAt : checkedAt
  };
  await setStorageItem(DICT_AI_MODELS_CACHE_KEY, nextCache);
  return existingModels;
}

async function executeGeminiWithFallback({
  primaryModel,
  apiKey,
  prompt,
  maxOutputTokens,
  temperature,
  allowFallback = true,
  isExplicitOverride = false,
  settingsField = "aiModel",
  defaultFallbackText = ""
}) {
  const cachedModels = await getCachedAiModels("gemini");
  const candidates = allowFallback !== false
    ? buildFallbackCandidates(primaryModel, cachedModels, "gemini").slice(0, MAX_RUNTIME_ATTEMPTS)
    : [primaryModel];

  let first429Error = null;
  let lastRetryableError = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidateModel = candidates[i];
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(candidateModel)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens, temperature }
      })
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      const baseMsg = `Gemini API error (${res.status}): ${errBody.slice(0, 150)}`;
      if (res.status === 429 || res.status === 404) {
        const errObj = res.status === 429
          ? new Error(`${baseMsg} — Rate limit or zero free-tier quota for this model. Try switching to a Free Tier model (e.g., Flash Lite).`)
          : new Error(baseMsg);
        if (res.status === 429 && !first429Error) {
          first429Error = errObj;
        }
        lastRetryableError = errObj;
        await markModelQuotaStatus("gemini", candidateModel, "unavailable");
        continue;
      }
      throw new Error(baseMsg);
    }

    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || defaultFallbackText;
    await markModelQuotaStatus("gemini", candidateModel, "verified");

    const switched = i > 0 && candidateModel !== primaryModel;
    if (switched && !isExplicitOverride) {
      await saveDictSettings({ [settingsField]: candidateModel });
    }

    return {
      text,
      model: candidateModel,
      ...(switched ? { autoSwitchedFrom: primaryModel } : {})
    };
  }

  throw first429Error || lastRetryableError || new Error("Gemini API error: all candidate models failed.");
}

/**
 * Read cached AI models from storage.
 */
export async function getCachedAiModels(provider = null) {
  const cached = await getStorageItem(DICT_AI_MODELS_CACHE_KEY);
  if (!cached || typeof cached !== "object" || !Array.isArray(cached.models)) {
    return [];
  }
  if (provider && cached.provider !== provider) {
    return [];
  }
  return cached.models;
}

const TARGET_LANG_NAMES = {
  ja: "Japanese",
  en: "English",
  zh: "Simplified Chinese"
};

/**
 * List available generative / chat models for the configured AI provider (BYOK).
 */
export async function listAiModels({ provider, apiKey } = {}) {
  const settings = await getDictSettings();
  const resolvedProvider = provider || settings.aiProvider || "gemini";
  const resolvedKey = (typeof apiKey === "string" && apiKey.trim()) ? apiKey.trim() : await getAiApiKey();

  if (!resolvedKey) {
    throw new Error("No API key configured. Please enter your API key in Settings → Dictionary.");
  }

  if (resolvedProvider === "gemini") {
    const url = `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(resolvedKey)}`;
    const res = await fetch(url, { method: "GET" });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`Gemini API error (${res.status}): ${errBody.slice(0, 150)}`);
    }
    const data = await res.json();
    const rawModels = Array.isArray(data?.models) ? data.models : [];
    const models = rawModels
      .filter((m) =>
        m &&
        typeof m.name === "string" &&
        m.name.startsWith("models/gemini-") &&
        Array.isArray(m.supportedGenerationMethods) &&
        m.supportedGenerationMethods.includes("generateContent")
      )
      .map((m) => {
        const id = m.name.replace(/^models\//, "");
        const { tier, highQuota } = classifyModelTier(id, "gemini");
        return {
          id,
          displayName: m.displayName || id,
          tier,
          highQuota
        };
      })
      .sort((a, b) => {
        if (a.highQuota !== b.highQuota) return a.highQuota ? -1 : 1;
        const idxA = RECOMMENDED_GEMINI_MODELS.indexOf(a.id);
        const idxB = RECOMMENDED_GEMINI_MODELS.indexOf(b.id);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        if (a.tier !== b.tier) return a.tier === "free" ? -1 : 1;
        return a.id.localeCompare(b.id);
      });

    await setStorageItem(DICT_AI_MODELS_CACHE_KEY, {
      provider: "gemini",
      models,
      fetchedAt: Date.now()
    });
    return { provider: "gemini", models };
  }

  if (resolvedProvider === "openai") {
    const res = await fetch("https://api.openai.com/v1/models", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${resolvedKey}`
      }
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`OpenAI API error (${res.status}): ${errBody.slice(0, 150)}`);
    }
    const data = await res.json();
    const rawModels = Array.isArray(data?.data) ? data.data : [];
    const models = rawModels
      .filter((m) => m && typeof m.id === "string" && /^(gpt-|o1|o3|o4)/i.test(m.id))
      .map((m) => {
        const { tier, highQuota } = classifyModelTier(m.id, "openai");
        return {
          id: m.id,
          displayName: m.id,
          tier,
          highQuota
        };
      })
      .sort((a, b) => {
        const idxA = RECOMMENDED_OPENAI_MODELS.indexOf(a.id);
        const idxB = RECOMMENDED_OPENAI_MODELS.indexOf(b.id);
        if (idxA !== -1 && idxB !== -1) return idxA - idxB;
        if (idxA !== -1) return -1;
        if (idxB !== -1) return 1;
        return a.id.localeCompare(b.id);
      });

    await setStorageItem(DICT_AI_MODELS_CACHE_KEY, {
      provider: "openai",
      models,
      fetchedAt: Date.now()
    });
    return { provider: "openai", models };
  }

  throw new Error(`Unsupported AI provider: ${resolvedProvider}`);
}

async function probeSingleModelQuota(modelId, provider, apiKey, timeoutMs = 8000) {
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;

  try {
    let res;
    if (provider === "gemini") {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts: [{ text: "ok" }] }],
          generationConfig: { maxOutputTokens: 1, temperature: 0 }
        }),
        signal: controller?.signal
      });
    } else if (provider === "openai") {
      res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: "ok" }],
          max_tokens: 1,
          temperature: 0
        }),
        signal: controller?.signal
      });
    } else {
      return null;
    }

    if (res.ok) {
      return "verified";
    }
    if (res.status === 429 || res.status === 404 || res.status === 403 || res.status === 400) {
      return "unavailable";
    }
    return null;
  } catch {
    return null;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Probe top candidate models with minimal 1-token requests to verify live API-key quota.
 */
export async function verifyAiModels({ provider, apiKey, maxCandidates = 8 } = {}) {
  const settings = await getDictSettings();
  const resolvedProvider = provider || settings.aiProvider || "gemini";
  const resolvedKey = (typeof apiKey === "string" && apiKey.trim()) ? apiKey.trim() : await getAiApiKey();

  if (!resolvedKey) {
    throw new Error("No API key configured. Please enter your API key in Settings → Dictionary.");
  }

  const listRes = await listAiModels({ provider: resolvedProvider, apiKey: resolvedKey });
  const baseModels = Array.isArray(listRes?.models) ? listRes.models.map((m) => ({ ...m })) : [];

  if (baseModels.length === 0) {
    return {
      provider: resolvedProvider,
      models: [],
      verifiedCount: 0,
      unavailableCount: 0,
      recommendedExplainModel: "",
      recommendedTranslateModel: ""
    };
  }

  const cap = Math.max(1, Number(maxCandidates) || 8);
  const probeTargets = [];
  const seen = new Set();

  const addTarget = (m) => {
    if (!m || !m.id || seen.has(m.id) || probeTargets.length >= cap) return;
    seen.add(m.id);
    probeTargets.push(m);
  };

  for (const m of baseModels) {
    if (m.tier === "free") addTarget(m);
  }
  for (const m of baseModels) {
    if (resolvedProvider !== "gemini" || !GEMINI_NON_TEXT_SPECIALIZED_RE.test(m.id)) {
      addTarget(m);
    }
  }

  const probeStatusMap = new Map();
  const CONCURRENCY = 4;
  for (let i = 0; i < probeTargets.length; i += CONCURRENCY) {
    const batch = probeTargets.slice(i, i + CONCURRENCY);
    const statuses = await Promise.all(
      batch.map((m) => probeSingleModelQuota(m.id, resolvedProvider, resolvedKey, 8000))
    );
    batch.forEach((m, idx) => {
      if (statuses[idx]) {
        probeStatusMap.set(m.id, statuses[idx]);
      }
    });
  }

  const checkedAt = Date.now();
  const enrichedModels = baseModels.map((m) => {
    const status = probeStatusMap.get(m.id);
    if (!status) return m;
    return {
      ...m,
      quotaStatus: status,
      quotaCheckedAt: checkedAt
    };
  });

  enrichedModels.sort((a, b) => compareModelsByQuotaAndTier(a, b, resolvedProvider));

  await setStorageItem(DICT_AI_MODELS_CACHE_KEY, {
    provider: resolvedProvider,
    models: enrichedModels,
    fetchedAt: checkedAt,
    verifiedAt: checkedAt
  });

  const verifiedModels = enrichedModels.filter((m) => m.quotaStatus === "verified");
  const unavailableCount = enrichedModels.filter((m) => m.quotaStatus === "unavailable").length;
  const recommendedTranslateModel = verifiedModels.find((m) => m.highQuota)?.id || verifiedModels[0]?.id || "";
  const recommendedExplainModel = verifiedModels.find((m) => m.tier === "free" && !m.highQuota)?.id || verifiedModels[0]?.id || "";

  return {
    provider: resolvedProvider,
    models: enrichedModels,
    verifiedCount: verifiedModels.length,
    unavailableCount,
    recommendedExplainModel,
    recommendedTranslateModel
  };
}

/**
 * Quick BYOK AI Translation with IndexedDB AI_CACHE caching.
 */
export async function translateWithAi({
  text,
  targetLang,
  contextSentence = "",
  modelOverride = "",
  allowFallback = true
} = {}) {
  const settings = await getDictSettings();
  if (!settings.enabled || !settings.aiEnabled || !settings.translateEnabled) {
    throw new Error("Quick AI translation is disabled in Dictionary Settings.");
  }

  const apiKey = await getAiApiKey();
  if (!apiKey) {
    throw new Error("No API key configured. Please enter your API key in Settings → Dictionary.");
  }

  const boundedText = (text || "").trim().slice(0, 1500);
  if (!boundedText) {
    throw new Error("No text provided for translation.");
  }

  const rawTarget = targetLang || settings.translateTargetLang || "ja";
  const resolvedTarget = TARGET_LANG_NAMES[rawTarget] ? rawTarget : "ja";
  const targetLangName = TARGET_LANG_NAMES[resolvedTarget];

  const provider = settings.aiProvider || "gemini";
  const override = typeof modelOverride === "string" ? modelOverride.trim() : "";
  const model = override || settings.translateModel || (provider === "gemini" ? "gemini-2.5-flash-lite" : "gpt-4o-mini");

  const cachePayload = `translate_${provider}_${model}_${resolvedTarget}_${boundedText}`;
  const cacheKey = await computeStringSha256(cachePayload);

  const cached = await getAiCache(cacheKey);
  if (cached) {
    return {
      text: cached,
      targetLang: resolvedTarget,
      cached: true,
      provider,
      model
    };
  }

  const boundedContext = (contextSentence || "").trim().slice(0, 300);
  const prompt = [
    `Translate the following text into ${targetLangName}.`,
    `Return ONLY the natural translation with no preamble, no quotes, and no extra explanation.`,
    boundedContext && boundedContext !== boundedText ? `Surrounding context: "${boundedContext}"` : "",
    `Text:\n${boundedText}`
  ].filter(Boolean).join("\n\n");

  let translatedText = "";
  let usedModel = model;
  let autoSwitchedFrom = "";

  if (provider === "gemini") {
    const geminiResult = await executeGeminiWithFallback({
      primaryModel: model,
      apiKey,
      prompt,
      maxOutputTokens: 1024,
      temperature: 0.2,
      allowFallback,
      isExplicitOverride: Boolean(override),
      settingsField: "translateModel",
      defaultFallbackText: "No translation returned."
    });
    translatedText = geminiResult.text;
    usedModel = geminiResult.model;
    autoSwitchedFrom = geminiResult.autoSwitchedFrom || "";
  } else {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: "You are a concise, accurate translator. Return only the translation." },
          { role: "user", content: prompt }
        ],
        max_tokens: 1024,
        temperature: 0.2
      })
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`OpenAI API error (${res.status}): ${errBody.slice(0, 150)}`);
    }
    const data = await res.json();
    translatedText = data.choices?.[0]?.message?.content?.trim() || "No translation returned.";
  }

  const finalCacheKey = usedModel === model
    ? cacheKey
    : await computeStringSha256(`translate_${provider}_${usedModel}_${resolvedTarget}_${boundedText}`);
  await setAiCache(finalCacheKey, translatedText);

  const response = {
    text: translatedText,
    targetLang: resolvedTarget,
    cached: false,
    provider,
    model: usedModel
  };
  if (autoSwitchedFrom) {
    response.autoSwitchedFrom = autoSwitchedFrom;
  }
  return response;
}

/**
 * Normalize and validate an OpenAI-compatible local/self-hosted TTS endpoint URL.
 */
export function normalizeTtsEndpoint(rawUrl) {
  const trimmed = typeof rawUrl === "string" ? rawUrl.trim() : "";
  if (!trimmed) {
    throw new Error("TTS server URL is required.");
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("Invalid TTS server URL.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("TTS server URL must use http:// or https://.");
  }
  if (!parsed.hostname) {
    throw new Error("TTS server URL must include a hostname.");
  }

  let basePath = parsed.pathname.replace(/\/+$/, "");
  if (basePath.endsWith("/v1/audio/speech")) {
    basePath = basePath.slice(0, -"/v1/audio/speech".length);
  } else if (basePath.endsWith("/v1/audio/voices")) {
    basePath = basePath.slice(0, -"/v1/audio/voices".length);
  } else if (basePath.endsWith("/v1")) {
    basePath = basePath.slice(0, -"/v1".length);
  }

  const baseUrl = `${parsed.origin}${basePath}`;
  return {
    origin: parsed.origin,
    originPattern: `${parsed.protocol}//${parsed.hostname}/*`,
    speechUrl: `${baseUrl}/v1/audio/speech`,
    voicesUrl: `${baseUrl}/v1/audio/voices`
  };
}

function detectTtsVoiceLangGroup(voiceId, langHint = "") {
  const hint = String(langHint || "").trim().toLowerCase();
  if (hint.startsWith("ja")) return "ja";
  if (hint.startsWith("en")) return "en";

  const lower = String(voiceId || "").trim().toLowerCase();
  if (/^(?:jf|jm)_/.test(lower) || /^ja(?:[-_]|$)/.test(lower)) {
    return "ja";
  }
  if (/^(?:af|am|bf|bm)_/.test(lower) || /^en(?:[-_]|$)/.test(lower)) {
    return "en";
  }
  return "other";
}

/**
 * Parse /v1/audio/voices responses from Kokoro-FastAPI or OpenAI-compatible servers.
 */
export function parseTtsVoicesResponse(payload) {
  const rawList = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.voices)
      ? payload.voices
      : (Array.isArray(payload?.data) ? payload.data : []));

  const seen = new Set();
  const voices = [];

  for (const item of rawList) {
    if (typeof item === "string") {
      const id = item.trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      voices.push({
        id,
        name: id,
        overall_grade: "",
        langGroup: detectTtsVoiceLangGroup(id)
      });
      continue;
    }

    if (item && typeof item === "object") {
      const rawId = item.id ?? item.voice_id ?? item.name;
      const id = typeof rawId === "string" ? rawId.trim() : "";
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
      const overall_grade = item.overall_grade !== undefined && item.overall_grade !== null
        ? String(item.overall_grade).trim()
        : "";
      const langHint = item.language || item.lang || item.locale || "";
      voices.push({
        id,
        name,
        overall_grade,
        langGroup: detectTtsVoiceLangGroup(id, langHint)
      });
    }
  }

  return voices;
}

/**
 * Fetch available voices from a local/self-hosted TTS server (8s timeout).
 */
export async function fetchTtsVoices(serverUrl) {
  const endpoint = normalizeTtsEndpoint(serverUrl);
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 8000) : null;

  try {
    const res = await fetch(endpoint.voicesUrl, {
      method: "GET",
      signal: controller?.signal
    });
    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`TTS server error (${res.status}): ${errBody.slice(0, 150)}`);
    }
    const payload = await res.json();
    const voices = parseTtsVoicesResponse(payload);
    return {
      origin: endpoint.origin,
      voices
    };
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("TTS voice list request timed out.");
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const CHUNK_SIZE = 0x8000;
  const chunks = [];
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    chunks.push(String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK_SIZE)));
  }
  const binary = chunks.join("");
  if (typeof btoa === "function") {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString("base64");
}

/**
 * Synthesize speech via an OpenAI-compatible /v1/audio/speech endpoint (15s timeout).
 */
export async function synthesizeTtsAudio({
  text,
  lang = "en",
  serverUrl,
  voice,
  model,
  speed
} = {}) {
  const boundedText = typeof text === "string" ? text.trim().slice(0, 1500) : "";
  if (!boundedText) {
    throw new Error("Text is required for TTS synthesis.");
  }

  const needsSettings = !serverUrl || !voice || !model || speed === undefined;
  const settings = needsSettings ? await getDictSettings() : null;

  const resolvedUrl = (typeof serverUrl === "string" && serverUrl.trim())
    ? serverUrl.trim()
    : (settings?.ttsServerUrl || DEFAULT_DICT_SETTINGS.ttsServerUrl);
  const resolvedLang = lang === "ja" ? "ja" : "en";
  const resolvedVoice = (typeof voice === "string" && voice.trim())
    ? voice.trim()
    : (resolvedLang === "ja"
      ? (settings?.ttsServerVoiceJa || DEFAULT_DICT_SETTINGS.ttsServerVoiceJa)
      : (settings?.ttsServerVoiceEn || DEFAULT_DICT_SETTINGS.ttsServerVoiceEn));
  const resolvedModel = (typeof model === "string" && model.trim())
    ? model.trim()
    : (settings?.ttsServerModel || DEFAULT_DICT_SETTINGS.ttsServerModel);
  const rawSpeed = speed !== undefined ? Number(speed) : Number(settings?.ttsSpeed);
  const resolvedSpeed = Number.isFinite(rawSpeed) ? Math.min(2.0, Math.max(0.5, rawSpeed)) : 1.0;

  const endpoint = normalizeTtsEndpoint(resolvedUrl);
  const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 15000) : null;

  try {
    const res = await fetch(endpoint.speechUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: resolvedModel,
        input: boundedText,
        voice: resolvedVoice,
        response_format: "mp3",
        speed: resolvedSpeed
      }),
      signal: controller?.signal
    });

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      throw new Error(`TTS server error (${res.status}): ${errBody.slice(0, 150)}`);
    }

    const rawContentType = (res.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
    const mimeType = rawContentType.startsWith("audio/") ? rawContentType : "audio/mpeg";
    const buffer = await res.arrayBuffer();
    if (!buffer || buffer.byteLength === 0) {
      throw new Error("TTS server returned empty audio.");
    }

    return {
      audioBase64: arrayBufferToBase64(buffer),
      mimeType
    };
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error("TTS synthesis request timed out.");
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export {
  installPack,
  installPackFromChunks,
  uninstallPack,
  getInstalledPacks,
  clearAiCache,
  clearHistory
};
