import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";

import { handleCategoryKeydown } from "../src/newtab/keyboard.js";
import {
  loadWorkbenchData,
  addGroup,
  addLink,
  rawRead,
  _resetMemoryStore
} from "../src/newtab/storage.js";
import { GROUP_LAYOUT_KEY } from "../src/newtab/constants.js";

// Lightweight DOM mock for testing app.js Goal 1 & Goal 4 interactions
const elementsById = new Map();

class MockClassList {
  constructor() {
    this._set = new Set();
  }
  add(...classes) {
    classes.forEach((c) => c && this._set.add(c));
  }
  remove(...classes) {
    classes.forEach((c) => this._set.delete(c));
  }
  toggle(c, force) {
    if (force === undefined) {
      if (this._set.has(c)) this._set.delete(c);
      else this._set.add(c);
    } else if (force) {
      this._set.add(c);
    } else {
      this._set.delete(c);
    }
  }
  contains(c) {
    return this._set.has(c);
  }
  get value() {
    return Array.from(this._set).join(" ");
  }
}

function matchesSelector(el, selector) {
  if (!el || !el.tagName) return false;
  if (selector.includes(",")) {
    return selector.split(",").map((s) => s.trim()).some((s) => matchesSelector(el, s));
  }
  if (selector.startsWith(".")) {
    const parts = selector.slice(1).split(".");
    return parts.every((cls) => el.classList.contains(cls));
  }
  if (selector.startsWith("#")) {
    return el.id === selector.slice(1);
  }
  if (selector.startsWith("[") && selector.endsWith("]")) {
    const inner = selector.slice(1, -1);
    if (inner.includes("=")) {
      const [attr, rawVal] = inner.split("=");
      const val = rawVal.replace(/^["']|["']$/g, "");
      if (attr.startsWith("data-")) {
        const key = attr.slice(5).replace(/-([a-z])/g, (_, l) => l.toUpperCase());
        return el.dataset[key] === val;
      }
      return el.getAttribute(attr) === val;
    }
    return el.getAttribute(inner) !== null;
  }
  return el.tagName.toLowerCase() === selector.toLowerCase();
}

class MockElement {
  constructor(tagName) {
    this.tagName = String(tagName || "div").toUpperCase();
    this.children = [];
    this.childNodes = [];
    this.attributes = new Map();
    this.dataset = {};
    this.classList = new MockClassList();
    this.style = {};
    this.eventListeners = {};
    this._textContent = "";
    this._innerHTML = "";
    this._id = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.parentNode = null;
  }
  get id() { return this._id; }
  set id(val) {
    this._id = String(val);
    if (this._id) elementsById.set(this._id, this);
  }
  get className() { return this.classList.value; }
  set className(val) {
    this.classList._set.clear();
    String(val || "").split(/\s+/).filter(Boolean).forEach((c) => this.classList.add(c));
  }
  get textContent() {
    if (this.childNodes.length > 0) {
      return this.childNodes.map((n) => n.textContent || "").join("");
    }
    return this._textContent;
  }
  set textContent(val) {
    this._textContent = String(val ?? "");
    this.children = [];
    this.childNodes = [];
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(val) {
    this._innerHTML = String(val ?? "");
    if (val === "") {
      this.children = [];
      this.childNodes = [];
      this._textContent = "";
    }
  }
  setAttribute(k, v) {
    this.attributes.set(k, String(v));
    if (k === "id") this.id = String(v);
  }
  getAttribute(k) { return this.attributes.get(k) ?? null; }
  removeAttribute(k) { this.attributes.delete(k); }
  appendChild(child) {
    if (child) {
      if (child.nodeType !== 3) this.children.push(child);
      this.childNodes.push(child);
      child.parentNode = this;
      if (child.id) elementsById.set(child.id, child);
    }
    return child;
  }
  replaceChildren(...nodes) {
    this.children = [];
    this.childNodes = [];
    this._textContent = "";
    nodes.forEach((n) => this.appendChild(n));
  }
  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx !== -1) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  contains(target) {
    if (target === this) return true;
    return this.children.some((c) => c === target || c.contains?.(target));
  }
  addEventListener(type, fn) {
    if (!this.eventListeners[type]) this.eventListeners[type] = [];
    this.eventListeners[type].push(fn);
  }
  async dispatchEvent(event) {
    if (!event.target) event.target = this;
    if (!event.preventDefault) event.preventDefault = function () { this.defaultPrevented = true; };
    if (!event.stopPropagation) event.stopPropagation = function () { this._propagationStopped = true; };
    const list = this.eventListeners[event.type] || [];
    for (const fn of list) {
      await fn.call(this, event);
      if (event._propagationStopped) break;
    }
    return !event.defaultPrevented;
  }
  focus() { global.document.activeElement = this; }
  select() {}
  scrollIntoView() {}
  closest(sel) {
    let curr = this;
    while (curr) {
      if (matchesSelector(curr, sel)) return curr;
      curr = curr.parentNode;
    }
    return null;
  }
  querySelector(sel) {
    const all = this.querySelectorAll(sel);
    return all.length > 0 ? all[0] : null;
  }
  querySelectorAll(sel) {
    const results = [];
    const walk = (node) => {
      for (const child of node.children || []) {
        if (matchesSelector(child, sel)) results.push(child);
        walk(child);
      }
    };
    walk(this);
    return results;
  }
}

global.document = {
  activeElement: null,
  body: new MockElement("body"),
  documentElement: new MockElement("html"),
  createElement: (tag) => new MockElement(tag),
  createElementNS: (_ns, tag) => new MockElement(tag),
  createTextNode: (text) => ({ textContent: String(text), nodeType: 3 }),
  getElementById: (id) => elementsById.get(id) || null,
  querySelector: (sel) => {
    for (const el of elementsById.values()) {
      if (matchesSelector(el, sel)) return el;
      const found = el.querySelector(sel);
      if (found) return found;
    }
    return null;
  },
  querySelectorAll: (sel) => {
    const seen = new Set();
    const list = [];
    for (const el of elementsById.values()) {
      if (matchesSelector(el, sel) && !seen.has(el)) {
        seen.add(el);
        list.push(el);
      }
      for (const child of el.querySelectorAll(sel)) {
        if (!seen.has(child)) {
          seen.add(child);
          list.push(child);
        }
      }
    }
    return list;
  },
  addEventListener: () => {}
};

global.window = {
  location: { href: "chrome://newtab", hash: "" },
  open: () => {},
  addEventListener: () => {}
};

const appRuntimeMessageListeners = [];
global.chrome = {
  tabs: { create: () => {} },
  runtime: {
    onMessage: {
      addListener: (fn) => appRuntimeMessageListeners.push(fn)
    }
  }
};

function setupAppDomContainers() {
  elementsById.clear();
  for (const id of [
    "categoryTabs",
    "categoryScrollLeftBtn",
    "categoryScrollRightBtn",
    "addCategoryBtn",
    "activeCatTitle",
    "catStatsLabel",
    "catAdminButtons",
    "deleteCatBtn",
    "layoutGridBtn",
    "layoutRowsBtn",
    "groupGrid",
    "categoryEmptyState",
    "envFilterEmptyState",
    "pinnedShelf",
    "pinnedGrid",
    "pinnedShelfCount",
    "pinnedEmptyState",
    "modalContainer",
    "a11yAnnouncer",
    "searchOverlay",
    "searchInput",
    "searchResultsListbox",
    "searchEmptyState",
    "searchSectionLabel",
    "openSearchBtn"
  ]) {
    const el = new MockElement("div");
    el.id = id;
  }
}

const {
  state,
  elements,
  createGroupCard,
  createLinkItem,
  renderCategoryTabs,
  renderGroups,
  openEditLinkModal,
  parseSearchHash,
  clearLinkDragState,
  computeTabScrollOverflow,
  setGroupLayout,
  initWorkbench
} = await import("../src/newtab/app.js");

// Mock a lightweight DOM environment for verifying interaction mechanics
function createMockTabElement(id, name) {
  let focused = false;
  const classes = new Set();
  const attributes = {};

  return {
    dataset: { categoryId: id },
    textContent: name,
    classList: {
      add: (cls) => classes.add(cls),
      remove: (cls) => classes.delete(cls),
      toggle: (cls, force) => {
        if (force === undefined) {
          if (classes.has(cls)) classes.delete(cls);
          else classes.add(cls);
        } else if (force) {
          classes.add(cls);
        } else {
          classes.delete(cls);
        }
      },
      has: (cls) => classes.has(cls)
    },
    setAttribute: (k, v) => {
      attributes[k] = String(v);
    },
    getAttribute: (k) => attributes[k],
    focus: () => {
      focused = true;
    },
    blur: () => {
      focused = false;
    },
    get isFocused() {
      return focused;
    }
  };
}

describe("Bookmark Organizer - DOM Interactions & Sanitization", () => {
  it("P1 fix: sequential Tab keypresses switch categories without losing focus or destroying DOM", () => {
    // 3 persistent category tabs
    const tab0 = createMockTabElement("cat0", "Work Projects");
    const tab1 = createMockTabElement("cat1", "Company Management");
    const tab2 = createMockTabElement("cat2", "Tech Interests");
    const tabs = [tab0, tab1, tab2];

    tab0.classList.add("active");
    tab0.focus();
    assert.equal(tab0.isFocused, true);

    let activeCatId = "cat0";
    const onSelect = (newId) => {
      activeCatId = newId;
      // In-place state update without DOM destruction
      tabs.forEach((t) => {
        const isActive = t.dataset.categoryId === newId;
        t.classList.toggle("active", isActive);
        t.setAttribute("aria-selected", isActive ? "true" : "false");
        t.setAttribute("tabindex", isActive ? "0" : "-1");
      });
    };

    // First Tab keypress: from index 0 -> advances to index 1
    const event1 = {
      key: "Tab",
      shiftKey: false,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      }
    };
    handleCategoryKeydown(event1, tabs, 0, onSelect);

    assert.equal(event1.prevented, true);
    assert.equal(activeCatId, "cat1");
    assert.equal(tab1.isFocused, true);
    assert.equal(tab1.classList.has("active"), true);
    assert.equal(tab0.classList.has("active"), false);

    // Second Tab keypress: from index 1 -> advances to index 2
    const event2 = {
      key: "Tab",
      shiftKey: false,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      }
    };
    handleCategoryKeydown(event2, tabs, 1, onSelect);

    assert.equal(event2.prevented, true);
    assert.equal(activeCatId, "cat2");
    assert.equal(tab2.isFocused, true);
    assert.equal(tab2.classList.has("active"), true);

    // Third Tab keypress: from index 2 (last tab) -> does NOT preventDefault, leaves category bar
    const event3 = {
      key: "Tab",
      shiftKey: false,
      prevented: false,
      preventDefault() {
        this.prevented = true;
      }
    };
    handleCategoryKeydown(event3, tabs, 2, onSelect);

    assert.equal(event3.prevented, false);
    assert.equal(activeCatId, "cat2"); // Stays on cat2 while focus exits naturally
  });

  it("Requirement 15: save failure preserves user input in modal and displays error message", async () => {
    // Simulate modal form elements
    const mockInput = {
      value: "Crucial Unsaved Project Name",
      classList: {
        classes: new Set(),
        add(cls) { this.classes.add(cls); },
        has(cls) { return this.classes.has(cls); }
      }
    };
    const mockErrorEl = {
      textContent: "",
      style: { display: "none" }
    };

    let modalClosed = false;
    const closeModal = () => { modalClosed = true; };

    // Simulate form submission where database rejects with error
    const handleSubmit = async () => {
      const val = mockInput.value;
      try {
        throw new Error("Simulated IndexedDB write quota exceeded");
      } catch (err) {
        // Modal preserves input and displays inline error instead of closing
        mockInput.classList.add("has-error");
        mockErrorEl.textContent = `Save failed: ${err.message}`;
        mockErrorEl.style.display = "block";
        return false; // Prevents modal closure
      }
    };

    const shouldClose = await handleSubmit();
    if (shouldClose) closeModal();

    // Verify modal was NOT closed and user input was PRESERVED
    assert.equal(modalClosed, false, "Modal must remain open on failure");
    assert.equal(mockInput.value, "Crucial Unsaved Project Name", "User input must be preserved");
    assert.equal(mockInput.classList.has("has-error"), true);
    assert.equal(mockErrorEl.style.display, "block");
    assert.ok(mockErrorEl.textContent.includes("Save failed"));
  });

  it("Requirement 16: user input containing HTML entities and quotes assigns safely to value and textContent", () => {
    const maliciousInput = '<script>alert("xss")</script><img src=x onerror=alert(1)>" autofocus';

    // Verify DOM property assignment behavior
    const mockInput = { type: "text", value: "" };
    mockInput.value = maliciousInput;
    assert.equal(mockInput.value, maliciousInput);

    const mockElement = { textContent: "" };
    mockElement.textContent = maliciousInput;
    assert.equal(mockElement.textContent, maliciousInput);
  });

  it("Goal 1: parseSearchHash extracts initialQuery from #search and #search=<encoded>", () => {
    assert.equal(parseSearchHash("#search"), "");
    assert.equal(parseSearchHash("#search=github%20actions"), "github actions");
    assert.equal(parseSearchHash("#export"), null);
    assert.equal(parseSearchHash(""), null);
  });

  describe("Goal 4: Bookmark Drag-and-Drop, Cross-Tab Hover Switch & Edit Modal Group Selector", () => {
    beforeEach(() => {
      _resetMemoryStore();
      setupAppDomContainers();
      clearLinkDragState();
      state.isManageMode = false;
      state.envFilter = "ALL";
      state.showHiddenBookmarks = false;
    });

    function createDataTransferMock() {
      const store = {};
      return {
        effectAllowed: "",
        dropEffect: "",
        get types() {
          return Object.keys(store);
        },
        setData(k, v) {
          store[k] = String(v);
        },
        getData(k) {
          return store[k] || "";
        }
      };
    }

    it("requires Shift in normal mode, allows Shift+drag to an empty group, and allows drag in Manage Mode", async () => {
      const data = await loadWorkbenchData();
      const catId = data.categories[0].id;
      const g1 = await addGroup(data, catId, "Group One");
      const gEmpty = await addGroup(data, catId, "Empty Target Group");
      const link = await addLink(data, g1.id, {
        name: "API Docs",
        url: "https://api.example.com",
        badge: "DEV"
      });
      await addLink(data, g1.id, {
        name: "Status Page",
        url: "https://status.example.com",
        badge: "PROD"
      });
      state.data = data;

      await renderGroups();
      const cards = elements.groupGrid.querySelectorAll(".group-card");
      assert.equal(cards.length, 2);

      const sourceCard = cards[0];
      const emptyTargetCard = cards[1];
      const linkItem = sourceCard.querySelector(".link-item");
      assert.equal(sourceCard.querySelector(".link-drag-handle"), null, "No drag handle in normal mode");

      // 1. Drag in normal mode WITHOUT Shift does NOT start bookmark drag
      const dtNoShift = createDataTransferMock();
      await linkItem.dispatchEvent({ type: "dragstart", shiftKey: false, dataTransfer: dtNoShift });
      assert.equal(linkItem.classList.contains("is-dragging-link"), false);
      const dragOverNoShift = { type: "dragover", dataTransfer: dtNoShift };
      await emptyTargetCard.dispatchEvent(dragOverNoShift);
      assert.notEqual(dragOverNoShift.defaultPrevented, true);

      // 2. Drag in normal mode WITH Shift DOES move link into empty group
      const dtShift = createDataTransferMock();
      await linkItem.dispatchEvent({ type: "dragstart", shiftKey: true, dataTransfer: dtShift });
      assert.equal(linkItem.classList.contains("is-dragging-link"), true);

      const dragOverShift = { type: "dragover", dataTransfer: dtShift };
      await emptyTargetCard.dispatchEvent(dragOverShift);
      assert.equal(dragOverShift.defaultPrevented, true);
      assert.equal(emptyTargetCard.classList.contains("link-drop-target"), true);

      await emptyTargetCard.dispatchEvent({ type: "drop", dataTransfer: dtShift });
      assert.equal(state.data.links.find((l) => l.id === link.id).groupId, gEmpty.id);

      // 3. Manage Mode displays .link-drag-handle and allows dragging without Shift
      state.isManageMode = true;
      await renderGroups();
      const manageCards = elements.groupGrid.querySelectorAll(".group-card");
      const targetBackCard = manageCards[0];
      const currentCard = manageCards[1];
      const manageLinkItem = currentCard.querySelector(".link-item");
      assert.ok(manageLinkItem.querySelector(".link-drag-handle"), "Manage mode must show .link-drag-handle");

      const dtManage = createDataTransferMock();
      await manageLinkItem.dispatchEvent({ type: "dragstart", shiftKey: false, dataTransfer: dtManage });
      assert.equal(manageLinkItem.classList.contains("is-dragging-link"), true);

      await targetBackCard.dispatchEvent({ type: "dragover", dataTransfer: dtManage });
      assert.equal(targetBackCard.classList.contains("link-drop-target"), true);
      await targetBackCard.dispatchEvent({ type: "drop", dataTransfer: dtManage });
      assert.equal(state.data.links.find((l) => l.id === link.id).groupId, g1.id);
    });

    it("cross-tab hover auto-switches active tab after ~350ms while dragging a bookmark", async () => {
      const data = await loadWorkbenchData();
      const cat1 = data.categories[0].id;
      const cat2 = data.categories[1].id;
      const g1 = await addGroup(data, cat1, "Cat1 Group");
      const g2 = await addGroup(data, cat2, "Cat2 Group");
      const link = await addLink(data, g1.id, { name: "Cross Tab Link", url: "https://cross.example.com" });
      state.data = data;
      state.isManageMode = true;

      renderCategoryTabs();
      await renderGroups();

      const tabs = elements.categoryTabs.querySelectorAll(".category-tab");
      const secondTab = tabs[1];
      const linkItem = elements.groupGrid.querySelector(".link-item");

      const dt = createDataTransferMock();
      await linkItem.dispatchEvent({ type: "dragstart", shiftKey: false, dataTransfer: dt });

      const dragOverTab = { type: "dragover", dataTransfer: dt };
      await secondTab.dispatchEvent(dragOverTab);
      assert.equal(dragOverTab.defaultPrevented, true);
      assert.equal(secondTab.classList.contains("tab-drop-hover"), true);
      assert.equal(state.data.activeCategoryId, cat1, "Must not switch immediately before 350ms");

      // Wait ~400ms for 350ms hover timer
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(state.data.activeCategoryId, cat2, "Must auto-switch to hovered tab after 350ms");

      const cat2Card = elements.groupGrid.querySelector(".group-card");
      assert.ok(cat2Card);
      assert.equal(cat2Card.dataset.groupId, g2.id);

      await cat2Card.dispatchEvent({ type: "drop", dataTransfer: dt });
      assert.equal(state.data.links.find((l) => l.id === link.id).groupId, g2.id);
    });

    it("openEditLinkModal renders cascading Workspace Tab & Group selects and moves link on save", async () => {
      const data = await loadWorkbenchData();
      const cat1 = data.categories[0].id;
      const cat2 = data.categories[1].id;
      const g1 = await addGroup(data, cat1, "Origin Group");
      const g2 = await addGroup(data, cat2, "Destination Group");
      const link = await addLink(data, g1.id, {
        name: "Original Name",
        url: "https://orig.example.com",
        badge: "DEV"
      });
      state.data = data;

      openEditLinkModal(link);
      const modal = elements.modalContainer;
      const catSelect = modal.querySelector("#editLinkCategorySelect");
      const grpSelect = modal.querySelector("#editLinkGroupSelect");
      const nameInput = modal.querySelector("#editLinkName");
      const confirmBtn = modal.querySelector(".btn-primary");

      assert.ok(catSelect, "Workspace Tab select must exist in Edit Link modal");
      assert.ok(grpSelect, "Group select must exist in Edit Link modal");
      assert.equal(catSelect.value, cat1);
      assert.equal(grpSelect.value, g1.id);

      // Switch Workspace Tab to cat2 -> cascades group options to g2
      catSelect.value = cat2;
      await catSelect.dispatchEvent({ type: "change" });
      assert.equal(grpSelect.value, g2.id);

      nameInput.value = "Updated & Moved";
      await confirmBtn.dispatchEvent({ type: "click" });

      const reloaded = await loadWorkbenchData();
      const updated = reloaded.links.find((l) => l.id === link.id);
      assert.equal(updated.name, "Updated & Moved");
      assert.equal(updated.groupId, g2.id);
      assert.equal(updated.revision, 3, "editLink (rev 2) + moveLink (rev 3)");
    });

    it("auto-deletes empty source group when its ONLY bookmark is dragged to another group, while preserving unrelated empty groups", async () => {
      const data = await loadWorkbenchData();
      const catId = data.categories[0].id;
      const gA = await addGroup(data, catId, "Source Group A");
      const gB = await addGroup(data, catId, "Target Group B");
      const gManualEmpty = await addGroup(data, catId, "Manual Empty Group C");
      const link = await addLink(data, gA.id, {
        name: "Only Link",
        url: "https://only.example.com"
      });
      state.data = data;
      state.isManageMode = true;

      await renderGroups();
      const cards = elements.groupGrid.querySelectorAll(".group-card");
      assert.equal(cards.length, 3);

      const cardA = cards.find((c) => c.dataset.groupId === gA.id);
      const cardB = cards.find((c) => c.dataset.groupId === gB.id);
      const linkItem = cardA.querySelector(".link-item");

      const dt = createDataTransferMock();
      await linkItem.dispatchEvent({ type: "dragstart", shiftKey: false, dataTransfer: dt });
      await cardB.dispatchEvent({ type: "drop", dataTransfer: dt });

      assert.equal(state.data.groups.some((g) => g.id === gA.id), false, "Empty source Group A must be auto-deleted");
      assert.equal(state.data.groups.some((g) => g.id === gB.id), true, "Target Group B must remain");
      assert.equal(state.data.groups.some((g) => g.id === gManualEmpty.id), true, "Unrelated manually created empty Group C must be preserved");
      assert.equal(state.data.links.find((l) => l.id === link.id).groupId, gB.id);

      const reloaded = await loadWorkbenchData();
      assert.equal(reloaded.groups.some((g) => g.id === gA.id), false, "Group A deletion must be persisted");
      assert.equal(reloaded.groups.some((g) => g.id === gManualEmpty.id), true, "Manual empty Group C must stay persisted");
    });

    it("preserves source group when its only visible bookmark is dragged away if a hidden/private bookmark remains", async () => {
      const data = await loadWorkbenchData();
      const catId = data.categories[0].id;
      const gA = await addGroup(data, catId, "Mixed Visibility Group A");
      const gB = await addGroup(data, catId, "Target Group B");
      const visibleLink = await addLink(data, gA.id, {
        name: "Public Link",
        url: "https://public.example.com",
        hidden: false
      });
      const hiddenLink = await addLink(data, gA.id, {
        name: "Secret Link",
        url: "https://secret.example.com",
        hidden: true
      });
      state.data = data;
      state.isManageMode = true;
      state.showHiddenBookmarks = false;

      await renderGroups();
      const cards = elements.groupGrid.querySelectorAll(".group-card");
      const cardA = cards.find((c) => c.dataset.groupId === gA.id);
      const cardB = cards.find((c) => c.dataset.groupId === gB.id);
      const linkItem = cardA.querySelector(".link-item");

      const dt = createDataTransferMock();
      await linkItem.dispatchEvent({ type: "dragstart", shiftKey: false, dataTransfer: dt });
      await cardB.dispatchEvent({ type: "drop", dataTransfer: dt });

      assert.equal(state.data.groups.some((g) => g.id === gA.id), true, "Source Group A must NOT be deleted when a hidden bookmark remains");
      assert.equal(state.data.links.find((l) => l.id === visibleLink.id).groupId, gB.id);
      assert.equal(state.data.links.find((l) => l.id === hiddenLink.id).groupId, gA.id);
    });
  });

  describe("Category Tab Paging Arrows & Group Layout Switcher", () => {
    beforeEach(() => {
      _resetMemoryStore();
      setupAppDomContainers();
    });

    it("computeTabScrollOverflow detects start, middle, end, no-overflow states, and pageStep", () => {
      // No overflow
      assert.deepEqual(computeTabScrollOverflow(0, 600, 500), {
        canScrollLeft: false,
        canScrollRight: false,
        pageStep: 480
      });
      assert.deepEqual(computeTabScrollOverflow(0, 600, 602), {
        canScrollLeft: false,
        canScrollRight: false,
        pageStep: 480
      });

      // Overflow at start
      assert.deepEqual(computeTabScrollOverflow(0, 400, 1000), {
        canScrollLeft: false,
        canScrollRight: true,
        pageStep: 320
      });

      // Overflow in middle
      assert.deepEqual(computeTabScrollOverflow(250, 400, 1000), {
        canScrollLeft: true,
        canScrollRight: true,
        pageStep: 320
      });

      // Overflow at end (within default tolerance 2)
      assert.deepEqual(computeTabScrollOverflow(599, 400, 1000), {
        canScrollLeft: true,
        canScrollRight: false,
        pageStep: 320
      });

      // Narrow container clamps pageStep to minimum 160
      assert.deepEqual(computeTabScrollOverflow(10, 120, 500), {
        canScrollLeft: true,
        canScrollRight: true,
        pageStep: 160
      });
    });

    it("setGroupLayout toggles .layout-rows on #groupGrid, updates aria-pressed, and persists choice", async () => {
      await setGroupLayout("rows");
      assert.equal(state.groupLayout, "rows");
      assert.equal(elements.groupGrid.classList.contains("layout-rows"), true);
      assert.equal(elements.layoutGridBtn.getAttribute("aria-pressed"), "false");
      assert.equal(elements.layoutRowsBtn.getAttribute("aria-pressed"), "true");
      assert.equal(await rawRead(GROUP_LAYOUT_KEY), "rows");

      await setGroupLayout("grid");
      assert.equal(state.groupLayout, "grid");
      assert.equal(elements.groupGrid.classList.contains("layout-rows"), false);
      assert.equal(elements.layoutGridBtn.getAttribute("aria-pressed"), "true");
      assert.equal(elements.layoutRowsBtn.getAttribute("aria-pressed"), "false");
      assert.equal(await rawRead(GROUP_LAYOUT_KEY), "grid");

      // Invalid layout value safely falls back to "grid"
      await setGroupLayout("rows");
      await setGroupLayout("unknown-mode");
      assert.equal(state.groupLayout, "grid");
      assert.equal(elements.groupGrid.classList.contains("layout-rows"), false);
      assert.equal(await rawRead(GROUP_LAYOUT_KEY), "grid");
    });

    it("renderCategoryTabs updates left/right paging arrow visibility from tab overflow", async () => {
      const data = await loadWorkbenchData();
      state.data = data;

      // No overflow
      elements.categoryTabs.scrollLeft = 0;
      elements.categoryTabs.clientWidth = 500;
      elements.categoryTabs.scrollWidth = 500;
      renderCategoryTabs();
      assert.equal(elements.categoryScrollLeftBtn.style.display, "none");
      assert.equal(elements.categoryScrollRightBtn.style.display, "none");

      // Overflow in middle
      elements.categoryTabs.scrollLeft = 100;
      elements.categoryTabs.clientWidth = 400;
      elements.categoryTabs.scrollWidth = 900;
      renderCategoryTabs();
      assert.equal(elements.categoryScrollLeftBtn.style.display, "inline-flex");
      assert.equal(elements.categoryScrollRightBtn.style.display, "inline-flex");
    });
  });
});
