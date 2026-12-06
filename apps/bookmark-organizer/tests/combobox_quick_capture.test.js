/**
 * Unit & Integration Tests: Quick Capture Group Combobox Fix (v0.4.0)
 *
 * Requirements:
 * 1. On focus / click with formatted value "Group Name (Tab Name)", does NOT filter to 0.
 * 2. Tokens with parentheses are sanitized so "Work (Dev)" matches both group and category.
 * 3. Recent usage ordering prioritizes lastUsedAt and usageCount.
 * 4. Empty group state handled cleanly without crashing or spoofing default tabs as groups.
 */

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import {
  filterGroupsForCombobox,
  findGroupByNameInCategory,
  loadWorkbenchData,
  addGroup,
  _resetMemoryStore
} from "../src/newtab/storage.js";
import { t, setLanguage } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

function createQuickCaptureOverlayEnv({ data, onSaveMessage = null } = {}) {
  const elementsById = new Map();
  let nextId = 1;

  function createEl(tagName) {
    const id = `el_${nextId++}`;
    const classes = new Set();
    const listeners = {};
    const styles = {};
    const children = [];

    const el = {
      id,
      tagName: String(tagName || "div").toUpperCase(),
      style: new Proxy(styles, {
        set(target, prop, value) {
          target[prop] = value;
          return true;
        },
        get(target, prop) {
          return target[prop] ?? "";
        }
      }),
      classList: {
        add: (...cls) => cls.forEach((c) => c && classes.add(c)),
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
      children,
      disabled: false,
      value: "",
      textContent: "",
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] || null; },
      removeAttribute(k) { delete this.attributes[k]; },
      addEventListener(evt, fn) {
        listeners[evt] = listeners[evt] || [];
        listeners[evt].push(fn);
      },
      dispatchEvent(evt) {
        if (!evt.target) evt.target = el;
        if (!evt.preventDefault) evt.preventDefault = () => {};
        if (!evt.stopPropagation) evt.stopPropagation = () => {};
        (listeners[evt.type] || []).forEach((fn) => fn(evt));
      },
      appendChild(child) {
        children.push(child);
        return child;
      },
      replaceChildren(...newChildren) {
        children.length = 0;
        children.push(...newChildren);
      },
      contains(target) {
        if (target === el) return true;
        return children.some((c) => c === target || c.contains?.(target));
      },
      querySelector(selector) {
        return findOne(this, selector);
      },
      querySelectorAll(selector) {
        return findAll(this, selector);
      },
      focus() {},
      select() {},
      scrollIntoView() {}
    };

    Object.defineProperty(el, "className", {
      set(val) {
        classes.clear();
        String(val || "").split(/\s+/).filter(Boolean).forEach((c) => classes.add(c));
      },
      get() {
        return Array.from(classes).join(" ");
      }
    });

    Object.defineProperty(el, "innerHTML", {
      set(html) {
        this._html = html;
        if (typeof html === "string") {
          for (const m of html.matchAll(/id="([^"]+)"/g)) {
            const matchedId = m[1];
            if (!elementsById.has(matchedId)) {
              const childEl = createEl("div");
              childEl.id = matchedId;
              childEl.attributes.id = matchedId;
              elementsById.set(matchedId, childEl);
            }
          }
          for (const m of html.matchAll(/class="([^"]+)"/g)) {
            for (const c of m[1].split(/\s+/)) {
              if (c) {
                const classEl = createEl("div");
                classEl.classList.add(c);
                elementsById.set(`cls_${c}_${nextId++}`, classEl);
              }
            }
          }
        }
      },
      get() {
        return this._html || "";
      }
    });

    return el;
  }

  function findOne(root, selector) {
    const clean = selector.trim();
    if (clean.startsWith("#")) {
      return elementsById.get(clean.slice(1)) || null;
    }
    if (clean.startsWith(".")) {
      const cls = clean.slice(1);
      for (const c of root.children || []) {
        if (c.classList?.contains(cls)) return c;
        const found = findOne(c, selector);
        if (found) return found;
      }
      for (const el of elementsById.values()) {
        if (el.classList?.contains(cls)) return el;
      }
    }
    return null;
  }

  function findAll(root, selector) {
    const res = [];
    const clean = selector.trim();
    if (clean.startsWith(".")) {
      const cls = clean.slice(1);
      const walk = (node) => {
        for (const c of node.children || []) {
          if (c.classList?.contains(cls)) res.push(c);
          walk(c);
        }
      };
      walk(root);
    }
    return res;
  }

  const shadowRoot = createEl("div");
  shadowRoot.getElementById = (id) => elementsById.get(id) || null;
  const host = createEl("div");
  host.attachShadow = () => shadowRoot;
  const htmlEl = createEl("html");
  const bodyEl = createEl("body");
  htmlEl.appendChild(bodyEl);

  const documentMock = {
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
    getElementById: (id) => elementsById.get(id) || null,
    addEventListener: () => {}
  };

  const chromeMock = {
    runtime: {
      sendMessage: async (msg) => {
        if (msg.type === "GET_OVERLAY_DATA") {
          return {
            success: true,
            data,
            linkMetrics: [],
            groupMetrics: [],
            lang: "en",
            shortcutStatus: { isBound: true }
          };
        }
        if (msg.type === "SAVE_CAPTURED_LINK" && onSaveMessage) {
          return await onSaveMessage(msg);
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
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    location: { href: "https://example.com/new-page" },
    navigator: { platform: "MacIntel" }
  };

  const context = vm.createContext({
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
  });

  const overlaySource = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");
  vm.runInContext(overlaySource, context);

  return {
    controller: windowMock.__POWERLESS_TOY_OVERLAY_CONTROLLER__,
    elementsById
  };
}

describe("BMK-CAPTURE-001: Group Combobox Search & Pre-requisite Defect Fix", () => {
  const sampleData = {
    categories: [
      { id: "cat-dev", name: "Dev Tools" },
      { id: "cat-prod", name: "Production Portals" }
    ],
    groups: [
      { id: "grp-ci", categoryId: "cat-dev", name: "CI/CD Pipelines", lastUsedAt: 1000, usageCount: 2 },
      { id: "grp-logs", categoryId: "cat-dev", name: "Log Aggregators", lastUsedAt: 5000, usageCount: 10 },
      { id: "grp-db", categoryId: "cat-prod", name: "Database Consoles", lastUsedAt: 3000, usageCount: 5 }
    ],
    links: [
      { id: "l1", groupId: "grp-ci", name: "GitHub Actions", url: "https://github.com/actions" },
      { id: "l2", groupId: "grp-logs", name: "Datadog Logs", url: "https://app.datadoghq.com/logs" },
      { id: "l3", groupId: "grp-db", name: "Cloud SQL", url: "https://console.cloud.google.com/sql" }
    ]
  };

  const metrics = new Map([
    ["grp-logs", { lastUsedAt: 9000, usageCount: 20 }],
    ["grp-db", { lastUsedAt: 4000, usageCount: 8 }]
  ]);

  it("empty query returns all groups sorted by recent usage", () => {
    const res = filterGroupsForCombobox(sampleData, "", metrics);
    assert.equal(res.length, 3);
    assert.equal(res[0].id, "grp-logs", "Most recently used group should be first");
    assert.equal(res[1].id, "grp-db");
    assert.equal(res[2].id, "grp-ci");
    assert.equal(res[0].categoryName, "Dev Tools");
    assert.equal(res[0].linkCount, 1);
  });

  it("formatted combobox value 'Log Aggregators (Dev Tools)' matches cleanly instead of returning 0", () => {
    // When input text contains parenthesis formatting from previous selection
    const formattedQuery = "Log Aggregators (Dev Tools)";
    const res = filterGroupsForCombobox(sampleData, formattedQuery, metrics);

    assert.ok(res.length >= 1, "Must match group despite parentheses");
    assert.equal(res[0].id, "grp-logs");
  });

  it("matches across link title and hostname inside the group", () => {
    const matchByTitle = filterGroupsForCombobox(sampleData, "datadog", metrics);
    assert.equal(matchByTitle.length, 1);
    assert.equal(matchByTitle[0].id, "grp-logs");

    const matchByHost = filterGroupsForCombobox(sampleData, "datadoghq.com", metrics);
    assert.equal(matchByHost.length, 1);
    assert.equal(matchByHost[0].id, "grp-logs");
  });

  it("handles empty groups dataset without throwing or fabricating groups from categories", () => {
    const emptyData = {
      categories: [{ id: "cat-1", name: "Default Tab" }],
      groups: [],
      links: []
    };

    const res = filterGroupsForCombobox(emptyData, "", metrics);
    assert.equal(res.length, 0);

    // Categories are NOT groups
    const resWithTabName = filterGroupsForCombobox(emptyData, "Default Tab", metrics);
    assert.equal(resWithTabName.length, 0, "Must never return categories as fake groups");
  });

  it("handles null or malformed data gracefully", () => {
    assert.deepEqual(filterGroupsForCombobox(null, ""), []);
    assert.deepEqual(filterGroupsForCombobox({}, ""), []);
    assert.deepEqual(filterGroupsForCombobox({ groups: "not-an-array" }, ""), []);
  });

  it("Goal 2: filters groups strictly by selected categoryId option while remaining backward compatible", () => {
    const devOnly = filterGroupsForCombobox(sampleData, "", metrics, { categoryId: "cat-dev" });
    assert.equal(devOnly.length, 2);
    assert.ok(devOnly.every((g) => g.categoryId === "cat-dev"));

    const prodOnly = filterGroupsForCombobox(sampleData, "", metrics, { categoryId: "cat-prod" });
    assert.equal(prodOnly.length, 1);
    assert.equal(prodOnly[0].id, "grp-db");
  });

  it("Goal 2 & 3: findGroupByNameInCategory matches trimmed case-insensitive group name inside category", () => {
    const found = findGroupByNameInCategory(sampleData, "cat-dev", "  log aggregators ");
    assert.ok(found);
    assert.equal(found.id, "grp-logs");

    const wrongCat = findGroupByNameInCategory(sampleData, "cat-prod", "Log Aggregators");
    assert.equal(wrongCat, null);

    assert.equal(findGroupByNameInCategory(sampleData, "cat-dev", "   "), null);
  });

  it("Goal 2 & 3: SAVE_CAPTURED_LINK auto-creates new group or reuses matching group in target category", async () => {
    _resetMemoryStore();
    const initial = await loadWorkbenchData();
    const catWork = initial.categories[0].id;
    const catMgmt = initial.categories[1].id;
    const existingGroup = await addGroup(initial, catWork, "Existing Group");

    const listeners = [];
    globalThis.chrome = {
      runtime: {
        getURL: (p) => `chrome-extension://mock-id/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        onInstalled: { addListener: () => {} },
        onStartup: { addListener: () => {} }
      }
    };

    await import(`../src/background/index.js?capture=${Date.now()}`);
    const onMessage = listeners[0];

    const sendMsg = (msg) =>
      new Promise((resolve) => {
        onMessage(msg, {}, resolve);
      });

    // 1. Auto-create a brand new group in catMgmt
    const res1 = await sendMsg({
      type: "SAVE_CAPTURED_LINK",
      name: "HR Portal",
      url: "https://hr.example.com",
      categoryId: catMgmt,
      groupId: "",
      groupName: "People Ops",
      badge: "PROD"
    });
    assert.equal(res1.success, true);
    assert.ok(res1.createdGroup);
    assert.equal(res1.createdGroup.name, "People Ops");
    assert.equal(res1.createdGroup.categoryId, catMgmt);
    assert.equal(res1.link.groupId, res1.createdGroup.id);

    // 2. Typing case-insensitive existing group name in catWork reuses existingGroup without duplicate
    const res2 = await sendMsg({
      type: "SAVE_CAPTURED_LINK",
      name: "Work Link",
      url: "https://work.example.com",
      categoryId: catWork,
      groupId: "",
      groupName: "  existing group  ",
      badge: "DEV"
    });
    assert.equal(res2.success, true);
    assert.equal(res2.createdGroup, null);
    assert.equal(res2.groupId, existingGroup.id);

    const reloaded = await loadWorkbenchData();
    assert.equal(reloaded.groups.filter((g) => g.categoryId === catMgmt).length, 1);
    assert.equal(reloaded.groups.filter((g) => g.categoryId === catWork).length, 1);
    assert.equal(reloaded.links.length, 2);

    delete globalThis.chrome;
  });

  it("Goal 2 & 3: overlay Quick Capture supports Workspace Tab switch, no 15-item limit, and auto-create group", async () => {
    const manyGroups = Array.from({ length: 22 }, (_, i) => ({
      id: `g-dev-${i + 1}`,
      categoryId: "cat-dev",
      name: `Service ${i + 1}`,
      sortOrder: i + 1,
      lastUsedAt: i === 0 ? 5000 : 100
    }));
    const dataset = {
      activeCategoryId: "cat-dev",
      categories: [
        { id: "cat-dev", name: "Dev Tools" },
        { id: "cat-empty", name: "Empty Tab" }
      ],
      groups: [
        ...manyGroups,
        { id: "g-prod-1", categoryId: "cat-empty", name: "Prod Group", sortOrder: 1 }
      ],
      links: []
    };

    const savedPayloads = [];
    const { controller, elementsById } = createQuickCaptureOverlayEnv({
      data: dataset,
      onSaveMessage: async (msg) => {
        savedPayloads.push(msg);
        return { success: true, link: { id: "l-new", name: msg.name, url: msg.url } };
      }
    });

    await controller.handleMessage({
      type: "OPEN_BOOKMARK_ORGANIZER_OVERLAY",
      initialQuery: "",
      triggerSource: "shortcut"
    });

    // Open Quick Capture via first command ("capture")
    const state = controller.getState();
    const captureCmd = state.items.find((it) => it.type === "command" && it.id === "capture");
    assert.ok(captureCmd);
    captureCmd.action();

    const catSelect = elementsById.get("captureCategorySelect");
    const groupInput = elementsById.get("captureGroupInput");
    const suggestions = elementsById.get("groupSuggestions");
    const saveBtn = elementsById.get("saveCaptureBtn");

    assert.equal(catSelect.children.length, 2);
    assert.equal(catSelect.value, "cat-dev");
    assert.equal(groupInput.value, "Service 1", "Group input should show group name without tab suffix");

    // Focus group input: all 22 groups in cat-dev render (no 15-item truncation!)
    groupInput.dispatchEvent({ type: "focus" });
    assert.equal(suggestions.children.length, 22, "Must render all 22 groups without .slice(0, 15)");

    // Switch Workspace Tab to cat-empty
    catSelect.value = "cat-empty";
    catSelect.dispatchEvent({ type: "change" });
    assert.equal(state.capture.selectedCategoryId, "cat-empty");
    assert.equal(groupInput.value, "Prod Group");

    // Type a brand-new group name: save button stays enabled and create option appears
    groupInput.value = "Brand New Group";
    groupInput.dispatchEvent({ type: "input" });
    assert.equal(state.capture.selectedGroupId, "");
    assert.equal(state.capture.newGroupName, "Brand New Group");
    assert.equal(saveBtn.disabled, false, "Save button must remain enabled for non-empty new group name");
    assert.ok(
      suggestions.children.some((row) => row.classList.contains("pt-combobox-item-create")),
      "Must show create group option in dropdown"
    );

    // Clicking Save sends groupName + categoryId
    saveBtn.dispatchEvent({ type: "click" });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(savedPayloads.length, 1);
    assert.equal(savedPayloads[0].groupName, "Brand New Group");
    assert.equal(savedPayloads[0].categoryId, "cat-empty");
  });

  it("Goal 2 & 3: popup HTML/JS and i18n implement Workspace Tab select, no 15-item slice, and auto-create strings", () => {
    const popupHtml = fs.readFileSync(path.join(appDir, "src/popup/index.html"), "utf8");
    const popupJs = fs.readFileSync(path.join(appDir, "src/popup/popup.js"), "utf8");
    const overlayJs = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");

    assert.match(popupHtml, /id="captureCategorySelect"/);
    assert.ok(
      popupHtml.indexOf('id="captureCategorySelect"') < popupHtml.indexOf('id="captureGroupInput"'),
      "Workspace Tab <select> must appear above Target Group input"
    );
    assert.ok(!popupJs.includes(".slice(0, 15)"), "popup.js must not truncate combobox list to 15");
    assert.ok(!overlayJs.includes(".slice(0, 15)"), "overlay.js must not truncate combobox list to 15");

    setLanguage("en");
    assert.equal(t("captureWorkspaceLabel"), "Workspace Tab");
    assert.equal(t("captureCreateGroupOption", "Alpha"), '+ Create group "Alpha"');
    setLanguage("ja");
    assert.equal(t("captureWorkspaceLabel"), "ワークスペースタブ");
    assert.equal(t("captureCreateGroupOption", "Alpha"), "+ 新規グループ「Alpha」を作成");
    setLanguage("en");
  });
});
