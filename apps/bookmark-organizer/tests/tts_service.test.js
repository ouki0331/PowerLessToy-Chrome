import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import "fake-indexeddb/auto";

import {
  DEFAULT_DICT_SETTINGS,
  DICT_SETTINGS_STORAGE_KEY,
  DICT_MESSAGE_TYPES
} from "../src/dict/dict-constants.js";
import {
  getDictSettings,
  saveDictSettings,
  normalizeTtsEndpoint,
  parseTtsVoicesResponse,
  fetchTtsVoices,
  synthesizeTtsAudio
} from "../src/dict/dict-service.js";
import { buildTarget } from "../scripts/build-extension.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

describe("Dual-Engine Offline / Local TTS Service & UI Guarantees", () => {
  let originalFetch;
  let originalChrome;

  beforeEach(async () => {
    originalFetch = globalThis.fetch;
    originalChrome = globalThis.chrome;
    delete globalThis.chrome;
    await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalChrome !== undefined) {
      globalThis.chrome = originalChrome;
    } else {
      delete globalThis.chrome;
    }
  });

  describe("DEFAULT_DICT_SETTINGS & DICT_MESSAGE_TYPES", () => {
    it("exposes TTS defaults and message types", () => {
      assert.equal(DEFAULT_DICT_SETTINGS.ttsEngine, "browser");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsBrowserVoiceEn, "");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsBrowserVoiceJa, "");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsServerUrl, "http://192.168.0.200:8880");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsServerVoiceEn, "af_heart");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsServerVoiceJa, "jf_alpha");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsServerModel, "kokoro");
      assert.equal(DEFAULT_DICT_SETTINGS.ttsSpeed, 1.0);

      assert.equal(DICT_MESSAGE_TYPES.TTS_SPEAK, "DICT_TTS_SPEAK");
      assert.equal(DICT_MESSAGE_TYPES.TTS_LIST_VOICES, "DICT_TTS_LIST_VOICES");
    });

    it("persists and normalizes TTS settings via getDictSettings / saveDictSettings", async () => {
      const updated = await saveDictSettings({
        ttsEngine: "server",
        ttsBrowserVoiceEn: "Samantha",
        ttsBrowserVoiceJa: "Kyoko",
        ttsServerUrl: "https://tts.local:9000",
        ttsServerVoiceEn: "bf_emma",
        ttsServerVoiceJa: "jm_kumo",
        ttsServerModel: "kokoro-v1",
        ttsSpeed: 1.25
      });

      assert.equal(updated.ttsEngine, "server");
      assert.equal(updated.ttsBrowserVoiceEn, "Samantha");
      assert.equal(updated.ttsBrowserVoiceJa, "Kyoko");
      assert.equal(updated.ttsServerUrl, "https://tts.local:9000");
      assert.equal(updated.ttsServerVoiceEn, "bf_emma");
      assert.equal(updated.ttsServerVoiceJa, "jm_kumo");
      assert.equal(updated.ttsServerModel, "kokoro-v1");
      assert.equal(updated.ttsSpeed, 1.25);

      const reloaded = await getDictSettings();
      assert.deepEqual(
        {
          ttsEngine: reloaded.ttsEngine,
          ttsBrowserVoiceEn: reloaded.ttsBrowserVoiceEn,
          ttsBrowserVoiceJa: reloaded.ttsBrowserVoiceJa,
          ttsServerUrl: reloaded.ttsServerUrl,
          ttsServerVoiceEn: reloaded.ttsServerVoiceEn,
          ttsServerVoiceJa: reloaded.ttsServerVoiceJa,
          ttsServerModel: reloaded.ttsServerModel,
          ttsSpeed: reloaded.ttsSpeed
        },
        {
          ttsEngine: "server",
          ttsBrowserVoiceEn: "Samantha",
          ttsBrowserVoiceJa: "Kyoko",
          ttsServerUrl: "https://tts.local:9000",
          ttsServerVoiceEn: "bf_emma",
          ttsServerVoiceJa: "jm_kumo",
          ttsServerModel: "kokoro-v1",
          ttsSpeed: 1.25
        }
      );

      // Clamps out-of-range speed and invalid engine
      const clamped = await saveDictSettings({ ttsEngine: "unknown", ttsSpeed: 5.0 });
      assert.equal(clamped.ttsEngine, "browser");
      assert.equal(clamped.ttsSpeed, 2.0);
    });
  });

  describe("normalizeTtsEndpoint", () => {
    it("normalizes http and https URLs, strips trailing paths, and produces portless match pattern", () => {
      const local = normalizeTtsEndpoint("http://192.168.0.200:8880/");
      assert.equal(local.origin, "http://192.168.0.200:8880");
      assert.equal(local.originPattern, "http://192.168.0.200/*");
      assert.equal(local.speechUrl, "http://192.168.0.200:8880/v1/audio/speech");
      assert.equal(local.voicesUrl, "http://192.168.0.200:8880/v1/audio/voices");

      const subpath = normalizeTtsEndpoint("https://voice.example.com/kokoro/v1/audio/speech");
      assert.equal(subpath.origin, "https://voice.example.com");
      assert.equal(subpath.originPattern, "https://voice.example.com/*");
      assert.equal(subpath.speechUrl, "https://voice.example.com/kokoro/v1/audio/speech");
      assert.equal(subpath.voicesUrl, "https://voice.example.com/kokoro/v1/audio/voices");
    });

    it("throws on empty, malformed, or non-http/https schemes", () => {
      assert.throws(() => normalizeTtsEndpoint(""), /required/i);
      assert.throws(() => normalizeTtsEndpoint("not-a-url"), /Invalid/i);
      assert.throws(() => normalizeTtsEndpoint("ftp://192.168.0.200:8880"), /http/i);
      assert.throws(() => normalizeTtsEndpoint("file:///tmp/tts"), /http/i);
      assert.throws(() => normalizeTtsEndpoint("javascript:alert(1)"), /http/i);
    });
  });

  describe("parseTtsVoicesResponse", () => {
    it("parses object arrays with id, name, overall_grade and tags langGroup", () => {
      const parsed = parseTtsVoicesResponse({
        voices: [
          { id: "af_heart", name: "Heart", overall_grade: "A" },
          { id: "jf_alpha", name: "Alpha", overall_grade: "B+" },
          { id: "custom_jp", name: "Custom JP", language: "ja-JP" },
          { id: "zf_xiaobei", name: "Xiaobei", overall_grade: "C" }
        ]
      });

      assert.deepEqual(parsed, [
        { id: "af_heart", name: "Heart", overall_grade: "A", langGroup: "en" },
        { id: "jf_alpha", name: "Alpha", overall_grade: "B+", langGroup: "ja" },
        { id: "custom_jp", name: "Custom JP", overall_grade: "", langGroup: "ja" },
        { id: "zf_xiaobei", name: "Xiaobei", overall_grade: "C", langGroup: "other" }
      ]);
    });

    it("parses string arrays and deduplicates entries", () => {
      const parsed = parseTtsVoicesResponse({
        voices: ["af_heart", "bf_emma", "jf_alpha", "jm_kumo", "af_heart", "ef_dora"]
      });

      assert.deepEqual(parsed, [
        { id: "af_heart", name: "af_heart", overall_grade: "", langGroup: "en" },
        { id: "bf_emma", name: "bf_emma", overall_grade: "", langGroup: "en" },
        { id: "jf_alpha", name: "jf_alpha", overall_grade: "", langGroup: "ja" },
        { id: "jm_kumo", name: "jm_kumo", overall_grade: "", langGroup: "ja" },
        { id: "ef_dora", name: "ef_dora", overall_grade: "", langGroup: "other" }
      ]);
    });
  });

  describe("fetchTtsVoices & synthesizeTtsAudio", () => {
    it("fetches voices from /v1/audio/voices and parses response", async () => {
      let calledUrl = "";
      globalThis.fetch = async (url, init) => {
        calledUrl = url;
        assert.equal(init.method, "GET");
        return {
          ok: true,
          status: 200,
          json: async () => ({ voices: ["af_heart", "jf_alpha"] })
        };
      };

      const res = await fetchTtsVoices("http://192.168.0.200:8880");
      assert.equal(calledUrl, "http://192.168.0.200:8880/v1/audio/voices");
      assert.equal(res.origin, "http://192.168.0.200:8880");
      assert.equal(res.voices.length, 2);
      assert.equal(res.voices[0].langGroup, "en");
      assert.equal(res.voices[1].langGroup, "ja");
    });

    it("synthesizes audio via POST /v1/audio/speech and handles >32KB chunked base64 conversion", async () => {
      const largeBytes = new Uint8Array(70000);
      for (let i = 0; i < largeBytes.length; i++) {
        largeBytes[i] = i % 251;
      }

      let capturedRequest = null;
      globalThis.fetch = async (url, init) => {
        capturedRequest = { url, init, body: JSON.parse(init.body) };
        return {
          ok: true,
          status: 200,
          headers: { get: (name) => (name.toLowerCase() === "content-type" ? "audio/mpeg; charset=binary" : null) },
          arrayBuffer: async () => largeBytes.buffer
        };
      };

      const result = await synthesizeTtsAudio({
        text: "Hello world",
        lang: "en",
        serverUrl: "http://192.168.0.200:8880",
        voice: "af_heart",
        model: "kokoro",
        speed: 1.1
      });

      assert.equal(capturedRequest.url, "http://192.168.0.200:8880/v1/audio/speech");
      assert.equal(capturedRequest.init.method, "POST");
      assert.deepEqual(capturedRequest.body, {
        model: "kokoro",
        input: "Hello world",
        voice: "af_heart",
        response_format: "mp3",
        speed: 1.1
      });
      assert.equal(result.mimeType, "audio/mpeg");
      const decoded = Buffer.from(result.audioBase64, "base64");
      assert.equal(decoded.length, largeBytes.length);
      assert.equal(decoded[0], largeBytes[0]);
      assert.equal(decoded[69999], largeBytes[69999]);
    });

    it("throws descriptive errors on HTTP error or empty text", async () => {
      await assert.rejects(() => synthesizeTtsAudio({ text: "   " }), /Text is required/);

      globalThis.fetch = async () => ({
        ok: false,
        status: 503,
        text: async () => "Backend unavailable"
      });
      await assert.rejects(
        () => synthesizeTtsAudio({ text: "test", serverUrl: "http://192.168.0.200:8880" }),
        /TTS server error \(503\)/
      );
    });
  });

  describe("Background Service Worker TTS Message Endpoints", () => {
    it("routes DICT_TTS_LIST_VOICES and DICT_TTS_SPEAK messages", async () => {
      let registeredListener = null;
      globalThis.chrome = {
        runtime: {
          onMessage: {
            addListener: (fn) => {
              registeredListener = fn;
            }
          }
        },
        storage: {
          local: {
            get: async () => ({}),
            set: async () => {}
          }
        }
      };

      await import(`../src/background/index.js?tts_test=${Date.now()}`);
      assert.equal(typeof registeredListener, "function");

      globalThis.fetch = async (url) => {
        if (url.endsWith("/v1/audio/voices")) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ voices: [{ id: "jf_alpha", name: "Alpha", overall_grade: "A" }] })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => "audio/mpeg" },
          arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer
        };
      };

      const voicesResp = await new Promise((resolve) => {
        registeredListener(
          { type: DICT_MESSAGE_TYPES.TTS_LIST_VOICES, serverUrl: "http://192.168.0.200:8880" },
          {},
          resolve
        );
      });
      assert.equal(voicesResp.success, true);
      assert.equal(voicesResp.voices[0].id, "jf_alpha");

      const speakResp = await new Promise((resolve) => {
        registeredListener(
          {
            type: DICT_MESSAGE_TYPES.TTS_SPEAK,
            params: {
              text: "さくら",
              lang: "ja",
              serverUrl: "http://192.168.0.200:8880",
              voice: "jf_alpha",
              model: "kokoro",
              speed: 1.0
            }
          },
          {},
          resolve
        );
      });
      assert.equal(speakResp.success, true);
      assert.equal(speakResp.result.mimeType, "audio/mpeg");
      assert.equal(speakResp.result.audioBase64, Buffer.from([1, 2, 3, 4]).toString("base64"));
    });
  });

  describe("dict-selection.js Dual-Engine TTS & Automatic Fallback", () => {
    function createDomEnv({ initialSettings, onSendMessage, audioPlayBehavior = "resolve" }) {
      const spokenUtterances = [];
      const playedAudios = [];

      function createNode(tagName) {
        const listeners = new Map();
        const children = [];
        const attrs = new Map();
        const classSet = new Set();
        let textVal = "";
        let nodeShadow = null;
        const node = {
          tagName: String(tagName || "DIV").toUpperCase(),
          nodeType: 1,
          style: {},
          children,
          isConnected: true,
          get shadowRoot() { return nodeShadow; },
          attachShadow() {
            nodeShadow = createNode("SHADOW");
            return nodeShadow;
          },
          setAttribute(k, v) {
            attrs.set(k, String(v));
            if (k === "class") {
              classSet.clear();
              String(v).split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
            }
          },
          getAttribute(k) { return attrs.get(k) || null; },
          classList: {
            add: (...cls) => cls.forEach((c) => classSet.add(c)),
            remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
            toggle: (c, force) => {
              const next = force !== undefined ? Boolean(force) : !classSet.has(c);
              if (next) classSet.add(c);
              else classSet.delete(c);
            },
            contains: (c) => classSet.has(c)
          },
          set className(val) {
            classSet.clear();
            String(val || "").split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
          },
          get className() { return Array.from(classSet).join(" "); },
          set textContent(val) { textVal = String(val ?? ""); },
          get textContent() { return textVal; },
          appendChild(child) {
            children.push(child);
            return child;
          },
          insertBefore(child, ref) {
            const idx = children.indexOf(ref);
            if (idx === -1) children.push(child);
            else children.splice(idx, 0, child);
            return child;
          },
          replaceChildren(...nodes) {
            children.length = 0;
            children.push(...nodes);
          },
          remove() {
            node.isConnected = false;
          },
          querySelector(sel) {
            if (sel === "style") {
              return children.find((c) => c.tagName === "STYLE") || null;
            }
            return null;
          },
          getBoundingClientRect: () => ({ top: 100, bottom: 120, left: 100, right: 200, width: 100, height: 20 }),
          addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
          },
          click() {
            (listeners.get("click") || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
          }
        };
        return node;
      }

      const docListeners = new Map();
      const body = createNode("BODY");
      const docEl = createNode("HTML");
      docEl.lang = "en";
      docEl.appendChild(body);

      const mockDocument = {
        documentElement: docEl,
        body,
        activeElement: body,
        createElement: (tag) => createNode(tag),
        createElementNS: (_ns, tag) => createNode(tag),
        getElementById: () => null,
        addEventListener(type, fn) {
          if (!docListeners.has(type)) docListeners.set(type, []);
          docListeners.get(type).push(fn);
        }
      };

      const runtimeListeners = [];
      class MockUtterance {
        constructor(text) {
          this.text = text;
          this.lang = "";
          this.rate = 1.0;
          this.voice = null;
        }
      }
      class MockAudio {
        constructor(src) {
          this.src = src;
          this._listeners = new Map();
        }
        addEventListener(type, fn) {
          if (!this._listeners.has(type)) this._listeners.set(type, []);
          this._listeners.get(type).push(fn);
        }
        pause() {}
        play() {
          playedAudios.push(this.src);
          if (audioPlayBehavior === "reject") {
            return Promise.reject(new Error("CSP media-src blocked"));
          }
          return Promise.resolve();
        }
      }

      const mockVoices = [
        { name: "Samantha", voiceURI: "com.apple.voice.Samantha", lang: "en-US" },
        { name: "Kyoko", voiceURI: "com.apple.voice.Kyoko", lang: "ja-JP" }
      ];

      const mockWindow = {
        innerWidth: 1280,
        innerHeight: 800,
        getSelection: () => null,
        SpeechSynthesisUtterance: MockUtterance,
        speechSynthesis: {
          cancel() {},
          getVoices: () => mockVoices,
          speak(utt) {
            spokenUtterances.push(utt);
          }
        }
      };
      mockWindow.window = mockWindow;

      const sandbox = {
        window: mockWindow,
        document: mockDocument,
        navigator: { language: "en-US" },
        SpeechSynthesisUtterance: MockUtterance,
        Audio: MockAudio,
        setTimeout,
        clearTimeout,
        Promise,
        Date,
        chrome: {
          runtime: {
            onMessage: {
              addListener: (fn) => runtimeListeners.push(fn)
            },
            sendMessage: (msg, cb) => onSendMessage(msg, cb)
          },
          storage: {
            local: {
              get: (_keys, cb) => cb({
                [DICT_SETTINGS_STORAGE_KEY]: initialSettings,
                powerless_toy_lang: "en"
              }),
              set: () => {}
            },
            onChanged: { addListener: () => {} }
          }
        }
      };

      const selSrc = fs.readFileSync(path.join(appDir, "src/content/dict-selection.js"), "utf8");
      vm.runInNewContext(selSrc, sandbox, { filename: "dict-selection.js" });

      function findPronounceBtn(node) {
        if (!node) return null;
        if (node.tagName === "BUTTON" && node.getAttribute("aria-label") === "Pronounce") {
          return node;
        }
        for (const c of node.children || []) {
          const found = findPronounceBtn(c);
          if (found) return found;
        }
        return null;
      }

      return {
        spokenUtterances,
        playedAudios,
        async triggerLookupAndClickPronounce() {
          runtimeListeners[0]({ type: "DICT_TRIGGER_SELECTION_LOOKUP", text: "bookmark" }, {}, () => {});
          await new Promise((r) => setTimeout(r, 20));
          const host = docEl.children.find((c) => c.id === "powerless-toy-dict-host" || c.tagName === "DIV");
          const btn = findPronounceBtn(host?.shadowRoot);
          assert.ok(btn, "Pronounce button should be rendered in popover");
          btn.click();
          await new Promise((r) => setTimeout(r, 20));
        }
      };
    }

    it("uses configured browser voice and speed when ttsEngine is browser", async () => {
      const env = createDomEnv({
        initialSettings: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          ttsEngine: "browser",
          ttsBrowserVoiceEn: "com.apple.voice.Samantha",
          ttsSpeed: 1.25
        },
        onSendMessage: (msg, cb) => {
          if (msg.type === "DICT_SEARCH") {
            cb({
              success: true,
              detectedLang: "en",
              enEnEntries: [{ word: "bookmark", senses: [{ definition: "a marker for a page" }] }],
              enJaEntries: []
            });
          }
        }
      });

      await env.triggerLookupAndClickPronounce();
      assert.equal(env.playedAudios.length, 0);
      assert.equal(env.spokenUtterances.length, 1);
      assert.equal(env.spokenUtterances[0].voice.name, "Samantha");
      assert.equal(env.spokenUtterances[0].rate, 1.25);
    });

    it("uses Local TTS server Audio playback when ttsEngine is server", async () => {
      const b64 = Buffer.from([73, 68, 51]).toString("base64");
      const env = createDomEnv({
        initialSettings: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          ttsEngine: "server",
          ttsServerUrl: "http://192.168.0.200:8880",
          ttsServerVoiceEn: "af_heart",
          ttsSpeed: 0.9
        },
        onSendMessage: (msg, cb) => {
          if (msg.type === "DICT_SEARCH") {
            cb({
              success: true,
              detectedLang: "en",
              enEnEntries: [{ word: "bookmark", senses: [{ definition: "a marker for a page" }] }],
              enJaEntries: []
            });
          } else if (msg.type === "DICT_TTS_SPEAK") {
            assert.equal(msg.params.voice, "af_heart");
            assert.equal(msg.params.speed, 0.9);
            cb({ success: true, result: { audioBase64: b64, mimeType: "audio/mpeg" } });
          }
        }
      });

      await env.triggerLookupAndClickPronounce();
      assert.equal(env.playedAudios.length, 1);
      assert.equal(env.playedAudios[0], `data:audio/mpeg;base64,${b64}`);
      assert.equal(env.spokenUtterances.length, 0);
    });

    it("falls back gracefully to Browser TTS when server TTS fails or Audio playback is blocked", async () => {
      const envServerErr = createDomEnv({
        initialSettings: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          ttsEngine: "server",
          ttsBrowserVoiceEn: "com.apple.voice.Samantha"
        },
        onSendMessage: (msg, cb) => {
          if (msg.type === "DICT_SEARCH") {
            cb({
              success: true,
              detectedLang: "en",
              enEnEntries: [{ word: "bookmark", senses: [{ definition: "a marker" }] }],
              enJaEntries: []
            });
          } else if (msg.type === "DICT_TTS_SPEAK") {
            cb({ success: false, error: "Connection refused" });
          }
        }
      });

      await envServerErr.triggerLookupAndClickPronounce();
      assert.equal(envServerErr.playedAudios.length, 0);
      assert.equal(envServerErr.spokenUtterances.length, 1);
      assert.equal(envServerErr.spokenUtterances[0].text, "bookmark");

      const envCspErr = createDomEnv({
        initialSettings: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          ttsEngine: "server"
        },
        audioPlayBehavior: "reject",
        onSendMessage: (msg, cb) => {
          if (msg.type === "DICT_SEARCH") {
            cb({
              success: true,
              detectedLang: "en",
              enEnEntries: [{ word: "bookmark", senses: [{ definition: "a marker" }] }],
              enJaEntries: []
            });
          } else if (msg.type === "DICT_TTS_SPEAK") {
            cb({ success: true, result: { audioBase64: "AAAA", mimeType: "audio/mpeg" } });
          }
        }
      });

      await envCspErr.triggerLookupAndClickPronounce();
      assert.equal(envCspErr.spokenUtterances.length, 1);
    });
  });

  describe("Permissions, Zero innerHTML & EN/JA-only Guarantees", () => {
    it("declares optional_host_permissions without adding <all_urls> to host_permissions", () => {
      buildTarget("chrome");
      buildTarget("firefox");

      for (const relPath of ["manifest.base.json", "manifest.json", "dist/chrome/manifest.json", "dist/firefox/manifest.json"]) {
        const manifest = JSON.parse(fs.readFileSync(path.join(appDir, relPath), "utf8"));
        assert.deepEqual(manifest.optional_host_permissions, ["http://*/*", "https://*/*"], relPath);
        assert.equal(manifest.host_permissions.includes("<all_urls>"), false, relPath);
        assert.equal(manifest.permissions.includes("<all_urls>"), false, relPath);
      }
    });

    it("has zero innerHTML in dict-selection.js and TTS code in app.js, and zero Chinese characters in UI", async () => {
      const selSrc = fs.readFileSync(path.join(appDir, "src/content/dict-selection.js"), "utf8");
      const i18nSrc = fs.readFileSync(path.join(appDir, "src/newtab/i18n.js"), "utf8");
      const htmlSrc = fs.readFileSync(path.join(appDir, "src/newtab/index.html"), "utf8");
      const appSrc = fs.readFileSync(path.join(appDir, "src/newtab/app.js"), "utf8");

      assert.equal(selSrc.includes("innerHTML"), false, "dict-selection.js must never use innerHTML");
      const ttsSectionStart = appSrc.indexOf("const DEFAULT_TTS_SERVER_VOICES");
      const ttsSectionEnd = appSrc.indexOf("async function openDictSettingsModal()");
      assert.ok(ttsSectionStart > 0 && ttsSectionEnd > ttsSectionStart);
      assert.equal(
        appSrc.slice(ttsSectionStart, ttsSectionEnd).includes("innerHTML"),
        false,
        "TTS UI functions in app.js must never use innerHTML"
      );

      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(selSrc), false, "dict-selection.js must have zero Chinese");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(i18nSrc), false, "i18n.js must have zero Chinese");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(htmlSrc), false, "index.html must have zero Chinese");
      assert.equal(
        SIMPLIFIED_CHINESE_MARKERS.test(appSrc.slice(ttsSectionStart, ttsSectionEnd)),
        false,
        "TTS code in app.js must have zero Chinese"
      );
    });
  });
});
