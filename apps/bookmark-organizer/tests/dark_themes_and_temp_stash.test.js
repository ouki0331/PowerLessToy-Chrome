import "fake-indexeddb/auto";
import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  initTheme,
  setThemeMode,
  getThemeMode,
  getResolvedTheme,
  getDarkTheme,
  applyDarkTheme,
  setDarkTheme,
  getStoredDarkTheme,
  clearTransitionTimer,
  DARK_THEME_STORAGE_KEY,
  DEFAULT_DARK_THEME,
  DARK_THEME_PRESETS
} from "../src/newtab/theme.js";
import {
  loadWorkbenchData,
  addGroup,
  addLink,
  moveLink,
  moveLinkToGroup,
  ensureTempStashCategoryAndGroup,
  isLinkExpired,
  getLinkRemainingDays,
  cleanExpiredTempLinks,
  TEMP_STASH_CATEGORY_ID,
  TEMP_STASH_GROUP_ID,
  DEFAULT_TEMP_TTL_DAYS,
  _resetMemoryStore
} from "../src/newtab/storage.js";
import { DB_NAME } from "../src/newtab/db.js";
import { exportBackup } from "../src/newtab/import-export.js";
import { t, getLanguage, setLanguage } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

function deleteDatabase() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

describe("Batch 2: 5 Dark Theme Presets & Temporary Bookmark Stash", () => {
  let mockChromeStorage;
  let mockLocalStorage;
  let mockAttributes;
  let currentSystemDark;

  beforeEach(async () => {
    clearTransitionTimer();
    mockChromeStorage = {};
    mockLocalStorage = {};
    mockAttributes = {};
    currentSystemDark = false;

    global.document = {
      documentElement: {
        setAttribute: (k, v) => {
          mockAttributes[k] = String(v);
        },
        getAttribute: (k) => mockAttributes[k] || null,
        removeAttribute: (k) => {
          delete mockAttributes[k];
        },
        style: {}
      },
      body: {
        appendChild: (el) => el
      },
      createElement: (tag) => ({
        tagName: tag,
        type: "text",
        value: "",
        style: {}
      }),
      addEventListener: () => {}
    };

    global.window = {
      matchMedia: () => ({
        get matches() {
          return currentSystemDark;
        },
        addEventListener: () => {},
        addListener: () => {}
      })
    };

    global.localStorage = {
      getItem: (k) => mockLocalStorage[k] || null,
      setItem: (k, v) => {
        mockLocalStorage[k] = String(v);
      },
      removeItem: (k) => {
        delete mockLocalStorage[k];
      }
    };

    global.chrome = {
      runtime: {
        lastError: null,
        getURL: (p) => `chrome-extension://mock-id/${p}`
      },
      storage: {
        local: {
          get: (keys, cb) => {
            let res = {};
            if (!keys) {
              res = { ...mockChromeStorage };
            } else {
              const keyList = Array.isArray(keys) ? keys : [keys];
              for (const k of keyList) {
                if (mockChromeStorage[k] !== undefined) res[k] = mockChromeStorage[k];
              }
            }
            if (typeof cb === "function") {
              cb(res);
              return;
            }
            return Promise.resolve(res);
          },
          set: (obj, cb) => {
            Object.assign(mockChromeStorage, obj);
            if (typeof cb === "function") {
              cb();
              return;
            }
            return Promise.resolve();
          }
        }
      }
    };

    _resetMemoryStore();
    await deleteDatabase();
  });

  describe("Part A: Dark Theme Presets", () => {
    it("exports DARK_THEME_STORAGE_KEY and all 6 dark theme presets", () => {
      assert.equal(DARK_THEME_STORAGE_KEY, "powerless_toy_dark_theme");
      assert.equal(DEFAULT_DARK_THEME, "default");
      assert.deepEqual(DARK_THEME_PRESETS, [
        "default",
        "midnight-slate",
        "tokyo-night",
        "nord-frost",
        "everforest-dark",
        "warm-espresso"
      ]);
    });

    it("persists all 6 dark theme presets in chrome.storage, localStorage, and initTheme reloads", async () => {
      await initTheme();
      await setThemeMode("dark");

      for (const preset of DARK_THEME_PRESETS) {
        const res = await setDarkTheme(preset);
        assert.equal(res.darkTheme, preset);
        assert.equal(getDarkTheme(), preset);
        assert.equal(mockAttributes["data-dark-theme"], preset);
        assert.equal(mockChromeStorage[DARK_THEME_STORAGE_KEY], preset);
        assert.equal(mockLocalStorage[DARK_THEME_STORAGE_KEY], preset);

        applyDarkTheme("default");
        const reloaded = await initTheme();
        assert.equal(reloaded.darkTheme, preset);
        assert.equal(getDarkTheme(), preset);
        assert.equal(mockAttributes["data-dark-theme"], preset);
      }
    });

    it("falls back safely to 'default' for invalid dark theme presets", async () => {
      await initTheme();

      const applied = applyDarkTheme("non-existent-dark");
      assert.equal(applied, "default");
      assert.equal(getDarkTheme(), "default");
      assert.equal(mockAttributes["data-dark-theme"], "default");

      const setRes = await setDarkTheme("bogus-dark-theme");
      assert.equal(setRes.darkTheme, "default");
      assert.equal(mockChromeStorage[DARK_THEME_STORAGE_KEY], "default");
      assert.equal(mockLocalStorage[DARK_THEME_STORAGE_KEY], "default");

      mockChromeStorage[DARK_THEME_STORAGE_KEY] = "invalid-stored-dark";
      mockLocalStorage[DARK_THEME_STORAGE_KEY] = "invalid-stored-dark";
      assert.equal(await getStoredDarkTheme(), "default");

      const reloaded = await initTheme();
      assert.equal(reloaded.darkTheme, "default");
      assert.equal(mockAttributes["data-dark-theme"], "default");
    });

    it("switches light mode to dark mode when selecting a dark preset while preserving system/auto/dark", async () => {
      await initTheme();

      // From light -> switches to dark
      await setThemeMode("light");
      assert.equal(getThemeMode(), "light");
      const fromLight = await setDarkTheme("tokyo-night");
      assert.equal(fromLight.mode, "dark");
      assert.equal(fromLight.resolved, "dark");
      assert.equal(fromLight.darkTheme, "tokyo-night");
      assert.equal(getThemeMode(), "dark");
      assert.equal(mockAttributes["data-resolved-theme"], "dark");
      assert.equal(mockAttributes["data-dark-theme"], "tokyo-night");

      // Preserves system mode
      currentSystemDark = true;
      await setThemeMode("system");
      const fromSystem = await setDarkTheme("nord-frost");
      assert.equal(fromSystem.mode, "system");
      assert.equal(fromSystem.resolved, "dark");
      assert.equal(fromSystem.darkTheme, "nord-frost");
      assert.equal(mockAttributes["data-theme"], "system");

      // Preserves auto mode
      await setThemeMode("auto");
      const fromAuto = await setDarkTheme("everforest-dark");
      assert.equal(fromAuto.mode, "auto");
      assert.equal(fromAuto.darkTheme, "everforest-dark");
      assert.equal(mockAttributes["data-theme"], "auto");

      // Preserves dark mode
      await setThemeMode("dark");
      const fromDark = await setDarkTheme("warm-espresso");
      assert.equal(fromDark.mode, "dark");
      assert.equal(fromDark.darkTheme, "warm-espresso");
    });

    it("applies data-dark-theme synchronously in theme-init.js without FOUC and falls back on invalid values", () => {
      const themeInitSrc = fs.readFileSync(path.join(appDir, "src/newtab/theme-init.js"), "utf8");
      const attrs = {};
      const store = {
        powerless_toy_theme_mode: "dark",
        powerless_toy_dark_theme: "midnight-slate"
      };
      vm.runInNewContext(themeInitSrc, {
        document: {
          documentElement: {
            setAttribute: (k, v) => { attrs[k] = String(v); },
            style: {}
          }
        },
        localStorage: {
          getItem: (k) => store[k] || null
        },
        window: { matchMedia: () => ({ matches: false }) }
      });
      assert.equal(attrs["data-dark-theme"], "midnight-slate");

      const attrsInvalid = {};
      vm.runInNewContext(themeInitSrc, {
        document: {
          documentElement: {
            setAttribute: (k, v) => { attrsInvalid[k] = String(v); },
            style: {}
          }
        },
        localStorage: {
          getItem: (k) => (k === "powerless_toy_dark_theme" ? "invalid-preset" : null)
        },
        window: { matchMedia: () => ({ matches: false }) }
      });
      assert.equal(attrsInvalid["data-dark-theme"], "default");
    });

    it("never includes dark theme preferences in bookmark JSON backup export", async () => {
      await loadWorkbenchData();
      await initTheme();
      await setDarkTheme("tokyo-night");

      const backup = await exportBackup();
      assert.equal(backup.darkTheme, undefined);
      assert.equal(backup[DARK_THEME_STORAGE_KEY], undefined);

      const jsonStr = JSON.stringify(backup);
      assert.ok(!jsonStr.includes("tokyo-night"), "Backup JSON must not leak dark theme preset");
      assert.ok(!jsonStr.includes(DARK_THEME_STORAGE_KEY), "Backup JSON must not leak dark theme key");
    });

    it("defines CSS palettes in style.css for all 5 dark theme presets and settings grid in index.html", () => {
      const css = fs.readFileSync(path.join(appDir, "src/newtab/style.css"), "utf8");
      const html = fs.readFileSync(path.join(appDir, "src/newtab/index.html"), "utf8");

      for (const preset of ["midnight-slate", "tokyo-night", "nord-frost", "everforest-dark", "warm-espresso"]) {
        assert.ok(css.includes(`[data-dark-theme="${preset}"]`), `Missing CSS palette for ${preset}`);
      }
      assert.ok(html.includes('id="settingsDarkThemeGrid"'), "Missing #settingsDarkThemeGrid in index.html");
    });
  });

  describe("Part B: Temporary Bookmark Stash", () => {
    it("exports Temp Stash constants and creates category + Inbox group idempotently", async () => {
      assert.equal(TEMP_STASH_CATEGORY_ID, "cat_temp_stash");
      assert.equal(TEMP_STASH_GROUP_ID, "grp_temp_stash_inbox");
      assert.equal(DEFAULT_TEMP_TTL_DAYS, 30);

      const data = await loadWorkbenchData();
      const first = await ensureTempStashCategoryAndGroup(data);
      assert.equal(first.category.id, TEMP_STASH_CATEGORY_ID);
      assert.equal(first.category.name, "Temp Stash");
      assert.equal(first.category.isTempStash, true);
      assert.equal(first.group.id, TEMP_STASH_GROUP_ID);
      assert.equal(first.group.categoryId, TEMP_STASH_CATEGORY_ID);
      assert.equal(first.group.name, "Inbox");

      // Idempotent second call
      const second = await ensureTempStashCategoryAndGroup(data);
      assert.equal(second.createdCategory, null);
      assert.equal(second.createdGroup, null);

      const reloaded = await loadWorkbenchData();
      assert.equal(reloaded.categories.filter((c) => c.id === TEMP_STASH_CATEGORY_ID).length, 1);
      assert.equal(reloaded.groups.filter((g) => g.id === TEMP_STASH_GROUP_ID).length, 1);
    });

    it("computes expiry status, remaining days, and cleans expired temp links safely", async () => {
      const now = 1_700_000_000_000;
      const dayMs = 86400000;

      assert.equal(isLinkExpired({ isTemp: false, expiresAt: now - 1000 }, now), false);
      assert.equal(isLinkExpired({ isTemp: true, expiresAt: null }, now), false);
      assert.equal(isLinkExpired({ isTemp: true, expiresAt: now - 1 }, now), true);
      assert.equal(isLinkExpired({ isTemp: true, expiresAt: now }, now), true);
      assert.equal(isLinkExpired({ isTemp: true, expiresAt: now + 5000 }, now), false);

      assert.equal(getLinkRemainingDays({ isTemp: false, expiresAt: now + dayMs }, now), null);
      assert.equal(getLinkRemainingDays({ isTemp: true, expiresAt: now - 100 }, now), 0);
      assert.equal(getLinkRemainingDays({ isTemp: true, expiresAt: now + 1000 }, now), 1);
      assert.equal(getLinkRemainingDays({ isTemp: true, expiresAt: now + 28 * dayMs }, now), 28);

      const data = await loadWorkbenchData();
      const permGroup = await addGroup(data, data.categories[0].id, "Permanent");
      await ensureTempStashCategoryAndGroup(data);

      const permLink = await addLink(data, permGroup.id, {
        name: "Permanent Docs",
        url: "https://docs.example.com"
      });
      const activeTemp = await addLink(data, TEMP_STASH_GROUP_ID, {
        name: "Active Temp",
        url: "https://active-temp.example.com",
        isTemp: true,
        expiresAt: now + 10 * dayMs
      });
      const expiredTemp1 = await addLink(data, TEMP_STASH_GROUP_ID, {
        name: "Expired Temp 1",
        url: "https://expired1.example.com",
        isTemp: true,
        expiresAt: now - dayMs
      });
      const expiredTemp2 = await addLink(data, TEMP_STASH_GROUP_ID, {
        name: "Expired Temp 2",
        url: "https://expired2.example.com",
        isTemp: true,
        expiresAt: now - 100
      });

      const res = await cleanExpiredTempLinks(data, now);
      assert.equal(res.removedCount, 2);
      assert.equal(data.links.some((l) => l.id === permLink.id), true);
      assert.equal(data.links.some((l) => l.id === activeTemp.id), true);
      assert.equal(data.links.some((l) => l.id === expiredTemp1.id), false);
      assert.equal(data.links.some((l) => l.id === expiredTemp2.id), false);

      const reloaded = await loadWorkbenchData();
      assert.equal(reloaded.links.length, 2);
      assert.ok(reloaded.links.some((l) => l.id === activeTemp.id));
    });

    it("automatically promotes temp link to permanent when moved out of Temp Stash", async () => {
      const data = await loadWorkbenchData();
      const permCatId = data.categories[0].id;
      const permGroup = await addGroup(data, permCatId, "Core Tools");
      await ensureTempStashCategoryAndGroup(data);
      const secondaryStashGroup = await addGroup(data, TEMP_STASH_CATEGORY_ID, "Reading List");

      const futureExpiry = Date.now() + 30 * 86400000;
      const tempLink = await addLink(data, TEMP_STASH_GROUP_ID, {
        name: "Temp Link",
        url: "https://temp.example.com",
        isTemp: true,
        expiresAt: futureExpiry
      });
      assert.equal(tempLink.isTemp, true);
      assert.equal(tempLink.expiresAt, futureExpiry);

      // Moving within Temp Stash keeps isTemp & expiresAt
      const movedWithinStash = await moveLink(data, tempLink.id, secondaryStashGroup.id, tempLink.revision);
      assert.equal(movedWithinStash.isTemp, true);
      assert.equal(movedWithinStash.expiresAt, futureExpiry);

      // Moving to a permanent category promotes it and clears isTemp + expiresAt
      const promoted = await moveLinkToGroup(data, tempLink.id, permGroup.id, movedWithinStash.revision);
      assert.equal(promoted.groupId, permGroup.id);
      assert.equal(promoted.isTemp, false);
      assert.equal(promoted.expiresAt, null);

      const reloaded = await loadWorkbenchData();
      const persisted = reloaded.links.find((l) => l.id === tempLink.id);
      assert.equal(persisted.isTemp, false);
      assert.equal(persisted.expiresAt, null);
    });

    it("handles SAVE_CAPTURED_LINK with isTemp: true and ttlDays: 60 in background/index.js", async () => {
      await loadWorkbenchData();

      const listeners = [];
      globalThis.chrome = {
        runtime: {
          getURL: (p) => `chrome-extension://mock-id/${p}`,
          onMessage: { addListener: (fn) => listeners.push(fn) },
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} }
        }
      };

      await import(`../src/background/index.js?tempstash=${Date.now()}`);
      const onMessage = listeners[0];

      const before = Date.now();
      const resp = await new Promise((resolve) => {
        onMessage(
          {
            type: "SAVE_CAPTURED_LINK",
            name: "60d Temp Article",
            url: "https://article.example.com/post",
            badge: "DEV",
            isTemp: true,
            ttlDays: 60
          },
          {},
          resolve
        );
      });
      const after = Date.now();

      assert.equal(resp.success, true);
      assert.equal(resp.groupId, TEMP_STASH_GROUP_ID);
      assert.equal(resp.link.groupId, TEMP_STASH_GROUP_ID);
      assert.equal(resp.link.isTemp, true);
      assert.ok(resp.createdCategory);
      assert.equal(resp.createdCategory.id, TEMP_STASH_CATEGORY_ID);
      assert.ok(resp.createdGroup);
      assert.equal(resp.createdGroup.id, TEMP_STASH_GROUP_ID);

      const expectedMin = before + 60 * 86400000;
      const expectedMax = after + 60 * 86400000;
      assert.ok(resp.link.expiresAt >= expectedMin && resp.link.expiresAt <= expectedMax);

      const reloaded = await loadWorkbenchData();
      assert.ok(reloaded.categories.some((c) => c.id === TEMP_STASH_CATEGORY_ID && c.isTempStash === true));
      assert.ok(reloaded.groups.some((g) => g.id === TEMP_STASH_GROUP_ID));
      assert.ok(reloaded.links.some((l) => l.id === resp.link.id && l.isTemp === true));
    });

    it("overlay Quick Capture Temp Stash checkbox disables tab/group inputs and submits isTemp & ttlDays, and Spotlight shows TEMP/Expired badges", async () => {
      const overlaySource = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");

      // Create minimal mock DOM environment for overlay.js
      const elements = new Map();
      let nextId = 1;
      function createEl(tagName) {
        const id = `el_${nextId++}`;
        const classes = new Set();
        const listeners = {};
        const styles = {};
        const children = [];
        const el = {
          id,
          tagName: tagName.toUpperCase(),
          style: new Proxy(styles, {
            set(t, p, v) { t[p] = v; return true; },
            get(t, p) { return t[p] || ""; }
          }),
          classList: {
            add: (...cls) => cls.forEach((c) => classes.add(c)),
            remove: (...cls) => cls.forEach((c) => classes.delete(c)),
            toggle: (c, f) => (f ? classes.add(c) : classes.delete(c)),
            contains: (c) => classes.has(c)
          },
          attributes: {},
          setAttribute(k, v) { this.attributes[k] = String(v); },
          getAttribute(k) { return this.attributes[k] || null; },
          removeAttribute(k) { delete this.attributes[k]; },
          addEventListener(evt, fn) {
            listeners[evt] = listeners[evt] || [];
            listeners[evt].push(fn);
          },
          dispatchEvent(evt) {
            (listeners[evt.type] || []).forEach((fn) => fn(evt));
          },
          appendChild(child) { children.push(child); return child; },
          replaceChildren(...newChildren) { children.length = 0; children.push(...newChildren); },
          children,
          querySelector(selector) {
            if (selector.startsWith("#")) {
              const targetId = selector.slice(1);
              for (const item of elements.values()) {
                if (item.attributes?.id === targetId || item.id === targetId) return item;
              }
            }
            return null;
          },
          querySelectorAll(selector) {
            if (selector.startsWith(".")) {
              const cls = selector.slice(1);
              return Array.from(elements.values()).filter((item) => item.classList?.contains(cls));
            }
            return [];
          },
          focus() {},
          scrollIntoView() {},
          value: "",
          textContent: "",
          checked: false,
          disabled: false
        };
        Object.defineProperty(el, "innerHTML", {
          set(html) {
            this._html = html;
            if (typeof html === "string") {
              for (const m of html.matchAll(/id="([^"]+)"/g)) {
                const matchedId = m[1];
                if (!elements.has(matchedId)) {
                  const childEl = createEl("div");
                  childEl.id = matchedId;
                  childEl.attributes.id = matchedId;
                  elements.set(matchedId, childEl);
                }
              }
            }
          },
          get() { return this._html || ""; }
        });
        elements.set(id, el);
        return el;
      }

      const shadowRoot = createEl("div");
      shadowRoot.host = null;
      const host = createEl("div");
      host.attachShadow = () => { shadowRoot.host = host; return shadowRoot; };
      const htmlEl = createEl("html");
      const bodyEl = createEl("body");
      htmlEl.appendChild(bodyEl);

      const sentMessages = [];
      let messageListener = null;

      const context = {
        window: {
          location: { href: "https://example.org/docs" },
          addEventListener: () => {},
          removeEventListener: () => {},
          getSelection: () => null,
          matchMedia: () => ({ matches: false })
        },
        document: {
          title: "Example Docs",
          activeElement: createEl("button"),
          documentElement: htmlEl,
          body: bodyEl,
          createElement: (tag) => {
            if (tag === "div" && !host.created) {
              host.created = true;
              return host;
            }
            return createEl(tag);
          },
          createElementNS: (_ns, tag) => createEl(tag),
          getElementById: (id) => shadowRoot.querySelector(`#${id}`),
          addEventListener: () => {}
        },
        navigator: { platform: "Win32" },
        chrome: {
          runtime: {
            onMessage: { addListener: (fn) => { messageListener = fn; } },
            sendMessage: (msg, cb) => {
              sentMessages.push(msg);
              if (msg.type === "GET_OVERLAY_DATA") {
                const payload = {
                  success: true,
                  lang: "en",
                  shortcutStatus: { isBound: true, shortcut: "Ctrl+Shift+K" },
                  data: {
                    categories: [{ id: "cat_1", name: "Work" }],
                    groups: [{ id: "grp_1", categoryId: "cat_1", name: "General" }],
                    links: [
                      {
                        id: "lnk_temp_active",
                        groupId: "grp_1",
                        name: "Active Temp Item",
                        url: "https://temp-active.example.com",
                        isTemp: true,
                        expiresAt: Date.now() + 15 * 86400000
                      },
                      {
                        id: "lnk_temp_expired",
                        groupId: "grp_1",
                        name: "Expired Temp Item",
                        url: "https://temp-expired.example.com",
                        isTemp: true,
                        expiresAt: Date.now() - 86400000
                      }
                    ],
                    activeCategoryId: "cat_1"
                  },
                  linkMetrics: [],
                  groupMetrics: []
                };
                if (cb) cb(payload);
                return Promise.resolve(payload);
              }
              if (msg.type === "SAVE_CAPTURED_LINK") {
                const payload = { success: true, link: { id: "lnk_new", ...msg } };
                if (cb) cb(payload);
                return Promise.resolve(payload);
              }
              return Promise.resolve({ success: true });
            }
          }
        },
        setTimeout,
        clearTimeout,
        URL,
        Map,
        Set,
        console
      };
      context.globalThis = context;
      vm.runInNewContext(overlaySource, context);

      // Open overlay
      await new Promise((resolve) => {
        messageListener({ type: "OPEN_BOOKMARK_ORGANIZER_OVERLAY", initialQuery: "Temp Item" }, {}, resolve);
      });

      // Verify TEMP and Expired badges appear in Spotlight results
      const resultsBody = shadowRoot.querySelector("#resultsBody");
      const renderedText = JSON.stringify(resultsBody.children);
      assert.ok(renderedText.includes('"TEMP"'), "Spotlight results must show TEMP badge");
      assert.ok(renderedText.includes('"Expired"'), "Spotlight results must show Expired badge");

      // Switch to Quick Capture and toggle Save to Temp Stash
      const toggle = shadowRoot.querySelector("#captureTempStashToggle");
      const ttlSelect = shadowRoot.querySelector("#captureTempTtlSelect");
      const catSelect = shadowRoot.querySelector("#captureCategorySelect");
      const grpInput = shadowRoot.querySelector("#captureGroupInput");
      const saveBtn = shadowRoot.querySelector("#saveCaptureBtn");

      assert.ok(toggle, "Quick Capture must include #captureTempStashToggle");
      assert.ok(ttlSelect, "Quick Capture must include #captureTempTtlSelect");

      // Trigger cmdCapture click
      const items = shadowRoot.querySelectorAll(".pt-item");
      assert.ok(items.length >= 0);

      // Toggle temp stash on and select 60d
      toggle.checked = true;
      toggle.dispatchEvent({ type: "change" });
      assert.equal(catSelect.disabled, true, "Workspace Tab select must be disabled when Temp Stash is checked");
      assert.equal(grpInput.disabled, true, "Group input must be disabled when Temp Stash is checked");
      assert.equal(ttlSelect.disabled, false, "TTL select must be enabled when Temp Stash is checked");

      ttlSelect.value = "60";
      ttlSelect.dispatchEvent({ type: "change" });

      // Ensure title & url are set and click Save
      shadowRoot.querySelector("#captureTitleInput").value = "Captured Temp Page";
      shadowRoot.querySelector("#captureUrlInput").value = "https://example.org/docs";
      saveBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 20));

      const saveMsg = sentMessages.find((m) => m.type === "SAVE_CAPTURED_LINK");
      assert.ok(saveMsg, "Must send SAVE_CAPTURED_LINK message");
      assert.equal(saveMsg.isTemp, true);
      assert.equal(saveMsg.ttlDays, 60);
    });
  });

  describe("Compliance: Zero Chinese Characters & Zero innerHTML in New/Modified Code", () => {
    it("provides complete EN and JA translations for all Batch 2 i18n keys with zero Chinese characters", () => {
      const stringKeys = [
        "darkThemeSectionTitle",
        "darkThemeSectionHint",
        "darkThemeDefault",
        "darkThemeDefaultDesc",
        "darkThemeMidnightSlate",
        "darkThemeMidnightSlateDesc",
        "darkThemeTokyoNight",
        "darkThemeTokyoNightDesc",
        "darkThemeNordFrost",
        "darkThemeNordFrostDesc",
        "darkThemeEverforestDark",
        "darkThemeEverforestDarkDesc",
        "darkThemeWarmEspresso",
        "darkThemeWarmEspressoDesc",
        "tempStashBadge",
        "tempStashExpired",
        "cleanExpiredBtn",
        "cleanExpiredNoneToast"
      ];

      const prev = getLanguage();
      try {
        for (const key of stringKeys) {
          setLanguage("en");
          const en = t(key);
          assert.equal(typeof en, "string");
          assert.ok(en.trim().length > 0, `Missing EN text for ${key}`);
          assert.notEqual(en, key, `Untranslated EN key ${key}`);
          assert.equal(/[\u3040-\u30ff\u4e00-\u9faf]/u.test(en), false, `EN ${key} must not contain CJK: ${en}`);

          setLanguage("ja");
          const ja = t(key);
          assert.equal(typeof ja, "string");
          assert.ok(ja.trim().length > 0, `Missing JA text for ${key}`);
          assert.notEqual(ja, key, `Untranslated JA key ${key}`);
          assert.notEqual(ja, en, `JA ${key} fell back to EN`);
          assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(ja), false, `JA ${key} contains Chinese marker: ${ja}`);
        }

        setLanguage("en");
        assert.equal(t("tempStashDaysLeft", 28), "28d left");
        assert.match(t("cleanExpiredToast", 3), /3/);
        setLanguage("ja");
        assert.equal(t("tempStashDaysLeft", 28), "残り28日");
        assert.match(t("cleanExpiredToast", 3), /3/);
      } finally {
        setLanguage(prev);
      }
    });

    it("contains ZERO Chinese characters across all modified source files and ZERO innerHTML in Batch 2 sections", () => {
      const filesToCheck = [
        "src/newtab/constants.js",
        "src/newtab/theme.js",
        "src/newtab/theme-init.js",
        "src/newtab/storage.js",
        "src/newtab/i18n.js",
        "src/newtab/index.html",
        "src/newtab/style.css",
        "src/background/index.js"
      ];

      for (const relPath of filesToCheck) {
        const content = fs.readFileSync(path.join(appDir, relPath), "utf8");
        assert.equal(
          SIMPLIFIED_CHINESE_MARKERS.test(content),
          false,
          `${relPath} must contain zero Simplified Chinese characters`
        );
      }

      const appJs = fs.readFileSync(path.join(appDir, "src/newtab/app.js"), "utf8");
      const darkStart = appJs.indexOf("const DARK_THEME_PALETTE_OPTIONS");
      const darkEnd = appJs.indexOf("function updateThemeButtonUI");
      assert.ok(darkStart > 0 && darkEnd > darkStart);
      assert.equal(/\.innerHTML\b/.test(appJs.slice(darkStart, darkEnd)), false);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(appJs.slice(darkStart, darkEnd)), false);

      const tempStart = appJs.indexOf("function createTempExpiryBadge");
      const tempEnd = appJs.indexOf("function switchCategory");
      assert.ok(tempStart > 0 && tempEnd > tempStart);
      assert.equal(/\.innerHTML\b/.test(appJs.slice(tempStart, tempEnd)), false);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(appJs.slice(tempStart, tempEnd)), false);

      const darkGridStart = appJs.indexOf("function renderSettingsDarkThemeGrid");
      const darkGridEnd = appJs.indexOf("function syncSettingsAppearanceUI");
      assert.ok(darkGridStart > 0 && darkGridEnd > darkGridStart);
      assert.equal(/\.innerHTML\b/.test(appJs.slice(darkGridStart, darkGridEnd)), false);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(appJs.slice(darkGridStart, darkGridEnd)), false);

      const overlayJs = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");
      const overlayTempStart = overlayJs.indexOf("Build Save to Temp Stash row");
      const overlayTempEnd = overlayJs.indexOf("References inside shadow root");
      assert.ok(overlayTempStart > 0 && overlayTempEnd > overlayTempStart);
      assert.equal(/\.innerHTML\b/.test(overlayJs.slice(overlayTempStart, overlayTempEnd)), false);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(overlayJs.slice(overlayTempStart, overlayTempEnd)), false);

      const overlayStringsStart = overlayJs.indexOf("captureTempStashLabel:");
      const overlayStringsEnd = overlayJs.indexOf("const isMac =");
      assert.ok(overlayStringsStart > 0 && overlayStringsEnd > overlayStringsStart);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(overlayJs.slice(overlayStringsStart, overlayStringsEnd)), false);
    });
  });
});
