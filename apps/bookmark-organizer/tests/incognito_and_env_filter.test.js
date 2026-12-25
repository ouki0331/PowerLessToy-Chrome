import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  isRestrictedUrl,
  isBookmarkOrganizerUrl,
  handleTriggerOverlay,
  fallbackToNewtabSearch,
  findExistingWorkbenchTab
} from "../src/background/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");
const overlaySource = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");
const backgroundSource = fs.readFileSync(path.join(appDir, "src/background/index.js"), "utf8");

/**
 * Create a mock DOM environment to test overlay.js Environment Filter in node:vm
 */
function createMockOverlayEnv({ lang = "en", links = null } = {}) {
  const elements = new Map();
  let nextId = 1;
  let activeElement = null;

  const sampleLinks = links || [
    {
      id: "l1",
      groupId: "g1",
      name: "Localhost Auth",
      url: "http://localhost:3000/login",
      badge: "LOCAL",
      pinned: false,
      lastUsedAt: 100
    },
    {
      id: "l2",
      groupId: "g1",
      name: "Dev API Gateway",
      url: "https://dev.example.com/api",
      badge: "DEV",
      pinned: false,
      lastUsedAt: 200
    },
    {
      id: "l3",
      groupId: "g1",
      name: "Staging Test Runner",
      url: "https://test.example.com/runner",
      badge: "TEST",
      pinned: false,
      lastUsedAt: 300
    },
    {
      id: "l4",
      groupId: "g2",
      name: "Production Login",
      url: "https://prod.example.com/login",
      badge: "PROD",
      pinned: true,
      lastUsedAt: 400
    },
    {
      id: "l5",
      groupId: "g2",
      name: "Production Metrics",
      url: "https://metrics.example.com/dash",
      badge: "prod",
      pinned: false,
      lastUsedAt: 150
    }
  ];

  const sampleData = {
    categories: [
      { id: "c1", name: "Engineering" }
    ],
    groups: [
      { id: "g1", categoryId: "c1", name: "Services" },
      { id: "g2", categoryId: "c1", name: "Operations" }
    ],
    links: sampleLinks
  };

  function createEl(tagName) {
    const uid = `el_${nextId++}`;
    const classes = new Set();
    const listeners = {};
    const styles = {};
    const children = [];

    const el = {
      id: uid,
      tagName: tagName.toUpperCase(),
      children,
      style: new Proxy(styles, {
        set(target, prop, value) {
          target[prop] = value;
          return true;
        },
        get(target, prop) {
          return target[prop] || "";
        }
      }),
      classList: {
        add: (...cls) => cls.forEach((c) => classes.add(c)),
        remove: (...cls) => cls.forEach((c) => classes.delete(c)),
        toggle: (c, force) => {
          if (force === undefined) {
            if (classes.has(c)) classes.delete(c);
            else classes.add(c);
          } else if (force) classes.add(c);
          else classes.delete(c);
        },
        contains: (c) => classes.has(c)
      },
      attributes: {},
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === "id") this.id = String(v);
      },
      getAttribute(k) {
        return this.attributes[k] ?? null;
      },
      removeAttribute(k) {
        delete this.attributes[k];
      },
      addEventListener(evt, fn) {
        listeners[evt] = listeners[evt] || [];
        listeners[evt].push(fn);
      },
      dispatchEvent(evt) {
        if (!evt.preventDefault) evt.preventDefault = () => {};
        if (!evt.stopPropagation) evt.stopPropagation = () => {};
        if (!evt.target) evt.target = el;
        (listeners[evt.type] || []).forEach((fn) => fn(evt));
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      insertBefore(newNode, refNode) {
        const idx = children.indexOf(refNode);
        if (idx === -1) children.push(newNode);
        else children.splice(idx, 0, newNode);
        return newNode;
      },
      replaceChildren(...newChildren) {
        children.length = 0;
        children.push(...newChildren);
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) children.splice(idx, 1);
        return child;
      },
      contains(other) {
        if (other === el) return true;
        return children.some((c) => (typeof c.contains === "function" ? c.contains(other) : c === other));
      },
      scrollIntoView() {},
      querySelector(selector) {
        return findInTree(this, selector);
      },
      querySelectorAll(selector) {
        return findAllInTree(this, selector);
      },
      focus() {
        activeElement = el;
      },
      select() {},
      value: "",
      textContent: "",
      _className: ""
    };

    Object.defineProperty(el, "className", {
      get() {
        return Array.from(classes).join(" ");
      },
      set(val) {
        classes.clear();
        String(val || "")
          .split(/\s+/)
          .filter(Boolean)
          .forEach((c) => classes.add(c));
      }
    });

    Object.defineProperty(el, "innerHTML", {
      set(html) {
        this._html = html;
        if (typeof html === "string") {
          const idMatches = html.matchAll(/id="([^"]+)"/g);
          for (const m of idMatches) {
            const matchedId = m[1];
            if (!elements.has(matchedId)) {
              const childEl = createEl("div");
              childEl.id = matchedId;
              childEl.attributes.id = matchedId;
              elements.set(matchedId, childEl);
            }
          }
          const classMatches = html.matchAll(/class="([^"]+)"/g);
          for (const m of classMatches) {
            const classNames = m[1].split(/\s+/);
            for (const c of classNames) {
              if (c) {
                const classEl = createEl("div");
                classEl.classList.add(c);
                elements.set(`cls_${c}_${nextId++}`, classEl);
              }
            }
          }
        }
      },
      get() {
        return this._html || "";
      }
    });

    elements.set(uid, el);
    return el;
  }

  function findInTree(root, selector) {
    if (!root) return null;
    const clean = selector.trim();
    if (clean.startsWith("#")) {
      const targetId = clean.slice(1);
      for (const el of elements.values()) {
        if (el.attributes?.id === targetId || el.id === targetId) return el;
      }
      return null;
    }
    if (clean.startsWith(".")) {
      const cls = clean.slice(1);
      for (const el of elements.values()) {
        if (el.classList?.contains(cls)) return el;
      }
      return null;
    }
    return null;
  }

  function findAllInTree(root, selector) {
    const res = [];
    const clean = selector.trim();
    if (clean.startsWith(".")) {
      const cls = clean.slice(1);
      for (const el of elements.values()) {
        if (el.classList?.contains(cls)) res.push(el);
      }
    }
    return res;
  }

  const shadowRoot = createEl("div");
  shadowRoot.host = null;
  shadowRoot.getElementById = (id) => findInTree(shadowRoot, `#${id}`);

  const host = createEl("div");
  host.attachShadow = () => {
    shadowRoot.host = host;
    return shadowRoot;
  };

  const htmlEl = createEl("html");
  const bodyEl = createEl("body");
  htmlEl.appendChild(bodyEl);
  const initialFocusEl = createEl("button");
  activeElement = initialFocusEl;

  const documentMock = {
    get activeElement() {
      return activeElement;
    },
    documentElement: htmlEl,
    createElement: (tag) => {
      if (tag === "div" && !host.created) {
        host.created = true;
        return host;
      }
      return createEl(tag);
    },
    getElementById: (id) => findInTree(shadowRoot, `#${id}`),
    body: bodyEl,
    addEventListener: () => {}
  };

  const chromeMock = {
    runtime: {
      sendMessage: async (msg) => {
        if (msg?.type === "GET_OVERLAY_DATA") {
          return {
            success: true,
            data: sampleData,
            linkMetrics: [],
            groupMetrics: [],
            lang,
            shortcutStatus: { isBound: true, shortcut: "Ctrl+Shift+K" }
          };
        }
        return { success: true };
      },
      onMessage: { addListener: () => {} }
    }
  };

  const windowMock = {
    __POWERLESS_TOY_OVERLAY_INITIALIZED__: false,
    document: documentMock,
    chrome: chromeMock,
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout: () => {},
    location: { href: "https://example.com/app" },
    navigator: { platform: "MacIntel" }
  };

  const sandbox = {
    window: windowMock,
    document: documentMock,
    chrome: chromeMock,
    setTimeout: windowMock.setTimeout,
    clearTimeout: windowMock.clearTimeout,
    console,
    URL,
    Map,
    Set,
    Array,
    Object,
    String,
    Number,
    Boolean,
    Math,
    Date,
    RegExp
  };

  const context = vm.createContext(sandbox);
  vm.runInContext(overlaySource, context);

  return {
    sandbox,
    shadowRoot,
    elements,
    getActiveElement: () => activeElement,
    setActiveElement: (el) => { activeElement = el; },
    controller: sandbox.window.__POWERLESS_TOY_OVERLAY_CONTROLLER__
  };
}

