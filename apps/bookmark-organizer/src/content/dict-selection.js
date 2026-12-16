/**
 * Selection Tooltip & Inline Dictionary Popover Content Script (Dictionary v2)
 *
 * - Isolated inside Shadow DOM (#powerless-toy-dict-host) so host page CSS never leaks.
 * - Zero DOM creation and zero overhead when disabled in Dictionary Settings.
 * - Supports floating lookup button on text selection (works on copy-blocked sites),
 *   Alt+Shift+D quick-lookup shortcut (with 300ms dedup against chrome.commands),
 *   and context-menu inline popover routing.
 * - Strictly English (en) and Japanese (ja) UI labels only.
 */

(function () {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  if (window.__POWERLESS_TOY_DICT_SELECTION_INITIALIZED__) {
    return;
  }
  window.__POWERLESS_TOY_DICT_SELECTION_INITIALIZED__ = true;

  const SETTINGS_KEY = "powerless_toy_dict_settings";
  const MODELS_CACHE_KEY = "powerless_toy_dict_ai_models_cache";
  const LANG_KEY = "powerless_toy_lang";
  const HOST_ID = "powerless-toy-dict-host";
  const DEDUP_WINDOW_MS = 300;
  const MAX_LOOKUP_LEN = 80;
  const MAX_TRANSLATE_LEN = 1500;

  const DEFAULT_SETTINGS = {
    enabled: false,
    tooltipEnabled: true,
    selectionShortcutEnabled: true,
    aiEnabled: false,
    aiProvider: "gemini",
    aiModel: "gemini-2.5-flash",
    translateModel: "gemini-2.5-flash-lite",
    modelTierFilter: "all",
    translateEnabled: true,
    translateTargetLang: "ja",
    ttsEngine: "browser",
    ttsBrowserVoiceEn: "",
    ttsBrowserVoiceJa: "",
    ttsServerUrl: "http://192.168.0.200:8880",
    ttsServerVoiceEn: "af_heart",
    ttsServerVoiceJa: "jf_alpha",
    ttsServerModel: "kokoro",
    ttsSpeed: 1.0
  };

  let currentSettings = { ...DEFAULT_SETTINGS };
  let cachedAiModels = [];
  let cachedModelsProvider = null;
  let currentUiLang = resolveFallbackLang();
  let hostEl = null;
  let shadowRoot = null;
  let tooltipEl = null;
  let popoverEl = null;

  let pendingSelection = null; // { text, contextSentence, htmlLang, rect }
  let activeLookupSeq = 0;
  let activeAudio = null;
  let speakSeq = 0;
  let lastTriggerAt = 0;
  let lastPopoverAnchorRect = null;

  const LABELS = {
    en: {
      tooltip: "Lookup",
      loading: "Looking up...",
      close: "Close",
      pronounce: "Pronounce",
      copy: "Copy",
      copied: "Copied",
      baseFormOf: (q) => `Base form of "${q}"`,
      prefixMatchFor: (q) => `Closest matches for "${q}"`,
      synonyms: "Synonyms",
      dirEnJa: "EN → JA",
      dirEnEn: "EN → EN",
      dirJaEn: "JA → EN",
      pronounceJa: "Pronounce Japanese",
      noDefinitions: "No dictionary definitions found for this word.",
      searchFailed: "Dictionary lookup failed.",
      aiExplain: "Explain in Context with AI",
      aiExplaining: "Analyzing context with AI...",
      aiTitle: "AI Context Explanation",
      aiFailed: "AI explanation failed.",
      translate: "Translate",
      translating: "Translating...",
      translateTitle: "Translate",
      translateFailed: "Translation failed.",
      targetLangJa: "Japanese",
      targetLangEn: "English",
      targetLangZh: "Chinese",
      cached: "Cached",
      modelSelectLabel: "Translation model",
      explainModelSelectLabel: "Explanation model",
      tierFree: "Free",
      tierAll: "All",
      tierFreeBadge: "Free",
      tierPaidBadge: "Paid",
      noQuotaTag: "No quota",
      autoSwitched: (m) => `Auto: ${m}`,
      tierToggleTitle: "Toggle Free Tier / All models"
    },
    ja: {
      tooltip: "辞書",
      loading: "検索中...",
      close: "閉じる",
      pronounce: "発音",
      copy: "コピー",
      copied: "コピー済み",
      baseFormOf: (q) => `「${q}」の基本形`,
      prefixMatchFor: (q) => `「${q}」の前方一致`,
      synonyms: "類義語",
      dirEnJa: "英和 (EN→JA)",
      dirEnEn: "英英 (EN→EN)",
      dirJaEn: "和英 (JA→EN)",
      pronounceJa: "日本語を発音",
      noDefinitions: "この単語の辞書定義が見つかりませんでした。",
      searchFailed: "辞書検索に失敗しました。",
      aiExplain: "AI で文脈解説",
      aiExplaining: "AI で文脈を分析中...",
      aiTitle: "AI 文脈解説",
      aiFailed: "AI 解説に失敗しました。",
      translate: "翻訳",
      translating: "翻訳中...",
      translateTitle: "翻訳",
      translateFailed: "翻訳に失敗しました。",
      targetLangJa: "日本語",
      targetLangEn: "英語",
      targetLangZh: "中国語",
      cached: "キャッシュ",
      modelSelectLabel: "翻訳モデル",
      explainModelSelectLabel: "解説モデル",
      tierFree: "無料",
      tierAll: "すべて",
      tierFreeBadge: "無料",
      tierPaidBadge: "有料",
      noQuotaTag: "クォータなし",
      autoSwitched: (m) => `自動切替: ${m}`,
      tierToggleTitle: "無料枠 / すべてを切り替え"
    }
  };

  function getQuotaRank(model) {
    if (model?.quotaStatus === "verified") return 0;
    if (model?.quotaStatus === "unavailable") return 2;
    return 1;
  }

  function populateInlineModelSelect(selectEl, tierMode, activeModelId, labels) {
    if (!selectEl) return;
    selectEl.replaceChildren();
    const available = cachedModelsProvider === currentSettings.aiProvider ? cachedAiModels : [];
    let filtered = tierMode === "free"
      ? available.filter((m) => m && m.tier === "free")
      : available.filter(Boolean);
    if (tierMode === "free") {
      const nonUnavailable = filtered.filter((m) => m.quotaStatus !== "unavailable");
      if (nonUnavailable.length > 0) {
        filtered = nonUnavailable;
      }
    }
    filtered = [...filtered].sort((a, b) => getQuotaRank(a) - getQuotaRank(b));

    let hasActive = false;
    for (const m of filtered) {
      const opt = document.createElement("option");
      opt.value = m.id;
      const badge = m.tier === "free" ? labels.tierFreeBadge : labels.tierPaidBadge;
      const label = m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id;
      const prefix = m.quotaStatus === "verified" ? "✓ " : "";
      const suffix = m.quotaStatus === "unavailable" ? ` — ✗ ${labels.noQuotaTag}` : "";
      opt.textContent = `${prefix}[${badge}] ${label}${suffix}`;
      if (m.id === activeModelId) hasActive = true;
      selectEl.appendChild(opt);
    }

    if (!hasActive && activeModelId) {
      const currentOpt = document.createElement("option");
      currentOpt.value = activeModelId;
      currentOpt.textContent = activeModelId;
      selectEl.insertBefore(currentOpt, selectEl.firstChild);
    }
    selectEl.value = activeModelId;
  }

  function resolveFallbackLang() {
    try {
      const nav = (navigator.language || "en").toLowerCase();
      return nav.startsWith("ja") ? "ja" : "en";
    } catch {
      return "en";
    }
  }

  function getLabels() {
    return currentUiLang === "ja" ? LABELS.ja : LABELS.en;
  }

  function mergeSettings(raw) {
    if (!raw || typeof raw !== "object") {
      return { ...DEFAULT_SETTINGS };
    }
    const targetLang = raw.translateTargetLang;
    const aiProvider = raw.aiProvider === "openai" ? "openai" : "gemini";
    const rawAiModel = (typeof raw.aiModel === "string" && raw.aiModel.trim())
      ? raw.aiModel.trim()
      : "";
    const aiModel = rawAiModel
      ? (aiProvider === "gemini" && rawAiModel === "gemini-1.5-flash" ? "gemini-2.5-flash" : rawAiModel)
      : (aiProvider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash");
    const translateModel = (typeof raw.translateModel === "string" && raw.translateModel.trim())
      ? raw.translateModel.trim()
      : (aiProvider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash-lite");
    const modelTierFilter = (raw.modelTierFilter === "free" || raw.modelTierFilter === "paid" || raw.modelTierFilter === "all")
      ? raw.modelTierFilter
      : "all";
    const parsedSpeed = Number(raw.ttsSpeed);
    const ttsSpeed = Number.isFinite(parsedSpeed)
      ? Math.min(2.0, Math.max(0.5, parsedSpeed))
      : DEFAULT_SETTINGS.ttsSpeed;
    return {
      enabled: Boolean(raw.enabled),
      tooltipEnabled: raw.tooltipEnabled !== false,
      selectionShortcutEnabled: raw.selectionShortcutEnabled !== false,
      aiEnabled: Boolean(raw.aiEnabled),
      aiProvider,
      aiModel,
      translateModel,
      modelTierFilter,
      translateEnabled: raw.translateEnabled !== false,
      translateTargetLang: (targetLang === "ja" || targetLang === "en" || targetLang === "zh")
        ? targetLang
        : "ja",
      ttsEngine: raw.ttsEngine === "server" ? "server" : "browser",
      ttsBrowserVoiceEn: typeof raw.ttsBrowserVoiceEn === "string" ? raw.ttsBrowserVoiceEn : "",
      ttsBrowserVoiceJa: typeof raw.ttsBrowserVoiceJa === "string" ? raw.ttsBrowserVoiceJa : "",
      ttsServerUrl: (typeof raw.ttsServerUrl === "string" && raw.ttsServerUrl.trim())
        ? raw.ttsServerUrl.trim()
        : DEFAULT_SETTINGS.ttsServerUrl,
      ttsServerVoiceEn: (typeof raw.ttsServerVoiceEn === "string" && raw.ttsServerVoiceEn.trim())
        ? raw.ttsServerVoiceEn.trim()
        : DEFAULT_SETTINGS.ttsServerVoiceEn,
      ttsServerVoiceJa: (typeof raw.ttsServerVoiceJa === "string" && raw.ttsServerVoiceJa.trim())
        ? raw.ttsServerVoiceJa.trim()
        : DEFAULT_SETTINGS.ttsServerVoiceJa,
      ttsServerModel: (typeof raw.ttsServerModel === "string" && raw.ttsServerModel.trim())
        ? raw.ttsServerModel.trim()
        : DEFAULT_SETTINGS.ttsServerModel,
      ttsSpeed
    };
  }

  function isTranslateActive() {
    return Boolean(currentSettings.enabled && currentSettings.aiEnabled && currentSettings.translateEnabled);
  }

  function isAnyFeatureActive() {
    return Boolean(
      currentSettings.enabled &&
      (currentSettings.tooltipEnabled || currentSettings.selectionShortcutEnabled)
    );
  }

  function createSvgIcon(paths, size = 14) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "2");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const d of paths) {
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
    return svg;
  }

  function createBookIcon() {
    return createSvgIcon([
      "M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"
    ], 13);
  }

  function createSpeakerIcon() {
    return createSvgIcon([
      "M11 5L6 9H2v6h4l5 4V5z",
      "M15.54 8.46a5 5 0 0 1 0 7.07",
      "M19.07 4.93a10 10 0 0 1 0 14.14"
    ], 14);
  }

  function createCopyIcon() {
    return createSvgIcon([
      "M9 9h10v10H9z",
      "M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
    ], 13);
  }

  function createCloseIcon() {
    return createSvgIcon([
      "M18 6L6 18",
      "M6 6l12 12"
    ], 14);
  }

  function createSparklesIcon() {
    return createSvgIcon([
      "M12 3l1.9 4.6L18.5 9.5l-4.6 1.9L12 16l-1.9-4.6L5.5 9.5l4.6-1.9z"
    ], 13);
  }

  function createTranslateIcon() {
    return createSvgIcon([
      "M5 8l6 6",
      "M4 14l6-6 2-3",
      "M2 5h12",
      "M7 2h1",
      "M22 22l-5-10-5 10",
      "M14 18h6"
    ], 13);
  }

  const SHADOW_STYLES = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      z-index: 2147483647;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Noto Sans JP", sans-serif;
      --pt-bg: #ffffff;
      --pt-bg-subtle: #f4f6f9;
      --pt-border: rgba(15, 23, 42, 0.14);
      --pt-text: #0f172a;
      --pt-muted: #526071;
      --pt-accent: #2563eb;
      --pt-accent-soft: rgba(37, 99, 235, 0.11);
      --pt-shadow: 0 10px 30px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);
      --pt-success: #16a34a;
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --pt-bg: #181c24;
        --pt-bg-subtle: #232936;
        --pt-border: rgba(255, 255, 255, 0.14);
        --pt-text: #f1f5f9;
        --pt-muted: #94a3b8;
        --pt-accent: #60a5fa;
        --pt-accent-soft: rgba(96, 165, 250, 0.16);
        --pt-shadow: 0 14px 36px rgba(0, 0, 0, 0.55), 0 2px 10px rgba(0, 0, 0, 0.35);
        --pt-success: #4ade80;
      }
    }
    * {
      box-sizing: border-box;
    }
    .pt-dict-tooltip {
      position: fixed;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      padding: 2px;
      border-radius: 999px;
      border: 1px solid var(--pt-border);
      background: var(--pt-bg);
      color: var(--pt-text);
      box-shadow: var(--pt-shadow);
      user-select: none;
    }
    .pt-dict-tooltip-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      padding: 4px 9px;
      border: none;
      border-radius: 999px;
      background: transparent;
      color: var(--pt-text);
      font-size: 12px;
      font-weight: 600;
      line-height: 1.2;
      cursor: pointer;
      transition: background-color 0.12s ease;
    }
    .pt-dict-tooltip-btn:hover {
      background: var(--pt-bg-subtle);
    }
    .pt-dict-tooltip-btn svg {
      color: var(--pt-accent);
      flex-shrink: 0;
    }
    .pt-dict-tooltip-divider {
      width: 1px;
      height: 14px;
      background: var(--pt-border);
      flex-shrink: 0;
    }
    .pt-dict-popover {
      position: fixed;
      pointer-events: auto;
      width: min(380px, calc(100vw - 20px));
      max-height: 420px;
      display: flex;
      flex-direction: column;
      background: var(--pt-bg);
      color: var(--pt-text);
      border: 1px solid var(--pt-border);
      border-radius: 12px;
      box-shadow: var(--pt-shadow);
      overflow: hidden;
      font-size: 13px;
      line-height: 1.5;
    }
    .pt-dict-pop-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      padding: 12px 14px 10px;
      border-bottom: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
    }
    .pt-dict-pop-title-wrap {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
    }
    .pt-dict-pop-word {
      font-size: 16px;
      font-weight: 700;
      color: var(--pt-text);
      word-break: break-word;
    }
    .pt-dict-pop-reading {
      font-size: 12.5px;
      color: var(--pt-muted);
    }
    .pt-dict-pop-pos {
      font-size: 10.5px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 4px;
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-dict-pop-actions {
      display: flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .pt-dict-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 4px;
      min-width: 26px;
      height: 26px;
      padding: 0 6px;
      border: 1px solid transparent;
      border-radius: 6px;
      background: transparent;
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
    }
    .pt-dict-icon-btn:hover {
      background: var(--pt-bg);
      border-color: var(--pt-border);
      color: var(--pt-text);
    }
    .pt-dict-icon-btn.is-success {
      color: var(--pt-success);
    }
    .pt-dict-pop-body {
      padding: 12px 14px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pt-dict-badge-note {
      display: inline-block;
      align-self: flex-start;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-dict-entry {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--pt-border);
    }
    .pt-dict-entry:last-child {
      padding-bottom: 0;
      border-bottom: none;
    }
    .pt-dict-entry-subhead {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 6px;
    }
    .pt-dict-sense {
      display: flex;
      gap: 6px;
      align-items: flex-start;
    }
    .pt-dict-sense-num {
      font-weight: 700;
      color: var(--pt-accent);
      flex-shrink: 0;
    }
    .pt-dict-sense-content {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .pt-dict-example {
      font-size: 12px;
      font-style: italic;
      color: var(--pt-muted);
    }
    .pt-dict-synonyms {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 5px;
      margin-top: 2px;
    }
    .pt-dict-syn-label {
      font-size: 11px;
      color: var(--pt-muted);
    }
    .pt-dict-syn-chip {
      border: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      color: var(--pt-text);
      border-radius: 999px;
      padding: 1px 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .pt-dict-syn-chip:hover {
      border-color: var(--pt-accent);
      color: var(--pt-accent);
      background: var(--pt-accent-soft);
    }
    .pt-dict-ai-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      padding: 7px 12px;
      border-radius: 8px;
      border: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      color: var(--pt-text);
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      align-self: flex-start;
    }
    .pt-dict-ai-btn:hover:not(:disabled) {
      border-color: var(--pt-accent);
      color: var(--pt-accent);
    }
    .pt-dict-ai-btn:disabled {
      opacity: 0.65;
      cursor: default;
    }
    .pt-dict-ai-box {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--pt-bg-subtle);
      border: 1px solid var(--pt-border);
      display: flex;
      flex-direction: column;
      gap: 4px;
      font-size: 12.5px;
    }
    .pt-dict-ai-title {
      font-size: 11px;
      font-weight: 700;
      color: var(--pt-accent);
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 5px;
    }
    .pt-dict-status {
      color: var(--pt-muted);
      font-size: 12.5px;
    }
    .pt-dict-attribution {
      font-size: 10.5px;
      color: var(--pt-muted);
      padding-top: 6px;
      border-top: 1px solid var(--pt-border);
    }
    .pt-dict-lang-select {
      height: 26px;
      padding: 0 6px;
      border: 1px solid var(--pt-border);
      border-radius: 6px;
      background: var(--pt-bg);
      color: var(--pt-text);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
    }
    .pt-dict-model-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      border-bottom: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
    }
    .pt-dict-model-select {
      flex: 1;
      min-width: 0;
      height: 24px;
      padding: 0 6px;
      border: 1px solid var(--pt-border);
      border-radius: 6px;
      background: var(--pt-bg);
      color: var(--pt-text);
      font-size: 11px;
      font-weight: 500;
      cursor: pointer;
    }
    .pt-dict-tier-pill {
      height: 24px;
      padding: 0 9px;
      border: 1px solid var(--pt-border);
      border-radius: 999px;
      background: var(--pt-bg);
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      flex-shrink: 0;
      transition: all 0.12s ease;
    }
    .pt-dict-tier-pill:hover {
      border-color: var(--pt-accent);
      color: var(--pt-text);
    }
    .pt-dict-tier-pill.is-free {
      border-color: var(--pt-accent);
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-dict-translate-source {
      font-size: 12px;
      color: var(--pt-muted);
      background: var(--pt-bg-subtle);
      border-radius: 8px;
      padding: 8px 10px;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }
    .pt-dict-translate-output {
      font-size: 13.5px;
      color: var(--pt-text);
      line-height: 1.6;
      white-space: pre-wrap;
      word-break: break-word;
    }
    .pt-dict-translate-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      font-size: 10.5px;
      color: var(--pt-muted);
      padding-top: 6px;
      border-top: 1px solid var(--pt-border);
    }
    .pt-dict-cached-badge {
      font-size: 10px;
      font-weight: 600;
      padding: 1px 6px;
      border-radius: 999px;
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-dict-dir-bar {
      display: flex;
      align-items: center;
      gap: 6px;
      padding: 6px 14px;
      border-bottom: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
    }
    .pt-dict-dir-pill {
      height: 24px;
      padding: 0 10px;
      border: 1px solid var(--pt-border);
      border-radius: 999px;
      background: var(--pt-bg);
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.12s ease;
    }
    .pt-dict-dir-pill:hover {
      border-color: var(--pt-accent);
      color: var(--pt-text);
    }
    .pt-dict-dir-pill.is-active {
      border-color: var(--pt-accent);
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-dict-ja-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pt-dict-ja-head-main {
      display: flex;
      flex-wrap: wrap;
      align-items: baseline;
      gap: 6px;
      min-width: 0;
    }
    .pt-dict-ja-word {
      font-size: 15px;
      font-weight: 700;
      color: var(--pt-text);
      word-break: break-word;
    }
  `;

  function ensureHost() {
    if (hostEl && shadowRoot) return shadowRoot;
    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement("div");
      hostEl.id = HOST_ID;
      const mountTarget = document.documentElement || document.body;
      if (!mountTarget) return null;
      mountTarget.appendChild(hostEl);
    }
    shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: "open" });
    if (!shadowRoot.querySelector("style")) {
      const styleEl = document.createElement("style");
      styleEl.textContent = SHADOW_STYLES;
      shadowRoot.appendChild(styleEl);
    }
    return shadowRoot;
  }

  function hideTooltip() {
    if (tooltipEl) {
      tooltipEl.remove();
      tooltipEl = null;
    }
  }

  function hidePopover() {
    activeLookupSeq++;
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }
  }

  function teardownHost() {
    hideTooltip();
    hidePopover();
    pendingSelection = null;
    if (hostEl) {
      hostEl.remove();
      hostEl = null;
      shadowRoot = null;
    }
  }

  function isEditableTarget(target) {
    if (!target || target.nodeType !== 1) return false;
    const tag = target.tagName ? target.tagName.toUpperCase() : "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
    if (target.isContentEditable) return true;
    if (typeof target.closest === "function" && target.closest('[contenteditable="true"]')) return true;
    return false;
  }

  function isEventInsideHost(e) {
    if (!hostEl) return false;
    if (e.target === hostEl) return true;
    if (typeof e.composedPath === "function") {
      const path = e.composedPath();
      if (Array.isArray(path) && path.includes(hostEl)) return true;
    }
    return false;
  }

  function extractContextSentence(selection, selectedText) {
    try {
      const rawBlock = selection.anchorNode?.textContent || "";
      if (!rawBlock) return selectedText.slice(0, 300);
      const normalized = rawBlock.replace(/\s+/g, " ").trim();
      if (normalized.length <= 300) return normalized;

      const idx = normalized.indexOf(selectedText);
      if (idx === -1) return normalized.slice(0, 300);

      // Find nearest sentence boundaries
      const before = normalized.slice(0, idx);
      const after = normalized.slice(idx + selectedText.length);
      const startMatch = before.match(/[.!?。！？]\s*([^.!?。！？]*)$/);
      const endMatch = after.match(/^([^.!?。！？]*[.!?。！？]?)/);
      const sentence = `${startMatch ? startMatch[1] : before}${selectedText}${endMatch ? endMatch[1] : after}`.trim();
      return sentence.slice(0, 300);
    } catch {
      return selectedText.slice(0, 300);
    }
  }

  function readCurrentSelection(maxLen = MAX_LOOKUP_LEN) {
    const sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0) return null;
    if (isEditableTarget(document.activeElement)) return null;
    if (sel.anchorNode && hostEl && hostEl.contains(sel.anchorNode)) return null;

    const text = sel.toString().trim();
    if (!text || text.length > maxLen) return null;

    let rect = null;
    try {
      rect = sel.getRangeAt(0).getBoundingClientRect();
    } catch {
      return null;
    }
    if (!rect || (rect.width === 0 && rect.height === 0)) return null;

    return {
      text,
      contextSentence: extractContextSentence(sel, text),
      htmlLang: document.documentElement?.lang || "",
      rect: {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
        width: rect.width,
        height: rect.height
      }
    };
  }

  function showTooltip(selectionInfo) {
    if (!currentSettings.enabled || !currentSettings.tooltipEnabled) {
      hideTooltip();
      return;
    }

    const canLookup = selectionInfo.text.length <= MAX_LOOKUP_LEN;
    const canTranslate = isTranslateActive() && selectionInfo.text.length <= MAX_TRANSLATE_LEN;
    if (!canLookup && !canTranslate) {
      hideTooltip();
      return;
    }

    const root = ensureHost();
    if (!root) return;

    hideTooltip();
    pendingSelection = selectionInfo;

    const labels = getLabels();
    const pill = document.createElement("div");
    pill.className = "pt-dict-tooltip";
    pill.setAttribute("role", "group");

    // Prevent clearing selection on mousedown
    pill.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });

    if (canLookup) {
      const lookupBtn = document.createElement("button");
      lookupBtn.type = "button";
      lookupBtn.className = "pt-dict-tooltip-btn";
      lookupBtn.appendChild(createBookIcon());

      const lookupSpan = document.createElement("span");
      lookupSpan.textContent = labels.tooltip;
      lookupBtn.appendChild(lookupSpan);

      lookupBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const info = pendingSelection;
        hideTooltip();
        if (info) {
          openPopoverForSelection(info);
        }
      });

      pill.appendChild(lookupBtn);
    }

    if (canLookup && canTranslate) {
      const divider = document.createElement("span");
      divider.className = "pt-dict-tooltip-divider";
      divider.setAttribute("aria-hidden", "true");
      pill.appendChild(divider);
    }

    if (canTranslate) {
      const translateBtn = document.createElement("button");
      translateBtn.type = "button";
      translateBtn.className = "pt-dict-tooltip-btn";
      translateBtn.appendChild(createTranslateIcon());

      const translateSpan = document.createElement("span");
      translateSpan.textContent = labels.translate;
      translateBtn.appendChild(translateSpan);

      translateBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const info = pendingSelection;
        hideTooltip();
        if (info) {
          openTranslatePopoverForSelection(info);
        }
      });

      pill.appendChild(translateBtn);
    }

    root.appendChild(pill);
    tooltipEl = pill;

    // Position cleanly ~8px above selection (or below if near top edge)
    const rect = selectionInfo.rect;
    const pillRect = pill.getBoundingClientRect();
    const width = pillRect.width || 90;
    const height = pillRect.height || 28;
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;

    let top = rect.top - height - 8;
    if (top < 8) {
      top = Math.min(vh - height - 8, rect.bottom + 8);
    }
    let left = rect.left + (rect.width - width) / 2;
    left = Math.max(8, Math.min(left, vw - width - 8));

    pill.style.top = `${Math.round(top)}px`;
    pill.style.left = `${Math.round(left)}px`;
  }

  function positionPopover(card, anchorRect) {
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const margin = 10;

    const cardRect = card.getBoundingClientRect();
    const cardW = cardRect.width || Math.min(380, vw - 20);
    const cardH = cardRect.height || 260;

    if (!anchorRect) {
      card.style.left = `${Math.round(Math.max(margin, (vw - cardW) / 2))}px`;
      card.style.top = `${Math.round(Math.max(margin, Math.min(vh * 0.2, vh - cardH - margin)))}px`;
      return;
    }

    let left = anchorRect.left;
    if (left + cardW > vw - margin) {
      left = vw - cardW - margin;
    }
    left = Math.max(margin, left);

    let top = anchorRect.bottom + 10;
    if (top + cardH > vh - margin) {
      const aboveTop = anchorRect.top - cardH - 10;
      if (aboveTop >= margin) {
        top = aboveTop;
      } else {
        top = Math.max(margin, vh - cardH - margin);
      }
    }

    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
  }

  function stopActiveSpeech() {
    if (activeAudio) {
      try {
        activeAudio.pause();
      } catch {}
      activeAudio = null;
    }
    try {
      if (window.speechSynthesis?.cancel) {
        window.speechSynthesis.cancel();
      }
    } catch {}
  }

  function speakWithBrowserTts(text, langCode) {
    try {
      if (!window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") return;
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = langCode === "ja" ? "ja-JP" : (langCode === "zh" ? "zh-CN" : "en-US");
      const speed = Number(currentSettings.ttsSpeed);
      if (Number.isFinite(speed) && speed >= 0.5 && speed <= 2.0) {
        utterance.rate = speed;
      }
      const preferredVoice = langCode === "ja"
        ? currentSettings.ttsBrowserVoiceJa
        : (langCode === "en" ? currentSettings.ttsBrowserVoiceEn : "");
      if (preferredVoice && typeof window.speechSynthesis.getVoices === "function") {
        const voices = window.speechSynthesis.getVoices() || [];
        const matched = voices.find((v) => v && (v.voiceURI === preferredVoice || v.name === preferredVoice));
        if (matched) {
          utterance.voice = matched;
        }
      }
      window.speechSynthesis.speak(utterance);
    } catch {}
  }

  function requestServerTtsAudio(text, langCode) {
    return new Promise((resolve, reject) => {
      if (typeof chrome === "undefined" || !chrome.runtime?.sendMessage) {
        reject(new Error("Runtime messaging unavailable"));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error("TTS request timed out"));
      }, 16000);

      try {
        chrome.runtime.sendMessage(
          {
            type: "DICT_TTS_SPEAK",
            params: {
              text,
              lang: langCode,
              serverUrl: currentSettings.ttsServerUrl,
              voice: langCode === "ja" ? currentSettings.ttsServerVoiceJa : currentSettings.ttsServerVoiceEn,
              model: currentSettings.ttsServerModel,
              speed: currentSettings.ttsSpeed
            }
          },
          (response) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (chrome.runtime?.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            if (!response?.success || !response?.result?.audioBase64) {
              reject(new Error(response?.error || "TTS synthesis failed"));
              return;
            }
            resolve(response.result);
          }
        );
      } catch (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  async function speakWord(text, langCode) {
    const cleanText = String(text || "").trim();
    if (!cleanText) return;

    const seq = ++speakSeq;
    stopActiveSpeech();

    const canUseServer = (
      currentSettings.ttsEngine === "server" &&
      (langCode === "en" || langCode === "ja") &&
      typeof chrome !== "undefined" &&
      typeof chrome.runtime?.sendMessage === "function"
    );

    if (!canUseServer) {
      speakWithBrowserTts(cleanText, langCode);
      return;
    }

    try {
      const result = await requestServerTtsAudio(cleanText, langCode);
      if (seq !== speakSeq) return;

      const mimeType = result.mimeType || "audio/mpeg";
      const audio = new Audio(`data:${mimeType};base64,${result.audioBase64}`);
      activeAudio = audio;

      let fellBack = false;
      const fallbackOnce = () => {
        if (fellBack || seq !== speakSeq) return;
        fellBack = true;
        if (activeAudio === audio) activeAudio = null;
        speakWithBrowserTts(cleanText, langCode);
      };

      audio.addEventListener("ended", () => {
        if (activeAudio === audio) activeAudio = null;
      });
      audio.addEventListener("error", fallbackOnce);

      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === "function") {
        playPromise.catch(fallbackOnce);
      }
    } catch {
      if (seq === speakSeq) {
        speakWithBrowserTts(cleanText, langCode);
      }
    }
  }

  function copyWordSummary(text, buttonEl) {
    const labels = getLabels();
    const finishFeedback = () => {
      if (!buttonEl) return;
      buttonEl.classList.add("is-success");
      const span = buttonEl.querySelector("span");
      if (span) span.textContent = labels.copied;
      setTimeout(() => {
        if (!buttonEl.isConnected) return;
        buttonEl.classList.remove("is-success");
        if (span) span.textContent = "";
      }, 1500);
    };

    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(finishFeedback).catch(() => {});
    }
  }

  function openPopoverForSelection(selectionInfo) {
    lastPopoverAnchorRect = selectionInfo.rect || lastPopoverAnchorRect;
    performLookup(selectionInfo.text, {
      context: selectionInfo.contextSentence || "",
      htmlLang: selectionInfo.htmlLang || "",
      anchorRect: selectionInfo.rect
    });
  }

  function openTranslatePopoverForSelection(selectionInfo) {
    lastPopoverAnchorRect = selectionInfo.rect || lastPopoverAnchorRect;
    performTranslate(selectionInfo.text, {
      context: selectionInfo.contextSentence || "",
      anchorRect: selectionInfo.rect
    });
  }

  function renderPopoverShell(wordTitle, anchorRect) {
    const root = ensureHost();
    if (!root) return null;

    hideTooltip();
    if (popoverEl) {
      popoverEl.remove();
      popoverEl = null;
    }

    const labels = getLabels();
    const card = document.createElement("div");
    card.className = "pt-dict-popover";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", wordTitle);

    const header = document.createElement("div");
    header.className = "pt-dict-pop-header";

    const titleWrap = document.createElement("div");
    titleWrap.className = "pt-dict-pop-title-wrap";

    const wordEl = document.createElement("span");
    wordEl.className = "pt-dict-pop-word";
    wordEl.textContent = wordTitle;
    titleWrap.appendChild(wordEl);

    const actions = document.createElement("div");
    actions.className = "pt-dict-pop-actions";

    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pt-dict-icon-btn";
    closeBtn.setAttribute("aria-label", labels.close);
    closeBtn.title = labels.close;
    closeBtn.appendChild(createCloseIcon());
    closeBtn.addEventListener("click", () => hidePopover());
    actions.appendChild(closeBtn);

    header.appendChild(titleWrap);
    header.appendChild(actions);

    const body = document.createElement("div");
    body.className = "pt-dict-pop-body";

    const loadingEl = document.createElement("div");
    loadingEl.className = "pt-dict-status";
    loadingEl.textContent = labels.loading;
    body.appendChild(loadingEl);

    card.appendChild(header);
    card.appendChild(body);
    root.appendChild(card);
    popoverEl = card;

    positionPopover(card, anchorRect);
    return { card, header, titleWrap, actions, closeBtn, body };
  }

  async function performLookup(queryText, { context = "", htmlLang = "", anchorRect = null } = {}) {
    const cleanQuery = (queryText || "").trim();
    if (!cleanQuery) return;

    const seq = ++activeLookupSeq;
    const shell = renderPopoverShell(cleanQuery, anchorRect);
    if (!shell) return;

    const labels = getLabels();
    let res = null;

    try {
      res = await new Promise((resolve, reject) => {
        chrome.runtime.sendMessage(
          {
            type: "DICT_SEARCH",
            query: cleanQuery,
            options: { context, htmlLang }
          },
          (response) => {
            if (chrome.runtime?.lastError) {
              reject(new Error(chrome.runtime.lastError.message));
              return;
            }
            resolve(response);
          }
        );
      });
    } catch (err) {
      if (seq !== activeLookupSeq) return;
      shell.body.replaceChildren();
      const errDiv = document.createElement("div");
      errDiv.className = "pt-dict-status";
      errDiv.textContent = err?.message || labels.searchFailed;
      shell.body.appendChild(errDiv);
      positionPopover(shell.card, anchorRect);
      return;
    }

    if (seq !== activeLookupSeq || !shell.card.isConnected) return;

    shell.body.replaceChildren();

    if (!res || !res.success) {
      const errDiv = document.createElement("div");
      errDiv.className = "pt-dict-status";
      errDiv.textContent = res?.error || labels.searchFailed;
      shell.body.appendChild(errDiv);
      positionPopover(shell.card, anchorRect);
      return;
    }

    if (res.isEnabled === false || res.supported === false || res.packInstalled === false) {
      const msgDiv = document.createElement("div");
      msgDiv.className = "pt-dict-status";
      msgDiv.textContent = res.message || labels.noDefinitions;
      shell.body.appendChild(msgDiv);
      if (isTranslateActive()) {
        const trBtn = document.createElement("button");
        trBtn.type = "button";
        trBtn.className = "pt-dict-ai-btn";
        trBtn.appendChild(createTranslateIcon());
        const trSpan = document.createElement("span");
        trSpan.textContent = labels.translate;
        trBtn.appendChild(trSpan);
        trBtn.addEventListener("click", () => {
          performTranslate(cleanQuery, { context, anchorRect: anchorRect || lastPopoverAnchorRect });
        });
        shell.body.appendChild(trBtn);
      }
      positionPopover(shell.card, anchorRect);
      return;
    }

    const rawEntries = Array.isArray(res.entries) ? res.entries : [];
    const detectedLang = res.detectedLang || rawEntries[0]?.language || "en";
    const enJaEntries = detectedLang === "en"
      ? (Array.isArray(res.enJaEntries) ? res.enJaEntries : rawEntries.filter((e) => e.direction === "en-ja"))
      : [];
    const enEnEntries = detectedLang === "en"
      ? (Array.isArray(res.enEnEntries) ? res.enEnEntries : rawEntries.filter((e) => e.direction !== "en-ja"))
      : [];

    const hasAnyEntries = detectedLang === "en"
      ? (enJaEntries.length > 0 || enEnEntries.length > 0)
      : rawEntries.length > 0;

    if (!hasAnyEntries) {
      const emptyDiv = document.createElement("div");
      emptyDiv.className = "pt-dict-status";
      emptyDiv.textContent = labels.noDefinitions;
      shell.body.appendChild(emptyDiv);
      if (isTranslateActive()) {
        const trBtn = document.createElement("button");
        trBtn.type = "button";
        trBtn.className = "pt-dict-ai-btn";
        trBtn.appendChild(createTranslateIcon());
        const trSpan = document.createElement("span");
        trSpan.textContent = labels.translate;
        trBtn.appendChild(trSpan);
        trBtn.addEventListener("click", () => {
          performTranslate(cleanQuery, { context, anchorRect: anchorRect || lastPopoverAnchorRect });
        });
        shell.body.appendChild(trBtn);
      }
      positionPopover(shell.card, anchorRect);
      return;
    }

    const hasBothEnDirections = detectedLang === "en" && enJaEntries.length > 0 && enEnEntries.length > 0;
    let activeMode = detectedLang === "en"
      ? (enJaEntries.length > 0 ? "en-ja" : "en-en")
      : "ja-en";

    let enJaPill = null;
    let enEnPill = null;

    if (hasBothEnDirections) {
      const dirBar = document.createElement("div");
      dirBar.className = "pt-dict-dir-bar";
      dirBar.setAttribute("role", "tablist");

      enJaPill = document.createElement("button");
      enJaPill.type = "button";
      enJaPill.className = "pt-dict-dir-pill";
      enJaPill.setAttribute("role", "tab");
      enJaPill.textContent = labels.dirEnJa;

      enEnPill = document.createElement("button");
      enEnPill.type = "button";
      enEnPill.className = "pt-dict-dir-pill";
      enEnPill.setAttribute("role", "tab");
      enEnPill.textContent = labels.dirEnEn;

      dirBar.appendChild(enJaPill);
      dirBar.appendChild(enEnPill);
      shell.card.insertBefore(dirBar, shell.body);
    }

    function syncDirPills(mode) {
      if (!enJaPill || !enEnPill) return;
      const isJa = mode === "en-ja";
      enJaPill.classList.toggle("is-active", isJa);
      enJaPill.setAttribute("aria-selected", String(isJa));
      enEnPill.classList.toggle("is-active", !isJa);
      enEnPill.setAttribute("aria-selected", String(!isJa));
    }

    function renderLookupMode(mode) {
      activeMode = mode;
      syncDirPills(mode);

      const activeEntries = mode === "en-ja"
        ? enJaEntries
        : (mode === "en-en" ? enEnEntries : rawEntries);
      const primary = activeEntries[0];
      if (!primary) return;

      const isEnJa = mode === "en-ja";
      const headerQueryWord = isEnJa ? (res.query || cleanQuery) : primary.word;

      // Update header
      shell.titleWrap.replaceChildren();
      const primaryWordEl = document.createElement("span");
      primaryWordEl.className = "pt-dict-pop-word";
      primaryWordEl.textContent = headerQueryWord;
      shell.titleWrap.appendChild(primaryWordEl);

      if (!isEnJa) {
        if (primary.reading && primary.reading !== primary.word) {
          const readingEl = document.createElement("span");
          readingEl.className = "pt-dict-pop-reading";
          readingEl.textContent = `[${primary.reading}]`;
          shell.titleWrap.appendChild(readingEl);
        }

        if (Array.isArray(primary.pos)) {
          for (const posTag of primary.pos.slice(0, 3)) {
            const posEl = document.createElement("span");
            posEl.className = "pt-dict-pop-pos";
            posEl.textContent = posTag;
            shell.titleWrap.appendChild(posEl);
          }
        }
      }

      // Header actions: TTS, Copy, optional Translate, Close
      shell.actions.replaceChildren();

      const ttsBtn = document.createElement("button");
      ttsBtn.type = "button";
      ttsBtn.className = "pt-dict-icon-btn";
      ttsBtn.title = labels.pronounce;
      ttsBtn.setAttribute("aria-label", labels.pronounce);
      ttsBtn.appendChild(createSpeakerIcon());
      ttsBtn.addEventListener("click", () => {
        if (isEnJa) {
          speakWord(headerQueryWord, "en");
        } else {
          const speakTarget = detectedLang === "ja" ? (primary.reading || primary.word) : primary.word;
          speakWord(speakTarget, detectedLang);
        }
      });
      shell.actions.appendChild(ttsBtn);

      const firstSense = primary.senses?.[0];
      const firstDef = firstSense
        ? (firstSense.definition || (Array.isArray(firstSense.glosses) ? firstSense.glosses.join(", ") : ""))
        : "";
      const copyPayload = isEnJa
        ? `${headerQueryWord} — ${primary.word}${primary.reading && primary.reading !== primary.word ? ` [${primary.reading}]` : ""}${firstDef ? ` (${firstDef})` : ""}`
        : (firstDef ? `${primary.word} — ${firstDef}` : primary.word);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "pt-dict-icon-btn";
      copyBtn.title = labels.copy;
      copyBtn.setAttribute("aria-label", labels.copy);
      copyBtn.appendChild(createCopyIcon());
      const copyTextSpan = document.createElement("span");
      copyBtn.appendChild(copyTextSpan);
      copyBtn.addEventListener("click", () => copyWordSummary(copyPayload, copyBtn));
      shell.actions.appendChild(copyBtn);

      if (isTranslateActive()) {
        const headerTranslateBtn = document.createElement("button");
        headerTranslateBtn.type = "button";
        headerTranslateBtn.className = "pt-dict-icon-btn";
        headerTranslateBtn.title = labels.translate;
        headerTranslateBtn.setAttribute("aria-label", labels.translate);
        headerTranslateBtn.appendChild(createTranslateIcon());
        headerTranslateBtn.addEventListener("click", () => {
          performTranslate(cleanQuery, {
            context,
            anchorRect: anchorRect || lastPopoverAnchorRect
          });
        });
        shell.actions.appendChild(headerTranslateBtn);
      }

      shell.actions.appendChild(shell.closeBtn);

      // Rebuild body
      shell.body.replaceChildren();

      if (isEnJa && !hasBothEnDirections) {
        const dirBadge = document.createElement("div");
        dirBadge.className = "pt-dict-badge-note";
        dirBadge.textContent = labels.dirEnJa;
        shell.body.appendChild(dirBadge);
      }

      // Base-form or prefix match badge
      if (primary.matchedForm) {
        const badge = document.createElement("div");
        badge.className = "pt-dict-badge-note";
        badge.textContent = labels.baseFormOf(cleanQuery);
        shell.body.appendChild(badge);
      } else if (primary.matchType === "prefix") {
        const badge = document.createElement("div");
        badge.className = "pt-dict-badge-note";
        badge.textContent = labels.prefixMatchFor(cleanQuery);
        shell.body.appendChild(badge);
      }

      const allDefsForAi = [];
      const maxEntries = isEnJa ? 6 : 4;

      activeEntries.slice(0, maxEntries).forEach((entry, entryIdx) => {
        const entryDiv = document.createElement("div");
        entryDiv.className = "pt-dict-entry";

        if (isEnJa) {
          const jaHead = document.createElement("div");
          jaHead.className = "pt-dict-ja-head";

          const jaMain = document.createElement("div");
          jaMain.className = "pt-dict-ja-head-main";

          const wSpan = document.createElement("span");
          wSpan.className = "pt-dict-ja-word";
          wSpan.textContent = entry.word;
          jaMain.appendChild(wSpan);

          if (entry.reading && entry.reading !== entry.word) {
            const rSpan = document.createElement("span");
            rSpan.className = "pt-dict-pop-reading";
            rSpan.textContent = `[${entry.reading}]`;
            jaMain.appendChild(rSpan);
          }

          if (Array.isArray(entry.pos)) {
            for (const p of entry.pos.slice(0, 3)) {
              const pSpan = document.createElement("span");
              pSpan.className = "pt-dict-pop-pos";
              pSpan.textContent = p;
              jaMain.appendChild(pSpan);
            }
          }

          const jaTtsBtn = document.createElement("button");
          jaTtsBtn.type = "button";
          jaTtsBtn.className = "pt-dict-icon-btn";
          jaTtsBtn.title = labels.pronounceJa;
          jaTtsBtn.setAttribute("aria-label", labels.pronounceJa);
          jaTtsBtn.appendChild(createSpeakerIcon());
          jaTtsBtn.addEventListener("click", () => {
            speakWord(entry.reading || entry.word, "ja");
          });

          jaHead.appendChild(jaMain);
          jaHead.appendChild(jaTtsBtn);
          entryDiv.appendChild(jaHead);
        } else if (entryIdx > 0) {
          const sub = document.createElement("div");
          sub.className = "pt-dict-entry-subhead";
          const wSpan = document.createElement("strong");
          wSpan.textContent = entry.word;
          sub.appendChild(wSpan);
          if (entry.reading && entry.reading !== entry.word) {
            const rSpan = document.createElement("span");
            rSpan.className = "pt-dict-pop-reading";
            rSpan.textContent = `[${entry.reading}]`;
            sub.appendChild(rSpan);
          }
          if (Array.isArray(entry.pos)) {
            for (const p of entry.pos.slice(0, 2)) {
              const pSpan = document.createElement("span");
              pSpan.className = "pt-dict-pop-pos";
              pSpan.textContent = p;
              sub.appendChild(pSpan);
            }
          }
          entryDiv.appendChild(sub);
        }

        (entry.senses || []).slice(0, 4).forEach((sense, sIdx) => {
          const senseRow = document.createElement("div");
          senseRow.className = "pt-dict-sense";

          const numEl = document.createElement("span");
          numEl.className = "pt-dict-sense-num";
          numEl.textContent = `${sIdx + 1}.`;
          senseRow.appendChild(numEl);

          const contentCol = document.createElement("div");
          contentCol.className = "pt-dict-sense-content";

          const defText = sense.definition || (Array.isArray(sense.glosses) ? sense.glosses.join(", ") : "");
          if (defText) {
            allDefsForAi.push(
              isEnJa
                ? `${entry.word}${entry.reading && entry.reading !== entry.word ? ` [${entry.reading}]` : ""}: ${defText}`
                : defText
            );
            const defDiv = document.createElement("div");
            defDiv.textContent = defText;
            contentCol.appendChild(defDiv);
          }

          if (Array.isArray(sense.examples) && sense.examples.length > 0) {
            const exDiv = document.createElement("div");
            exDiv.className = "pt-dict-example";
            exDiv.textContent = `"${sense.examples[0]}"`;
            contentCol.appendChild(exDiv);
          }

          if (Array.isArray(sense.synonyms) && sense.synonyms.length > 0) {
            const synWrap = document.createElement("div");
            synWrap.className = "pt-dict-synonyms";

            const synLabel = document.createElement("span");
            synLabel.className = "pt-dict-syn-label";
            synLabel.textContent = `${labels.synonyms}:`;
            synWrap.appendChild(synLabel);

            for (const syn of sense.synonyms.slice(0, 5)) {
              const chip = document.createElement("button");
              chip.type = "button";
              chip.className = "pt-dict-syn-chip";
              chip.textContent = syn;
              chip.addEventListener("click", () => {
                performLookup(syn, {
                  context,
                  htmlLang,
                  anchorRect: anchorRect || lastPopoverAnchorRect
                });
              });
              synWrap.appendChild(chip);
            }
            contentCol.appendChild(synWrap);
          }

          senseRow.appendChild(contentCol);
          entryDiv.appendChild(senseRow);
        });

        shell.body.appendChild(entryDiv);
      });

      // Optional AI Context Explanation controls (with inline model selector & Free/All filter)
      if (currentSettings.aiEnabled) {
        let activeExplainModel = currentSettings.aiModel || (currentSettings.aiProvider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash");
        let explainTierMode = currentSettings.modelTierFilter === "free" ? "free" : "all";
        let hasRunExplain = false;

        const aiSection = document.createElement("div");
        aiSection.style.display = "flex";
        aiSection.style.flexDirection = "column";
        aiSection.style.gap = "6px";

        const explainModelRow = document.createElement("div");
        explainModelRow.style.display = "flex";
        explainModelRow.style.alignItems = "center";
        explainModelRow.style.gap = "6px";

        const explainModelSelect = document.createElement("select");
        explainModelSelect.className = "pt-dict-model-select";
        explainModelSelect.setAttribute("aria-label", labels.explainModelSelectLabel);
        explainModelRow.appendChild(explainModelSelect);

        const explainTierBtn = document.createElement("button");
        explainTierBtn.type = "button";
        explainTierBtn.className = "pt-dict-tier-pill";
        explainTierBtn.title = labels.tierToggleTitle;
        explainModelRow.appendChild(explainTierBtn);

        function syncExplainTierUI() {
          const isFree = explainTierMode === "free";
          explainTierBtn.textContent = isFree ? labels.tierFree : labels.tierAll;
          explainTierBtn.classList.toggle("is-free", isFree);
          explainTierBtn.setAttribute("aria-pressed", String(isFree));
        }

        function populateExplainModelSelect() {
          populateInlineModelSelect(explainModelSelect, explainTierMode, activeExplainModel, labels);
        }

        syncExplainTierUI();
        populateExplainModelSelect();

        const aiBtn = document.createElement("button");
        aiBtn.type = "button";
        aiBtn.className = "pt-dict-ai-btn";
        aiBtn.appendChild(createSparklesIcon());
        const aiBtnText = document.createElement("span");
        aiBtnText.textContent = labels.aiExplain;
        aiBtn.appendChild(aiBtnText);

        const aiResultBox = document.createElement("div");
        aiResultBox.className = "pt-dict-ai-box";
        aiResultBox.style.display = "none";

        async function runAiExplain(modelId) {
          hasRunExplain = true;
          aiBtn.style.display = "inline-flex";
          aiBtn.disabled = true;
          aiBtnText.textContent = labels.aiExplaining;
          try {
            const aiResp = await new Promise((resolve, reject) => {
              chrome.runtime.sendMessage(
                {
                  type: "DICT_AI_EXPLAIN",
                  params: {
                    word: headerQueryWord,
                    language: isEnJa ? "en" : detectedLang,
                    contextSentence: context,
                    definitions: allDefsForAi,
                    modelOverride: modelId
                  }
                },
                (resp) => {
                  if (chrome.runtime?.lastError) {
                    reject(new Error(chrome.runtime.lastError.message));
                    return;
                  }
                  resolve(resp);
                }
              );
            });

            if (!shell.card.isConnected) return;

            if (aiResp?.success && aiResp.result?.text) {
              if (aiResp.result.model && aiResp.result.model !== activeExplainModel) {
                activeExplainModel = aiResp.result.model;
                populateExplainModelSelect();
              }
              aiResultBox.replaceChildren();

              const titleDiv = document.createElement("div");
              titleDiv.className = "pt-dict-ai-title";
              titleDiv.appendChild(createSparklesIcon());
              const titleSpan = document.createElement("span");
              const metaParts = [aiResp.result.provider, aiResp.result.model].filter(Boolean);
              titleSpan.textContent = `${labels.aiTitle} (${metaParts.join(" · ")})`;
              titleDiv.appendChild(titleSpan);
              if (aiResp.result.autoSwitchedFrom) {
                const autoBadge = document.createElement("span");
                autoBadge.className = "pt-dict-cached-badge";
                autoBadge.textContent = labels.autoSwitched(aiResp.result.model || activeExplainModel);
                titleDiv.appendChild(autoBadge);
              }
              aiResultBox.appendChild(titleDiv);

              const contentDiv = document.createElement("div");
              contentDiv.textContent = aiResp.result.text;
              aiResultBox.appendChild(contentDiv);

              aiResultBox.style.display = "flex";
              aiBtn.style.display = "none";
              positionPopover(shell.card, anchorRect);
            } else {
              aiBtn.disabled = false;
              aiBtnText.textContent = aiResp?.error || labels.aiFailed;
            }
          } catch (err) {
            aiBtn.disabled = false;
            aiBtnText.textContent = err?.message || labels.aiFailed;
          }
        }

        explainTierBtn.addEventListener("click", () => {
          explainTierMode = explainTierMode === "free" ? "all" : "free";
          syncExplainTierUI();
          populateExplainModelSelect();
        });

        explainModelSelect.addEventListener("change", () => {
          const nextModel = explainModelSelect.value;
          if (!nextModel) return;
          activeExplainModel = nextModel;
          currentSettings.aiModel = nextModel;
          if (typeof chrome !== "undefined" && chrome.storage?.local?.get && chrome.storage?.local?.set) {
            chrome.storage.local.get([SETTINGS_KEY], (stored) => {
              const existing = (stored && typeof stored[SETTINGS_KEY] === "object" && stored[SETTINGS_KEY]) || {};
              chrome.storage.local.set({ [SETTINGS_KEY]: { ...existing, aiModel: nextModel } });
            });
          }
          if (hasRunExplain) {
            runAiExplain(nextModel);
          }
        });

        aiBtn.addEventListener("click", () => {
          runAiExplain(activeExplainModel);
        });

        aiSection.appendChild(explainModelRow);
        aiSection.appendChild(aiBtn);
        aiSection.appendChild(aiResultBox);
        shell.body.appendChild(aiSection);
      }

      const activePackInfo = isEnJa
        ? (res.jaPackInfo || res.packInfo)
        : (mode === "en-en" ? (res.enPackInfo || res.packInfo) : res.packInfo);

      if (activePackInfo?.name) {
        const attr = document.createElement("div");
        attr.className = "pt-dict-attribution";
        attr.textContent = `${activePackInfo.name}${activePackInfo.license ? ` · ${activePackInfo.license}` : ""}`;
        shell.body.appendChild(attr);
      }

      positionPopover(shell.card, anchorRect);
    }

    if (enJaPill && enEnPill) {
      enJaPill.addEventListener("click", () => {
        if (activeMode !== "en-ja") renderLookupMode("en-ja");
      });
      enEnPill.addEventListener("click", () => {
        if (activeMode !== "en-en") renderLookupMode("en-en");
      });
    }

    renderLookupMode(activeMode);
  }

  async function performTranslate(text, { targetLang, context = "", anchorRect = null } = {}) {
    const cleanText = (text || "").trim().slice(0, MAX_TRANSLATE_LEN);
    if (!cleanText) return;

    await ensureHydrated();

    const labels = getLabels();
    const shell = renderPopoverShell(labels.translateTitle, anchorRect);
    if (!shell) return;

    let activeTargetLang = (targetLang === "ja" || targetLang === "en" || targetLang === "zh")
      ? targetLang
      : (currentSettings.translateTargetLang || "ja");
    let activeModel = currentSettings.translateModel || (currentSettings.aiProvider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash-lite");
    let localTierMode = currentSettings.modelTierFilter === "free" ? "free" : "all";
    let currentTranslatedText = "";

    // Build Translation header: icon + "Translate" + target language <select>
    shell.titleWrap.replaceChildren();
    const titleLabel = document.createElement("span");
    titleLabel.className = "pt-dict-pop-word";
    titleLabel.style.fontSize = "14px";
    titleLabel.textContent = labels.translateTitle;
    shell.titleWrap.appendChild(titleLabel);

    const langSelect = document.createElement("select");
    langSelect.className = "pt-dict-lang-select";
    langSelect.setAttribute("aria-label", labels.translateTitle);
    const langOptions = [
      { value: "ja", label: labels.targetLangJa },
      { value: "en", label: labels.targetLangEn },
      { value: "zh", label: labels.targetLangZh }
    ];
    for (const opt of langOptions) {
      const optionEl = document.createElement("option");
      optionEl.value = opt.value;
      optionEl.textContent = opt.label;
      langSelect.appendChild(optionEl);
    }
    langSelect.value = activeTargetLang;
    shell.titleWrap.appendChild(langSelect);

    // Compact Model Bar right below header
    const modelBar = document.createElement("div");
    modelBar.className = "pt-dict-model-bar";

    const modelSelect = document.createElement("select");
    modelSelect.className = "pt-dict-model-select";
    modelSelect.setAttribute("aria-label", labels.modelSelectLabel);
    modelBar.appendChild(modelSelect);

    const tierToggleBtn = document.createElement("button");
    tierToggleBtn.type = "button";
    tierToggleBtn.className = "pt-dict-tier-pill";
    tierToggleBtn.title = labels.tierToggleTitle;
    modelBar.appendChild(tierToggleBtn);

    shell.card.insertBefore(modelBar, shell.body);

    function syncTierToggleUI() {
      const isFree = localTierMode === "free";
      tierToggleBtn.textContent = isFree ? labels.tierFree : labels.tierAll;
      tierToggleBtn.classList.toggle("is-free", isFree);
      tierToggleBtn.setAttribute("aria-pressed", String(isFree));
    }

    function populateModelSelect() {
      populateInlineModelSelect(modelSelect, localTierMode, activeModel, labels);
    }

    syncTierToggleUI();
    populateModelSelect();

    // Header actions: Pronounce + Copy + Close
    shell.actions.replaceChildren();

    const ttsBtn = document.createElement("button");
    ttsBtn.type = "button";
    ttsBtn.className = "pt-dict-icon-btn";
    ttsBtn.title = labels.pronounce;
    ttsBtn.setAttribute("aria-label", labels.pronounce);
    ttsBtn.appendChild(createSpeakerIcon());
    ttsBtn.addEventListener("click", () => {
      speakWord(currentTranslatedText || cleanText, activeTargetLang);
    });
    shell.actions.appendChild(ttsBtn);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "pt-dict-icon-btn";
    copyBtn.title = labels.copy;
    copyBtn.setAttribute("aria-label", labels.copy);
    copyBtn.appendChild(createCopyIcon());
    const copyTextSpan = document.createElement("span");
    copyBtn.appendChild(copyTextSpan);
    copyBtn.addEventListener("click", () => {
      copyWordSummary(currentTranslatedText || cleanText, copyBtn);
    });
    shell.actions.appendChild(copyBtn);

    shell.actions.appendChild(shell.closeBtn);

    async function runTranslationRequest(nextTargetLang, nextModel = activeModel) {
      const seq = ++activeLookupSeq;
      activeTargetLang = nextTargetLang;
      activeModel = nextModel;
      currentTranslatedText = "";

      shell.body.replaceChildren();
      const sourceDiv = document.createElement("div");
      sourceDiv.className = "pt-dict-translate-source";
      sourceDiv.textContent = cleanText;
      shell.body.appendChild(sourceDiv);

      const statusDiv = document.createElement("div");
      statusDiv.className = "pt-dict-status";
      statusDiv.textContent = labels.translating;
      shell.body.appendChild(statusDiv);

      positionPopover(shell.card, anchorRect);

      let resp = null;
      try {
        resp = await new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(
            {
              type: "DICT_TRANSLATE",
              params: {
                text: cleanText,
                targetLang: nextTargetLang,
                contextSentence: context,
                modelOverride: nextModel
              }
            },
            (response) => {
              if (chrome.runtime?.lastError) {
                reject(new Error(chrome.runtime.lastError.message));
                return;
              }
              resolve(response);
            }
          );
        });
      } catch (err) {
        if (seq !== activeLookupSeq || !shell.card.isConnected) return;
        statusDiv.textContent = err?.message || labels.translateFailed;
        positionPopover(shell.card, anchorRect);
        return;
      }

      if (seq !== activeLookupSeq || !shell.card.isConnected) return;

      if (!resp?.success || !resp.result?.text) {
        statusDiv.textContent = resp?.error || labels.translateFailed;
        positionPopover(shell.card, anchorRect);
        return;
      }

      if (resp.result.model && resp.result.model !== activeModel) {
        activeModel = resp.result.model;
        populateModelSelect();
      }
      currentTranslatedText = resp.result.text;
      shell.body.replaceChildren();

      const previewDiv = document.createElement("div");
      previewDiv.className = "pt-dict-translate-source";
      previewDiv.textContent = cleanText;
      shell.body.appendChild(previewDiv);

      const outputDiv = document.createElement("div");
      outputDiv.className = "pt-dict-translate-output";
      outputDiv.textContent = currentTranslatedText;
      shell.body.appendChild(outputDiv);

      const footerDiv = document.createElement("div");
      footerDiv.className = "pt-dict-translate-footer";

      const metaSpan = document.createElement("span");
      const metaParts = [resp.result.provider, resp.result.model].filter(Boolean);
      metaSpan.textContent = metaParts.join(" · ");
      footerDiv.appendChild(metaSpan);

      if (resp.result.autoSwitchedFrom || resp.result.cached) {
        const badgesWrap = document.createElement("span");
        badgesWrap.style.display = "inline-flex";
        badgesWrap.style.alignItems = "center";
        badgesWrap.style.gap = "4px";
        if (resp.result.autoSwitchedFrom) {
          const autoBadge = document.createElement("span");
          autoBadge.className = "pt-dict-cached-badge";
          autoBadge.textContent = labels.autoSwitched(resp.result.model || activeModel);
          badgesWrap.appendChild(autoBadge);
        }
        if (resp.result.cached) {
          const cachedBadge = document.createElement("span");
          cachedBadge.className = "pt-dict-cached-badge";
          cachedBadge.textContent = labels.cached;
          badgesWrap.appendChild(cachedBadge);
        }
        footerDiv.appendChild(badgesWrap);
      }

      shell.body.appendChild(footerDiv);
      positionPopover(shell.card, anchorRect);
    }

    langSelect.addEventListener("change", () => {
      runTranslationRequest(langSelect.value, activeModel);
    });

    tierToggleBtn.addEventListener("click", () => {
      localTierMode = localTierMode === "free" ? "all" : "free";
      syncTierToggleUI();
      populateModelSelect();
    });

    modelSelect.addEventListener("change", () => {
      const nextModel = modelSelect.value;
      if (!nextModel) return;
      activeModel = nextModel;
      currentSettings.translateModel = nextModel;
      if (typeof chrome !== "undefined" && chrome.storage?.local?.get && chrome.storage?.local?.set) {
        chrome.storage.local.get(SETTINGS_KEY, (res) => {
          if (chrome.runtime?.lastError) return;
          const prev = (res && typeof res[SETTINGS_KEY] === "object" && res[SETTINGS_KEY]) ? res[SETTINGS_KEY] : {};
          chrome.storage.local.set({
            [SETTINGS_KEY]: {
              ...prev,
              translateModel: nextModel
            }
          });
        });
      }
      runTranslationRequest(activeTargetLang, nextModel);
    });

    await runTranslationRequest(activeTargetLang, activeModel);
  }

  function tryTriggerFromSelection(explicitText = "") {
    const now = Date.now();
    if (!explicitText && now - lastTriggerAt < DEDUP_WINDOW_MS) {
      return true;
    }
    lastTriggerAt = now;

    const selInfo = readCurrentSelection(MAX_LOOKUP_LEN);
    if (explicitText) {
      const clean = explicitText.trim();
      if (!clean) return false;
      const useSelRect = selInfo && selInfo.text === clean ? selInfo.rect : null;
      openPopoverForSelection({
        text: clean,
        contextSentence: selInfo?.contextSentence || clean,
        htmlLang: document.documentElement?.lang || "",
        rect: useSelRect
      });
      return true;
    }

    if (!selInfo) return false;
    openPopoverForSelection(selInfo);
    return true;
  }

  function tryTranslateFromSelection(explicitText = "") {
    const selInfo = readCurrentSelection(MAX_TRANSLATE_LEN);
    if (explicitText) {
      const clean = explicitText.trim().slice(0, MAX_TRANSLATE_LEN);
      if (!clean) return false;
      const useSelRect = selInfo && selInfo.text === clean ? selInfo.rect : null;
      openTranslatePopoverForSelection({
        text: clean,
        contextSentence: selInfo?.contextSentence || "",
        rect: useSelRect
      });
      return true;
    }

    if (!selInfo) return false;
    openTranslatePopoverForSelection(selInfo);
    return true;
  }

  function handleSelectionCheck(e) {
    if (!currentSettings.enabled || !currentSettings.tooltipEnabled) {
      return;
    }
    if (isEventInsideHost(e)) return;
    if (isEditableTarget(e?.target)) {
      hideTooltip();
      return;
    }

    // Defer slightly so browser selection state settles after mouseup/keyup
    setTimeout(() => {
      if (!currentSettings.enabled || !currentSettings.tooltipEnabled) {
        hideTooltip();
        return;
      }
      const maxLen = isTranslateActive() ? MAX_TRANSLATE_LEN : MAX_LOOKUP_LEN;
      const selInfo = readCurrentSelection(maxLen);
      if (!selInfo) {
        hideTooltip();
        return;
      }
      showTooltip(selInfo);
    }, 10);
  }

  document.addEventListener("mouseup", handleSelectionCheck, true);

  document.addEventListener("keyup", (e) => {
    if (!currentSettings.enabled || !currentSettings.tooltipEnabled) return;
    if (e.shiftKey || e.key === "Shift" || (e.key && e.key.startsWith("Arrow"))) {
      handleSelectionCheck(e);
    }
  }, true);

  document.addEventListener("mousedown", (e) => {
    if (isEventInsideHost(e)) return;
    if (tooltipEl) hideTooltip();
    if (popoverEl) hidePopover();
  }, true);

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (tooltipEl || popoverEl) {
        hideTooltip();
        hidePopover();
      }
      return;
    }

    if (!currentSettings.enabled || !currentSettings.selectionShortcutEnabled) {
      return;
    }

    const isShortcut = e.altKey && e.shiftKey && (e.code === "KeyD" || (e.key && e.key.toLowerCase() === "d"));
    if (!isShortcut) return;

    const selInfo = readCurrentSelection(MAX_LOOKUP_LEN);
    if (!selInfo) return;

    e.preventDefault();
    e.stopPropagation();
    tryTriggerFromSelection();
  }, true);

  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message) return;
      if (message.type === "DICT_TRIGGER_SELECTION_LOOKUP") {
        if (!currentSettings.enabled) {
          sendResponse({ success: false, reason: "disabled" });
          return;
        }
        const triggered = tryTriggerFromSelection(message.text || "");
        sendResponse({ success: triggered });
        return;
      }
      if (message.type === "DICT_TRIGGER_SELECTION_TRANSLATE") {
        if (!isTranslateActive()) {
          sendResponse({ success: false, reason: "disabled" });
          return;
        }
        const triggered = tryTranslateFromSelection(message.text || "");
        sendResponse({ success: triggered });
      }
    });
  }

  function applyModelsCacheUpdate(rawCache) {
    if (rawCache && typeof rawCache === "object" && Array.isArray(rawCache.models)) {
      cachedModelsProvider = rawCache.provider || null;
      cachedAiModels = rawCache.models;
    } else {
      cachedModelsProvider = null;
      cachedAiModels = [];
    }
  }

  function applySettingsUpdate(newRawSettings, newLang, newModelsCache) {
    if (newLang === "en" || newLang === "ja") {
      currentUiLang = newLang;
    }
    if (newRawSettings !== undefined) {
      currentSettings = mergeSettings(newRawSettings);
    }
    if (newModelsCache !== undefined) {
      applyModelsCacheUpdate(newModelsCache);
    }
    if (!isAnyFeatureActive() && !popoverEl) {
      teardownHost();
    } else if (!currentSettings.enabled) {
      teardownHost();
    } else if (!currentSettings.tooltipEnabled) {
      hideTooltip();
    }
  }

  let hydratedPromise = null;
  function ensureHydrated() {
    if (hydratedPromise) return hydratedPromise;
    if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
      hydratedPromise = new Promise((resolve) => {
        chrome.storage.local.get([SETTINGS_KEY, LANG_KEY, MODELS_CACHE_KEY], (res) => {
          if (!chrome.runtime?.lastError && res) {
            applySettingsUpdate(res?.[SETTINGS_KEY], res?.[LANG_KEY], res?.[MODELS_CACHE_KEY]);
          }
          resolve();
        });
      });
    } else {
      hydratedPromise = Promise.resolve();
    }
    return hydratedPromise;
  }

  // Initial settings hydration
  ensureHydrated();

  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local") return;
      const hasSettings = Boolean(changes[SETTINGS_KEY]);
      const hasLang = Boolean(changes[LANG_KEY]);
      const hasModelsCache = Boolean(changes[MODELS_CACHE_KEY]);
      if (!hasSettings && !hasLang && !hasModelsCache) return;
      applySettingsUpdate(
        hasSettings ? changes[SETTINGS_KEY].newValue : undefined,
        hasLang ? changes[LANG_KEY].newValue : undefined,
        hasModelsCache ? changes[MODELS_CACHE_KEY].newValue : undefined
      );
    });
  }
})();
