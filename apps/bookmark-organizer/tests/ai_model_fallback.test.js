/**
 * Unit & Integration Tests: AI Model Live Quota Verification & Automatic 429/404 Fallback
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "fake-indexeddb/auto";

import {
  DICT_DB_NAME,
  DEFAULT_DICT_SETTINGS,
  DICT_AI_MODELS_CACHE_KEY,
  DICT_MESSAGE_TYPES
} from "../src/dict/dict-constants.js";
import { closeDictDb, clearAiCache } from "../src/dict/dict-db.js";
import {
  getDictSettings,
  saveDictSettings,
  saveAiApiKey,
  listAiModels,
  getCachedAiModels,
  buildFallbackCandidates,
  markModelQuotaStatus,
  verifyAiModels,
  filterModelsByTier,
  explainWithAi,
  translateWithAi
} from "../src/dict/dict-service.js";
import { getLanguage, setLanguage, t } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

describe("AI Model Live Quota Verification & Automatic Fallback", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    closeDictDb();
    const idb = globalThis.indexedDB;
    if (idb) {
      await new Promise((resolve) => {
        const req = idb.deleteDatabase(DICT_DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    }
    await saveDictSettings({ ...DEFAULT_DICT_SETTINGS, enabled: true, aiEnabled: true, translateEnabled: true });
    await saveAiApiKey("test-fallback-key");
    globalThis.fetch = async () => ({
      ok: true,
      status: 200,
      json: async () => ({ models: [] })
    });
    await listAiModels({ provider: "gemini" });
    globalThis.fetch = originalFetch;
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    await clearAiCache().catch(() => {});
    closeDictDb();
  });

  describe("1. buildFallbackCandidates ordering, filtering, and cap", () => {
    it("orders primaryModel first, verified models next, free highQuota/standard next, skips unavailable, and caps at 5", () => {
      const cached = [
        { id: "gemini-unavail-1", tier: "free", highQuota: true, quotaStatus: "unavailable" },
        { id: "gemini-free-std", tier: "free", highQuota: false },
        { id: "gemini-free-lite", tier: "free", highQuota: true },
        { id: "gemini-verified-1", tier: "free", highQuota: false, quotaStatus: "verified" },
        { id: "gemini-verified-lite", tier: "free", highQuota: true, quotaStatus: "verified" },
        { id: "gemini-paid-only", tier: "paid", highQuota: false },
        { id: "gemini-extra-free", tier: "free", highQuota: false }
      ];

      const candidates = buildFallbackCandidates("gemini-2.5-pro", cached, "gemini");

      assert.equal(candidates.length, 5);
      assert.equal(candidates[0], "gemini-2.5-pro");
      // Verified models float ahead of unverified free models (and highQuota verified first)
      assert.equal(candidates[1], "gemini-verified-lite");
      assert.equal(candidates[2], "gemini-verified-1");
      // Next unverified free highQuota, then free standard
      assert.equal(candidates[3], "gemini-free-lite");
      assert.equal(candidates[4], "gemini-free-std");
      assert.ok(!candidates.includes("gemini-unavail-1"));
      assert.ok(!candidates.includes("gemini-paid-only"));
    });

    it("falls back to built-in Gemini free models when cache is empty and skips unavailable built-ins", () => {
      const emptyCacheCandidates = buildFallbackCandidates("gemini-2.5-pro", [], "gemini");
      assert.deepEqual(emptyCacheCandidates, [
        "gemini-2.5-pro",
        "gemini-2.5-flash-lite",
        "gemini-2.5-flash",
        "gemini-2.0-flash"
      ]);

      const partialUnavailable = [
        { id: "gemini-2.5-flash-lite", tier: "free", highQuota: true, quotaStatus: "unavailable" }
      ];
      const filtered = buildFallbackCandidates("gemini-2.5-pro", partialUnavailable, "gemini");
      assert.ok(!filtered.includes("gemini-2.5-flash-lite"));
      assert.deepEqual(filtered, [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-2.0-flash"
      ]);
    });
  });

  describe("2. markModelQuotaStatus & filterModelsByTier", () => {
    it("updates cache quotaStatus and sorts verified to top and unavailable to bottom", async () => {
      await markModelQuotaStatus("gemini", "gemini-2.5-flash", "unavailable");
      await markModelQuotaStatus("gemini", "gemini-2.0-flash", "verified");
      await markModelQuotaStatus("gemini", "gemini-2.5-pro", "unavailable");

      const cached = await getCachedAiModels("gemini");
      assert.equal(cached[0].id, "gemini-2.0-flash");
      assert.equal(cached[0].quotaStatus, "verified");

      const tailIds = cached.slice(1).map((m) => m.id);
      assert.ok(tailIds.includes("gemini-2.5-flash"));
      assert.ok(tailIds.includes("gemini-2.5-pro"));
      assert.ok(cached.slice(1).every((m) => m.quotaStatus === "unavailable"));
    });

    it("filterModelsByTier('free') excludes unavailable models unless all free models are unavailable and sorts verified first", () => {
      const mixed = [
        { id: "gemini-free-untested", tier: "free", highQuota: false },
        { id: "gemini-free-dead", tier: "free", highQuota: true, quotaStatus: "unavailable" },
        { id: "gemini-free-ok", tier: "free", highQuota: false, quotaStatus: "verified" },
        { id: "gemini-paid-ok", tier: "paid", highQuota: false, quotaStatus: "verified" }
      ];

      const freeFiltered = filterModelsByTier(mixed, "free");
      assert.deepEqual(
        freeFiltered.map((m) => m.id),
        ["gemini-free-ok", "gemini-free-untested"]
      );

      const allUnavailable = [
        { id: "gemini-a", tier: "free", highQuota: true, quotaStatus: "unavailable" },
        { id: "gemini-b", tier: "free", highQuota: false, quotaStatus: "unavailable" }
      ];
      assert.deepEqual(
        filterModelsByTier(allUnavailable, "free").map((m) => m.id),
        ["gemini-a", "gemini-b"]
      );
    });
  });

  describe("3. Runtime automatic fallback in translateWithAi and explainWithAi", () => {
    it("translateWithAi falls back on 429, marks failed as unavailable & winner as verified, updates setting, and returns autoSwitchedFrom", async () => {
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        translateModel: "gemini-2.5-pro",
        translateEnabled: true,
        translateTargetLang: "ja"
      });
      await markModelQuotaStatus("gemini", "gemini-2.5-flash-lite", "verified");

      const calledModels = [];
      globalThis.fetch = async (url) => {
        const match = String(url).match(/\/models\/([^:]+):generateContent/);
        const modelId = match ? decodeURIComponent(match[1]) : "";
        calledModels.push(modelId);
        if (modelId === "gemini-2.5-pro") {
          return {
            ok: false,
            status: 429,
            text: async () => "Quota exceeded (limit: 0)"
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: "こんにちは" }] } }]
          })
        };
      };

      const res = await translateWithAi({ text: "Hello fallback", targetLang: "ja" });
      assert.deepEqual(calledModels, ["gemini-2.5-pro", "gemini-2.5-flash-lite"]);
      assert.equal(res.text, "こんにちは");
      assert.equal(res.model, "gemini-2.5-flash-lite");
      assert.equal(res.autoSwitchedFrom, "gemini-2.5-pro");

      const updatedSettings = await getDictSettings();
      assert.equal(updatedSettings.translateModel, "gemini-2.5-flash-lite");

      const cached = await getCachedAiModels("gemini");
      assert.equal(cached.find((m) => m.id === "gemini-2.5-pro")?.quotaStatus, "unavailable");
      assert.equal(cached.find((m) => m.id === "gemini-2.5-flash-lite")?.quotaStatus, "verified");
    });

    it("explainWithAi falls back on 404/429, preserves settings when modelOverride is set, and returns autoSwitchedFrom", async () => {
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        aiModel: "gemini-2.5-flash"
      });
      await markModelQuotaStatus("gemini", "gemini-2.0-flash", "verified");

      const calledModels = [];
      globalThis.fetch = async (url) => {
        const match = String(url).match(/\/models\/([^:]+):generateContent/);
        const modelId = match ? decodeURIComponent(match[1]) : "";
        calledModels.push(modelId);
        if (modelId === "gemini-missing-model") {
          return {
            ok: false,
            status: 404,
            text: async () => "Model not found"
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: "Contextual meaning here." }] } }]
          })
        };
      };

      const res = await explainWithAi({
        word: "ephemeral",
        language: "en",
        contextSentence: "Fame is ephemeral.",
        modelOverride: "gemini-missing-model"
      });

      assert.deepEqual(calledModels, ["gemini-missing-model", "gemini-2.0-flash"]);
      assert.equal(res.text, "Contextual meaning here.");
      assert.equal(res.model, "gemini-2.0-flash");
      assert.equal(res.autoSwitchedFrom, "gemini-missing-model");

      // Explicit modelOverride must NOT overwrite saved aiModel setting
      const settingsAfter = await getDictSettings();
      assert.equal(settingsAfter.aiModel, "gemini-2.5-flash");

      const cached = await getCachedAiModels("gemini");
      assert.equal(cached.find((m) => m.id === "gemini-missing-model")?.quotaStatus, "unavailable");
      assert.equal(cached.find((m) => m.id === "gemini-2.0-flash")?.quotaStatus, "verified");
    });

    it("respects allowFallback: false and throws immediately on 429", async () => {
      let fetchCalls = 0;
      globalThis.fetch = async () => {
        fetchCalls++;
        return {
          ok: false,
          status: 429,
          text: async () => "Quota exceeded"
        };
      };

      await assert.rejects(
        () => translateWithAi({
          text: "No fallback test",
          targetLang: "ja",
          modelOverride: "gemini-2.5-pro",
          allowFallback: false
        }),
        /429/
      );
      assert.equal(fetchCalls, 1);
    });
  });

  describe("4. verifyAiModels live probing & background wiring", () => {
    it("probes candidate models (200 vs 429 vs 404 vs 403), sorts verified first, and computes recommendations", async () => {
      const probed = [];
      globalThis.fetch = async (url, init) => {
        const strUrl = String(url);
        if (strUrl.includes("/v1beta/models?")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              models: [
                { name: "models/gemini-2.5-flash-lite", displayName: "Flash Lite", supportedGenerationMethods: ["generateContent"] },
                { name: "models/gemini-2.5-flash", displayName: "Flash", supportedGenerationMethods: ["generateContent"] },
                { name: "models/gemini-2.0-flash", displayName: "2.0 Flash", supportedGenerationMethods: ["generateContent"] },
                { name: "models/gemini-2.5-pro", displayName: "Pro", supportedGenerationMethods: ["generateContent"] },
                { name: "models/gemini-3.5-flash-lite", displayName: "3.5 Flash Lite", supportedGenerationMethods: ["generateContent"] }
              ]
            })
          };
        }

        const match = strUrl.match(/\/models\/([^:]+):generateContent/);
        const modelId = match ? decodeURIComponent(match[1]) : "";
        const body = JSON.parse(init.body);
        assert.equal(body.generationConfig.maxOutputTokens, 1);
        assert.equal(body.contents[0].parts[0].text, "ok");
        probed.push(modelId);

        if (modelId === "gemini-3.5-flash-lite") {
          return { ok: false, status: 404, text: async () => "Not found" };
        }
        if (modelId === "gemini-2.5-pro") {
          return { ok: false, status: 403, text: async () => "Forbidden" };
        }
        if (modelId === "gemini-2.5-flash-lite") {
          return { ok: false, status: 429, text: async () => "Zero quota" };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })
        };
      };

      const res = await verifyAiModels({ provider: "gemini", maxCandidates: 8 });
      assert.equal(probed.length, 5);
      assert.equal(res.verifiedCount, 2);
      assert.equal(res.unavailableCount, 3);
      assert.equal(res.recommendedExplainModel, "gemini-2.5-flash");
      assert.equal(res.recommendedTranslateModel, "gemini-2.5-flash");

      // Verified models must be sorted first, unavailable at the bottom
      assert.deepEqual(
        res.models.slice(0, 2).map((m) => m.id),
        ["gemini-2.5-flash", "gemini-2.0-flash"]
      );
      assert.ok(res.models.slice(0, 2).every((m) => m.quotaStatus === "verified"));
      assert.ok(res.models.slice(2).every((m) => m.quotaStatus === "unavailable"));

      // Saved to cache
      const cached = await getCachedAiModels("gemini");
      assert.equal(cached.length, 5);
      assert.equal(cached[0].quotaStatus, "verified");
    });

    it("background DICT_VERIFY_AI_MODELS message handler delegates to verifyAiModels", async () => {
      const prevChrome = globalThis.chrome;
      const listeners = [];
      const storageState = {
        powerless_toy_dict_settings: { ...DEFAULT_DICT_SETTINGS, enabled: true, aiEnabled: true },
        powerless_toy_dict_ai_key: "bg-verify-key"
      };

      globalThis.chrome = {
        runtime: {
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} },
          onMessage: { addListener: (fn) => listeners.push(fn) },
          getURL: (p) => `chrome-extension://test-ext/${p}`,
          id: "test-ext"
        },
        storage: {
          local: {
            get: async (key) => (typeof key === "string" ? { [key]: storageState[key] } : { ...storageState }),
            set: async (obj) => { Object.assign(storageState, obj); }
          },
          onChanged: { addListener: () => {} }
        },
        contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
        commands: { onCommand: { addListener: () => {} }, getAll: async () => [] },
        tabs: { query: async () => [], onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} } },
        windows: { onFocusChanged: { addListener: () => {} } },
        action: { onClicked: { addListener: () => {} }, setIcon: async () => {}, setTitle: async () => {} }
      };

      globalThis.fetch = async (url) => {
        if (String(url).includes("/v1beta/models?")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              models: [
                { name: "models/gemini-2.5-flash-lite", displayName: "Flash Lite", supportedGenerationMethods: ["generateContent"] }
              ]
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ candidates: [{ content: { parts: [{ text: "ok" }] } }] })
        };
      };

      try {
        await import(`../src/background/index.js?verify_models_test=${Date.now()}`);
        const listener = listeners[listeners.length - 1];
        const resp = await new Promise((resolve) => {
          listener({ type: DICT_MESSAGE_TYPES.VERIFY_AI_MODELS, provider: "gemini" }, {}, resolve);
        });
        assert.equal(resp.success, true);
        assert.equal(resp.result.verifiedCount, 1);
        assert.equal(resp.result.recommendedTranslateModel, "gemini-2.5-flash-lite");
      } finally {
        globalThis.chrome = prevChrome;
      }
    });
  });

  describe("5. Static UI, i18n (EN/JA only, zero Chinese), and zero innerHTML guarantees", () => {
    it("contains zero innerHTML and zero Chinese characters across modified source files", () => {
      const filesToCheck = [
        "src/dict/dict-service.js",
        "src/background/index.js",
        "src/newtab/index.html",
        "src/newtab/i18n.js",
        "src/content/dict-selection.js"
      ];
      for (const rel of filesToCheck) {
        const content = fs.readFileSync(path.join(appDir, rel), "utf8");
        assert.equal(content.includes("innerHTML"), false, `${rel} must not use innerHTML`);
        assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(content), false, `${rel} must not contain Chinese characters`);
      }

      const html = fs.readFileSync(path.join(appDir, "src/newtab/index.html"), "utf8");
      assert.ok(html.includes('id="dictAiVerifyModelsBtn"'), "index.html must include #dictAiVerifyModelsBtn");
      assert.ok(html.includes('id="dictAiFetchModelsBtn"'), "index.html must preserve #dictAiFetchModelsBtn");
    });

    it("provides EN and JA translations for verify-working UI keys without Chinese", () => {
      const prev = getLanguage();
      try {
        setLanguage("en");
        assert.equal(t("dictAiVerifyModelsBtn"), "Verify Working");
        assert.equal(t("dictModelNoQuotaTag"), "No quota");
        assert.match(t("dictAiModelsVerified", 3, 5), /Verified 3 working models · Skipped 5 no-quota models/);

        setLanguage("ja");
        assert.equal(t("dictAiVerifyModelsBtn"), "利用可能モデルを確認");
        assert.equal(t("dictModelNoQuotaTag"), "クォータなし");
        assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(t("dictAiModelsVerified", 3, 5)), false);
      } finally {
        setLanguage(prev);
      }
    });
  });
});