describe("Batch 1.1: Single-Tab Reuse for chrome://newtab/ & Incognito Isolation", () => {
  let createdTabs = [];
  let updatedTabs = [];
  let focusedWindows = [];
  let sentMessages = [];
  let executedScripts = [];
  let openPopupCalls = 0;

  beforeEach(() => {
    createdTabs = [];
    updatedTabs = [];
    focusedWindows = [];
    sentMessages = [];
    executedScripts = [];
    openPopupCalls = 0;

    globalThis.chrome = {
      runtime: {
        id: "mock-id",
        getURL: (p) => `chrome-extension://mock-id/${p}`
      },
      action: {
        openPopup: async () => {
          openPopupCalls++;
        }
      },
      windows: {
        update: async (winId, opts) => {
          focusedWindows.push({ winId, opts });
          return { id: winId };
        }
      },
      tabs: {
        query: async () => [],
        get: async (tabId) => ({ id: tabId, url: "https://example.com" }),
        create: async (opts) => {
          createdTabs.push(opts);
          return { id: 901, ...opts };
        },
        update: async (tabId, opts) => {
          updatedTabs.push({ tabId, opts });
          return { id: tabId, ...opts };
        },
        sendMessage: async (tabId, msg) => {
          sentMessages.push({ tabId, msg });
          return { success: true };
        }
      },
      scripting: {
        executeScript: async (opts) => {
          executedScripts.push(opts);
          return [{ result: null }];
        }
      }
    };
  });

  it("isBookmarkOrganizerUrl recognizes chrome://newtab/ & edge://newtab/ only in non-incognito windows", () => {
    assert.equal(isBookmarkOrganizerUrl("chrome://newtab/", { incognito: false }), true);
    assert.equal(isBookmarkOrganizerUrl("chrome://newtab", { incognito: false }), true);
    assert.equal(isBookmarkOrganizerUrl("edge://newtab/", { incognito: false }), true);
    assert.equal(isBookmarkOrganizerUrl("edge://newtab", { incognito: false }), true);

    assert.equal(isBookmarkOrganizerUrl("chrome://newtab/", { incognito: true }), false);
    assert.equal(isBookmarkOrganizerUrl("chrome://newtab", { incognito: true }), false);
    assert.equal(isBookmarkOrganizerUrl("edge://newtab/", { incognito: true }), false);

    assert.equal(isRestrictedUrl("chrome://newtab/", { incognito: false }), false);
    assert.equal(isRestrictedUrl("chrome://newtab/", { incognito: true }), true);
  });

  it("handleTriggerOverlay on a normal chrome://newtab/ tab sends OPEN_BOOKMARK_SEARCH directly and creates 0 new tabs", async () => {
    const normalNewtab = { id: 12, windowId: 1, url: "chrome://newtab/", incognito: false };

    await handleTriggerOverlay(normalNewtab, { initialQuery: "prod api", triggerSource: "shortcut" });

    assert.equal(createdTabs.length, 0, "Must NOT create a new tab");
    assert.equal(executedScripts.length, 0, "Must NOT inject content script into newtab");
    assert.equal(sentMessages.length, 1);
    assert.deepEqual(sentMessages[0], {
      tabId: 12,
      msg: { type: "OPEN_BOOKMARK_SEARCH", initialQuery: "prod api" }
    });
  });

  it("fallbackToNewtabSearch in normal mode reuses an existing chrome://newtab/ tab", async () => {
    const existingNormalNewtab = { id: 55, windowId: 2, url: "chrome://newtab/", incognito: false };
    globalThis.chrome.tabs.query = async () => [existingNormalNewtab];

    const res = await fallbackToNewtabSearch("auth", null, { incognito: false, windowId: 1 });

    assert.equal(res.id, 55);
    assert.equal(createdTabs.length, 0);
    assert.equal(focusedWindows.length, 1);
    assert.equal(focusedWindows[0].winId, 2);
    assert.equal(updatedTabs.length, 1);
    assert.deepEqual(updatedTabs[0], { tabId: 55, opts: { active: true } });
    assert.equal(sentMessages.length, 1);
    assert.deepEqual(sentMessages[0], {
      tabId: 55,
      msg: { type: "OPEN_BOOKMARK_SEARCH", initialQuery: "auth" }
    });
  });

  it("findExistingWorkbenchTab strictly isolates incognito vs normal windows", async () => {
    const normalTab = { id: 10, windowId: 1, url: "chrome://newtab/", incognito: false };
    const normalExtTab = { id: 11, windowId: 1, url: "chrome-extension://mock-id/src/newtab/index.html", incognito: false };
    const incognitoExtTab = { id: 20, windowId: 9, url: "chrome-extension://mock-id/src/newtab/index.html", incognito: true };
    const incognitoNewtab = { id: 21, windowId: 9, url: "chrome://newtab/", incognito: true };

    globalThis.chrome.tabs.query = async () => [normalTab, normalExtTab, incognitoNewtab];

    const foundForIncognito = await findExistingWorkbenchTab({ incognito: true });
    assert.equal(foundForIncognito, null, "Must NEVER return normal-window tabs or incognito chrome://newtab/");

    globalThis.chrome.tabs.query = async () => [normalTab, incognitoExtTab];
    const foundIncognitoExt = await findExistingWorkbenchTab({ incognito: true });
    assert.ok(foundIncognitoExt);
    assert.equal(foundIncognitoExt.id, 20);

    const foundNormal = await findExistingWorkbenchTab({ incognito: false });
    assert.ok(foundNormal);
    assert.equal(foundNormal.id, 10);
  });

  it("fallbackToNewtabSearch in Incognito calls chrome.action.openPopup() and NEVER focuses a normal window", async () => {
    const normalTab = { id: 10, windowId: 1, url: "chrome://newtab/", incognito: false };
    globalThis.chrome.tabs.query = async () => [normalTab];

    const res = await fallbackToNewtabSearch("secret", null, { incognito: true, windowId: 88 });

    assert.equal(openPopupCalls, 1, "Must try chrome.action.openPopup() in Incognito");
    assert.equal(res.openedPopup, true);
    assert.equal(focusedWindows.length, 0, "Must NEVER focus normal window");
    assert.equal(createdTabs.length, 0, "Must NOT create duplicate tab when openPopup succeeds");
  });

  it("handleTriggerOverlay on an Incognito chrome://newtab/ falls back to openPopup() without touching normal windows", async () => {
    const normalTab = { id: 10, windowId: 1, url: "chrome://newtab/", incognito: false };
    const incognitoNewtab = { id: 99, windowId: 77, url: "chrome://newtab/", incognito: true };
    globalThis.chrome.tabs.query = async () => [normalTab, incognitoNewtab];

    await handleTriggerOverlay(incognitoNewtab, { initialQuery: "", triggerSource: "shortcut" });

    assert.equal(openPopupCalls, 1);
    assert.equal(focusedWindows.length, 0);
    assert.equal(sentMessages.length, 0);
    assert.equal(createdTabs.length, 0);
  });

  it("fallbackToNewtabSearch in Incognito checks incognito workbench tab when openPopup throws and never focuses normal window", async () => {
    const normalTab = { id: 10, windowId: 1, url: "chrome://newtab/", incognito: false };
    const incognitoExtTab = { id: 70, windowId: 77, url: "chrome-extension://mock-id/src/newtab/index.html", incognito: true };
    globalThis.chrome.action.openPopup = async () => {
      throw new Error("openPopup unavailable");
    };
    globalThis.chrome.tabs.query = async () => [normalTab, incognitoExtTab];

    const res = await fallbackToNewtabSearch("incog", null, { incognito: true, windowId: 77 });

    assert.equal(res.id, 70);
    assert.equal(focusedWindows.length, 1);
    assert.equal(focusedWindows[0].winId, 77, "Must only focus the incognito window, never normal window 1");
    assert.equal(createdTabs.length, 0);
  });

  it("OPEN_WORKBENCH and OPEN_URL_IN_NEW_TAB isolate incognito context and keep new tabs in sender.tab.windowId", async () => {
    const listeners = [];
    const created = [];
    const updated = [];
    const focused = [];

    globalThis.chrome = {
      runtime: {
        id: "mock-id",
        getURL: (p) => `chrome-extension://mock-id/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      },
      tabs: {
        query: async () => [{ id: 1, windowId: 10, url: "chrome://newtab/", incognito: false }],
        update: async (tabId, opts) => {
          updated.push({ tabId, opts });
          return { id: tabId, ...opts };
        },
        create: async (opts) => {
          created.push(opts);
          return { id: 2, ...opts };
        }
      },
      windows: {
        update: async (winId, opts) => {
          focused.push({ winId, opts });
          return {};
        }
      }
    };

    await import(`../src/background/index.js?incog_msg=${Date.now()}`);
    assert.equal(listeners.length, 1);

    // OPEN_WORKBENCH from an Incognito tab must NOT reuse normal window's chrome://newtab/
    await new Promise((resolve) => {
      listeners[0](
        { type: "OPEN_WORKBENCH", hash: "#import" },
        { tab: { id: 50, windowId: 99, incognito: true } },
        (resp) => {
          assert.equal(resp.success, true);
          resolve();
        }
      );
    });

    assert.equal(focused.length, 0, "Must not focus normal window 10");
    assert.equal(updated.length, 0, "Must not update normal tab 1");
    assert.equal(created.length, 1);
    assert.equal(created[0].windowId, 99, "New workbench tab must stay in incognito windowId 99");
    assert.equal(created[0].url, "chrome-extension://mock-id/src/newtab/index.html#import");

    // OPEN_URL_IN_NEW_TAB from Incognito tab keeps windowId 99
    listeners[0](
      { type: "OPEN_URL_IN_NEW_TAB", url: "https://example.org", active: false },
      { tab: { id: 50, windowId: 99, incognito: true } },
      (resp) => {
        assert.equal(resp.success, true);
      }
    );

    assert.equal(created.length, 2);
    assert.deepEqual(created[1], {
      url: "https://example.org",
      windowId: 99,
      active: false
    });
  });
});

describe("Batch 1.2: Overlay Environment Filter Bar, Alt+E Cycling & @env Prefix", () => {
  it("renders #envFilterBar with 5 pills (ALL, LOCAL, DEV, TEST, PROD) and EN/JA hints without innerHTML", async () => {
    const enEnv = createMockOverlayEnv({ lang: "en" });
    await enEnv.controller.openOverlay("");

    const bar = enEnv.shadowRoot.getElementById("envFilterBar");
    assert.ok(bar, "#envFilterBar must exist");
    const pills = enEnv.shadowRoot.querySelectorAll(".pt-env-pill");
    assert.equal(pills.length, 5);
    assert.deepEqual(
      pills.map((p) => p.getAttribute("data-env-filter")),
      ["ALL", "LOCAL", "DEV", "TEST", "PROD"]
    );
    assert.equal(pills[0].classList.contains("is-active"), true);
    assert.equal(enEnv.shadowRoot.getElementById("envFilterHint").textContent, "Alt+E Env");

    const jaEnv = createMockOverlayEnv({ lang: "ja" });
    await jaEnv.controller.openOverlay("");
    assert.equal(jaEnv.shadowRoot.getElementById("envFilterHint").textContent, "Alt+E 環境");
  });

  it("clicking an environment pill filters bookmarks, toggles back to ALL on repeat click, and preserves input focus", async () => {
    const { shadowRoot, controller, getActiveElement, setActiveElement } = createMockOverlayEnv();
    await controller.openOverlay("");

    const searchInput = shadowRoot.getElementById("searchInput");
    const pills = shadowRoot.querySelectorAll(".pt-env-pill");
    const devPill = pills.find((p) => p.getAttribute("data-env-filter") === "DEV");
    const prodPill = pills.find((p) => p.getAttribute("data-env-filter") === "PROD");

    // Simulate focus shifting to pill on click, verify overlay restores focus to searchInput
    setActiveElement(devPill);
    devPill.dispatchEvent({ type: "click" });

    assert.equal(controller.getState().envFilter, "DEV");
    assert.equal(devPill.classList.contains("is-active"), true);
    assert.equal(getActiveElement(), searchInput, "Focus must stay in searchInput after pill click");
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Dev API Gateway"]
    );

    // Click PROD pill
    prodPill.dispatchEvent({ type: "click" });
    assert.equal(controller.getState().envFilter, "PROD");
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Production Login", "Production Metrics"]
    );

    // Clicking active non-ALL pill resets to ALL
    prodPill.dispatchEvent({ type: "click" });
    assert.equal(controller.getState().envFilter, "ALL");
    assert.equal(pills[0].classList.contains("is-active"), true);
  });

  it("pressing Alt+E cycles ALL -> LOCAL -> DEV -> TEST -> PROD -> ALL without losing input focus", async () => {
    const { shadowRoot, controller, getActiveElement } = createMockOverlayEnv();
    await controller.openOverlay("");

    const backdrop = shadowRoot.querySelector(".pt-backdrop");
    const searchInput = shadowRoot.getElementById("searchInput");
    searchInput.focus();

    const expectedCycle = ["LOCAL", "DEV", "TEST", "PROD", "ALL"];
    for (const expectedEnv of expectedCycle) {
      backdrop.dispatchEvent({
        type: "keydown",
        key: expectedEnv === "LOCAL" ? "Dead" : "e",
        code: "KeyE",
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false
      });
      assert.equal(controller.getState().envFilter, expectedEnv);
      assert.equal(getActiveElement(), searchInput, "Alt+E must preserve searchInput focus");
    }
  });

  it("supports inline @local/@dev/@test/@prod and env:<env> tokens anywhere in query", async () => {
    const { shadowRoot, controller } = createMockOverlayEnv();
    await controller.openOverlay("");

    const searchInput = shadowRoot.getElementById("searchInput");
    const pills = shadowRoot.querySelectorAll(".pt-env-pill");
    const prodPill = pills.find((p) => p.getAttribute("data-env-filter") === "PROD");
    const devPill = pills.find((p) => p.getAttribute("data-env-filter") === "DEV");

    // "@prod login"
    searchInput.value = "@prod login";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.equal(prodPill.classList.contains("is-active"), true);
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Production Login"]
    );

    // "api @dev"
    searchInput.value = "api @dev";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.equal(devPill.classList.contains("is-active"), true);
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Dev API Gateway"]
    );

    // "env:local"
    searchInput.value = "env:local";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Localhost Auth"]
    );

    // "runner env:TEST"
    searchInput.value = "runner env:TEST";
    searchInput.dispatchEvent({ type: "input", target: searchInput });
    assert.deepEqual(
      Array.from(controller.getState().items, (i) => i.title),
      ["Staging Test Runner"]
    );

    // Close resets envFilter back to ALL
    controller.setEnvFilter("PROD");
    assert.equal(controller.getState().envFilter, "PROD");
    controller.closeOverlay();
    assert.equal(controller.getState().envFilter, "ALL");
  });

  it("contains zero new innerHTML usage and zero Chinese characters in new Batch 1 code", () => {
    const innerHtmlCount = (overlaySource.match(/\.innerHTML\s*=/g) || []).length;
    assert.equal(innerHtmlCount, 1, "Only the pre-existing static container.innerHTML template may exist in overlay.js");

    const envFilterSectionStart = overlaySource.indexOf("Build compact Environment Filter Bar");
    const envFilterSectionEnd = overlaySource.indexOf("// References inside shadow root");
    assert.ok(envFilterSectionStart !== -1 && envFilterSectionEnd > envFilterSectionStart);
    const envFilterCode = overlaySource.slice(envFilterSectionStart, envFilterSectionEnd);
    assert.equal(/\.innerHTML\b/.test(envFilterCode), false, "New env filter DOM builder must have zero innerHTML property access");

    // Verify no Simplified-Chinese-only strings or zh locale blocks were introduced
    assert.equal(overlaySource.includes("环境"), false, "Must not contain Chinese character 环");
    assert.equal(overlaySource.includes("全部"), false, "Must not contain Chinese 全部");
    assert.equal(backgroundSource.includes("innerHTML"), false, "Background script must not use innerHTML");
  });
});
