import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { t, setLanguage, getLanguage } from "../src/newtab/i18n.js";
import {
  _resetMemoryTodoStore,
  loadTodoSettings,
  saveTodoSettings,
  loadTodoTimer,
  saveTodoTimer
} from "../src/todo/todo-store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

describe("Unified Settings Center", () => {
  const htmlPath = path.join(appDir, "src/newtab/index.html");
  const appJsPath = path.join(appDir, "src/newtab/app.js");
  const i18nPath = path.join(appDir, "src/newtab/i18n.js");
  const cssPath = path.join(appDir, "src/newtab/style.css");

  const html = fs.readFileSync(htmlPath, "utf-8");
  const appJs = fs.readFileSync(appJsPath, "utf-8");
  const i18nJs = fs.readFileSync(i18nPath, "utf-8");
  const css = fs.readFileSync(cssPath, "utf-8");

  it("places a single #openSettingsBtn in header while preserving #openSearchBtn, #moreMenuBtn, and #bgDock", () => {
    const headerStart = html.indexOf('<div class="header-actions">');
    const headerEnd = html.indexOf("</header>");
    assert.ok(headerStart !== -1 && headerEnd > headerStart);
    const headerHtml = html.slice(headerStart, headerEnd);

    const settingsBtnMatches = headerHtml.match(/id="openSettingsBtn"/g) || [];
    assert.equal(settingsBtnMatches.length, 1, "Header must contain exactly one #openSettingsBtn");
    assert.match(headerHtml, /id="openSearchBtn"/);
    assert.match(headerHtml, /id="moreMenuBtn"/);
    assert.match(html, /id="bgDock"/);
    assert.match(html, /id="bgDockTrigger"/);
  });

  it("slims down #moreMenuDropdown to quick operational actions and removes scattered preference items", () => {
    const menuStart = html.indexOf('id="moreMenuDropdown"');
    const menuEnd = html.indexOf('<input type="file"', menuStart);
    assert.ok(menuStart !== -1 && menuEnd > menuStart);
    const menuHtml = html.slice(menuStart, menuEnd);

    assert.match(menuHtml, /id="toggleManageBtn"/);
    assert.match(menuHtml, /id="todoDrawerBtn"/);
    assert.match(menuHtml, /id="importJsonBtn"/);
    assert.match(menuHtml, /id="exportBackupBtn"/);

    assert.doesNotMatch(menuHtml, /id="dictSettingsBtn"/);
    assert.doesNotMatch(menuHtml, /id="langToggleBtn"/);
    assert.doesNotMatch(menuHtml, /id="shortcutsBtn"/);
  });

  it("defines Unified Settings overlay with all 5 sidebar tabs and matching tabpanels", () => {
    assert.match(html, /id="unifiedSettingsBackdrop"/);
    assert.match(html, /id="unifiedSettingsTabs"[^>]*role="tablist"/);

    for (const tabId of ["general", "dictionary", "voice", "todo", "system"]) {
      assert.match(
        html,
        new RegExp(`id="settingsTab-${tabId}"[^>]*role="tab"[^>]*data-settings-tab="${tabId}"`),
        `Missing sidebar tab for ${tabId}`
      );
      assert.match(
        html,
        new RegExp(`id="settingsPanel-${tabId}"[^>]*role="tabpanel"[^>]*data-settings-panel="${tabId}"`),
        `Missing tabpanel for ${tabId}`
      );
    }
  });

  it("preserves all existing Dictionary, AI, and TTS element IDs inside dictionary and voice tabs", () => {
    const dictStart = html.indexOf('id="settingsPanel-dictionary"');
    const voiceStart = html.indexOf('id="settingsPanel-voice"');
    const todoStart = html.indexOf('id="settingsPanel-todo"');
    assert.ok(dictStart > 0 && voiceStart > dictStart && todoStart > voiceStart);

    const dictPanelHtml = html.slice(dictStart, voiceStart);
    const voicePanelHtml = html.slice(voiceStart, todoStart);

    const expectedDictIds = [
      "dictMasterToggle",
      "dictInstallJaBtn",
      "dictUninstallJaBtn",
      "dictInstallEnBtn",
      "dictUninstallEnBtn",
      "dictDefaultLangSelect",
      "dictContextMenuToggle",
      "dictTooltipToggle",
      "dictSelectionShortcutToggle",
      "dictAiToggle",
      "dictTranslateToggle",
      "dictTranslateTargetSelect",
      "dictAiProviderSelect",
      "dictAiApiKeyInput",
      "dictAiSaveKeyBtn",
      "dictAiFetchModelsBtn",
      "dictModelTierFilterGroup",
      "dictAiModelInput",
      "dictAiModelSelect",
      "dictTranslateModelInput",
      "dictTranslateModelSelect",
      "dictClearAiCacheBtn",
      "dictClearHistoryBtn"
    ];
    for (const id of expectedDictIds) {
      assert.ok(dictPanelHtml.includes(`id="${id}"`), `Missing #${id} in dictionary panel`);
    }

    const expectedVoiceIds = [
      "dictTtsSection",
      "dictTtsEngineSelect",
      "dictTtsBrowserFields",
      "dictTtsBrowserVoiceEnSelect",
      "dictTtsBrowserVoiceJaSelect",
      "dictTtsTestBrowserEnBtn",
      "dictTtsTestBrowserJaBtn",
      "dictTtsServerFields",
      "dictTtsServerUrlInput",
      "dictTtsConnectBtn",
      "dictTtsServerModelInput",
      "dictTtsServerVoiceEnSelect",
      "dictTtsServerVoiceJaSelect",
      "dictTtsTestServerEnBtn",
      "dictTtsTestServerJaBtn",
      "dictTtsSpeedSelect"
    ];
    for (const id of expectedVoiceIds) {
      assert.ok(voicePanelHtml.includes(`id="${id}"`), `Missing #${id} in voice panel`);
    }
  });

  it("uses ZERO innerHTML in new Unified Settings code and keeps ZERO Chinese characters in UI", () => {
    const startIdx = appJs.indexOf("const UNIFIED_SETTINGS_TABS");
    const endIdx = appJs.indexOf("async function handleInstallPack");
    assert.ok(startIdx > 0 && endIdx > startIdx);
    const unifiedSection = appJs.slice(startIdx, endIdx);

    assert.equal(unifiedSection.includes("innerHTML"), false, "Unified Settings code must never use innerHTML");
    assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(unifiedSection), false, "Unified Settings code must have zero Chinese");
    assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(html), false, "index.html must have zero Chinese");
    assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(i18nJs), false, "i18n.js must have zero Chinese");
  });

  it("provides complete EN and JA translations for all new Unified Settings i18n keys", () => {
    const keys = [
      "settingsBtnTitle",
      "unifiedSettingsTitle",
      "settingsCloseAria",
      "settingsDoneBtn",
      "settingsTabGeneral",
      "settingsTabDictionary",
      "settingsTabVoice",
      "settingsTabTodo",
      "settingsTabSystem",
      "settingsSectionLanguage",
      "settingsLanguageLabel",
      "settingsLanguageDesc",
      "settingsSectionAppearance",
      "settingsThemeModeLabel",
      "settingsGroupLayoutLabel",
      "settingsSectionBackground",
      "settingsBgEnableLabel",
      "settingsBgPickerBtn",
      "settingsTodoBehaviorHeader",
      "settingsTodoHoverOpenLabel",
      "settingsTodoEdgeLabel",
      "settingsTodoPinnedLabel",
      "settingsTodoFocusHeader",
      "settingsTodoSoundLabel",
      "settingsTodoDurationLabel",
      "settingsTodoHiddenSitesHeader",
      "settingsTodoNoHiddenSites",
      "settingsTodoOpenDrawerBtn",
      "settingsSystemDataHeader",
      "settingsSystemShortcutsHeader",
      "settingsConfigureShortcutsBtn",
      "settingsFirefoxShortcutHint",
      "settingsSystemAboutHeader"
    ];

    const prev = getLanguage();
    try {
      for (const key of keys) {
        setLanguage("en");
        const en = t(key);
        assert.ok(typeof en === "string" && en.trim().length > 0, `Missing EN string for ${key}`);
        assert.notEqual(en, key, `Untranslated EN key: ${key}`);
        assert.equal(/[\u3040-\u30ff\u4e00-\u9faf]/u.test(en), false, `EN key ${key} must not contain CJK: ${en}`);

        setLanguage("ja");
        const ja = t(key);
        assert.ok(typeof ja === "string" && ja.trim().length > 0, `Missing JA string for ${key}`);
        assert.notEqual(ja, key, `Untranslated JA key: ${key}`);
        assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(ja), false, `JA key ${key} has Chinese marker: ${ja}`);
      }
    } finally {
      setLanguage(prev);
    }
  });

  it("uses existing theme CSS custom properties for cohesive styling across all light/dark themes", () => {
    assert.match(css, /\.unified-settings-dialog[\s\S]*var\(--bg-surface\)/);
    assert.match(css, /\.unified-settings-sidebar[\s\S]*var\(--bg-subtle\)/);
    assert.match(css, /\.unified-settings-tab\.is-active[\s\S]*var\(--primary\)/);
    assert.match(css, /\.settings-seg-btn\.is-active[\s\S]*var\(--bg-segmented-active\)/);
  });

  it("persists To-Do & Focus settings cleanly via todo-store helpers", async () => {
    _resetMemoryTodoStore();
    const initial = await loadTodoSettings();
    assert.equal(initial.edge, "right");
    assert.equal(initial.hoverOpen, true);
    assert.equal(initial.pinned, false);

    const updated = await saveTodoSettings({
      edge: "left",
      hoverOpen: false,
      pinned: true,
      disabledHosts: ["example.com", "docs.test"]
    });
    assert.equal(updated.edge, "left");
    assert.equal(updated.hoverOpen, false);
    assert.equal(updated.pinned, true);
    assert.deepEqual(updated.disabledHosts, ["example.com", "docs.test"]);

    const timer = await loadTodoTimer();
    assert.equal(timer.durationMin, 25);
    assert.equal(timer.soundEnabled, true);

    const nextTimer = await saveTodoTimer({ soundEnabled: false, durationMin: 45 });
    assert.equal(nextTimer.soundEnabled, false);
    assert.equal(nextTimer.durationMin, 45);
  });

  it("switches tabs, updates aria-selected, and closes on Escape in DOM", async () => {
    const byId = new Map();
    const makeEl = (tag, id = "") => {
      const attrs = new Map();
      const classes = new Set();
      const children = [];
      const el = {
        tagName: tag.toUpperCase(),
        id,
        style: {},
        dataset: {},
        children,
        options: [],
        focused: false,
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
          toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) ?? null,
        appendChild: (c) => { children.push(c); return c; },
        replaceChildren: (...nodes) => { children.length = 0; children.push(...nodes); },
        querySelectorAll: () => [],
        querySelector: () => null,
        addEventListener: () => {},
        focus: () => { el.focused = true; },
        blur: () => { el.focused = false; }
      };
      if (id) byId.set(id, el);
      return el;
    };

    const prevDocument = globalThis.document;
    globalThis.document = {
      activeElement: null,
      getElementById: (id) => byId.get(id) || null,
      createElement: (tag) => makeEl(tag),
      createElementNS: (_ns, tag) => makeEl(tag),
      addEventListener: () => {}
    };

    try {
      const backdrop = makeEl("div", "unifiedSettingsBackdrop");
      backdrop.style.display = "none";
      const openBtn = makeEl("button", "openSettingsBtn");
      makeEl("div", "unifiedSettingsContent");
      makeEl("div", "settingsLightThemeGrid");
      makeEl("div", "settingsTodoDisabledHostsList");

      for (const tabId of ["general", "dictionary", "voice", "todo", "system"]) {
        makeEl("button", `settingsTab-${tabId}`);
        makeEl("section", `settingsPanel-${tabId}`);
      }

      const appMod = await import("../src/newtab/app.js");
      await appMod.openUnifiedSettingsModal("general", openBtn);

      assert.equal(appMod.state.isUnifiedSettingsOpen, true);
      assert.equal(backdrop.style.display, "flex");
      assert.equal(openBtn.getAttribute("aria-expanded"), "true");
      assert.equal(byId.get("settingsTab-general").getAttribute("aria-selected"), "true");
      assert.equal(byId.get("settingsPanel-general").style.display, "flex");
      assert.equal(byId.get("settingsPanel-todo").style.display, "none");

      appMod.switchUnifiedSettingsTab("todo", { focusPanel: true });
      assert.equal(appMod.state.activeSettingsTab, "todo");
      assert.equal(byId.get("settingsTab-general").getAttribute("aria-selected"), "false");
      assert.equal(byId.get("settingsTab-todo").getAttribute("aria-selected"), "true");
      assert.equal(byId.get("settingsPanel-todo").style.display, "flex");
      assert.equal(byId.get("settingsPanel-general").style.display, "none");
      assert.equal(byId.get("settingsPanel-todo").focused, true);

      let prevented = false;
      appMod.handleGlobalSearchKeydown({
        key: "Escape",
        preventDefault: () => { prevented = true; },
        stopPropagation: () => {}
      });
      assert.equal(prevented, true);
      assert.equal(appMod.state.isUnifiedSettingsOpen, false);
      assert.equal(backdrop.style.display, "none");
      assert.equal(openBtn.getAttribute("aria-expanded"), "false");
      assert.equal(openBtn.focused, true);
    } finally {
      globalThis.document = prevDocument;
    }
  });
});
