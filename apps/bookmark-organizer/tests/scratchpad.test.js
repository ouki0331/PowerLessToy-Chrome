import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  SCRATCHPAD_KEY,
  MAX_SCRATCHPAD_SLOTS,
  DEFAULT_SCRATCHPAD,
  TODO_MESSAGE_TYPES,
  _resetMemoryTodoStore,
  normalizeScratchpad,
  formatJsonText,
  loadScratchpad,
  saveScratchpad,
  appendScratchpadNote,
  parseTodoCommand
} from "../src/todo/todo-store.js";
import { triggerTodoDrawerOnTab } from "../src/background/index.js";
import { t, setLanguage } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

describe("Peer-Level Scratchpad (Temporary Text Relay)", () => {
  beforeEach(() => {
    _resetMemoryTodoStore();
    delete globalThis.chrome;
  });

  describe("normalizeScratchpad & formatJsonText", () => {
    it("normalizes missing/malformed scratchpad state and enforces 1..8 slots", () => {
      const def = normalizeScratchpad(null);
      assert.equal(def.activeSlotId, "slot_1");
      assert.equal(def.mono, false);
      assert.equal(def.slots.length, 3);
      assert.deepEqual(def.slots[0], { id: "slot_1", title: "#1", content: "", updatedAt: 0 });

      // Empty slots array falls back to 3 default slots
      const emptySlots = normalizeScratchpad({ activeSlotId: "missing", mono: 1, slots: [] });
      assert.equal(emptySlots.slots.length, 3);
      assert.equal(emptySlots.activeSlotId, "slot_1");
      assert.equal(emptySlots.mono, true);

      // Enforces MAX_SCRATCHPAD_SLOTS (8) and deduplicates IDs
      const manySlots = Array.from({ length: 12 }, (_, idx) => ({
        id: idx === 1 ? "s_0" : `s_${idx}`,
        title: `  Slot ${idx}  `,
        content: `content ${idx}`,
        updatedAt: idx * 10
      }));
      const capped = normalizeScratchpad({ activeSlotId: "s_5", slots: manySlots });
      assert.equal(capped.slots.length, MAX_SCRATCHPAD_SLOTS);
      assert.equal(capped.activeSlotId, "s_5");
      assert.equal(capped.slots[0].title, "Slot 0");
    });

    it("formats valid JSON with 2-space indent and rejects invalid JSON safely", () => {
      const okRes = formatJsonText('{"b":2,"a":[1,true]}');
      assert.equal(okRes.ok, true);
      assert.equal(okRes.formatted, '{\n  "b": 2,\n  "a": [\n    1,\n    true\n  ]\n}');

      const emptyRes = formatJsonText("   ");
      assert.equal(emptyRes.ok, false);

      const badRes = formatJsonText("{bad json");
      assert.equal(badRes.ok, false);
      assert.ok(typeof badRes.error === "string" && badRes.error.length > 0);
    });
  });

  describe("Scratchpad Storage Lifecycle & Isolation", () => {
    it("loads, saves, and appends notes to active slot in chrome.storage.local", async () => {
      const storageState = {};
      globalThis.chrome = {
        storage: {
          local: {
            get: async (key) => ({ [key]: storageState[key] }),
            set: async (obj) => Object.assign(storageState, obj)
          }
        }
      };

      const initial = await loadScratchpad();
      assert.deepEqual(initial, DEFAULT_SCRATCHPAD);

      assert.equal(await appendScratchpadNote("   "), null);

      const afterFirst = await appendScratchpadNote("hello world", 1000);
      assert.equal(afterFirst.slots[0].content, "hello world");
      assert.equal(afterFirst.slots[0].updatedAt, 1000);
      assert.ok(storageState[SCRATCHPAD_KEY]);

      const afterSecond = await appendScratchpadNote("second line", 2000);
      assert.equal(afterSecond.slots[0].content, "hello world\nsecond line");
      assert.equal(afterSecond.slots[0].updatedAt, 2000);

      // Switch active slot to slot_2 and save
      const switched = await saveScratchpad({ ...afterSecond, activeSlotId: "slot_2" });
      assert.equal(switched.activeSlotId, "slot_2");

      const afterSlot2 = await appendScratchpadNote("in slot 2", 3000);
      assert.equal(afterSlot2.slots[1].content, "in slot 2");
      assert.equal(afterSlot2.slots[0].content, "hello world\nsecond line");
    });

    it("keeps bookmark import-export and IndexedDB completely isolated from SCRATCHPAD_KEY", () => {
      const importExportSrc = fs.readFileSync(path.join(appDir, "src/newtab/import-export.js"), "utf8");
      const dbSrc = fs.readFileSync(path.join(appDir, "src/newtab/db.js"), "utf8");
      assert.equal(importExportSrc.includes(SCRATCHPAD_KEY), false);
      assert.equal(dbSrc.includes(SCRATCHPAD_KEY), false);
    });
  });

  describe("parseTodoCommand for Scratchpad", () => {
    it("parses note, notes, note <text>, and n <text>", () => {
      assert.deepEqual(parseTodoCommand("note"), {
        isTodoCommand: true,
        action: "openNotes",
        text: ""
      });
      assert.deepEqual(parseTodoCommand("  NOTES  "), {
        isTodoCommand: true,
        action: "openNotes",
        text: ""
      });
      assert.deepEqual(parseTodoCommand("note:   "), {
        isTodoCommand: true,
        action: "openNotes",
        text: ""
      });
      assert.deepEqual(parseTodoCommand("note hello"), {
        isTodoCommand: true,
        action: "appendNote",
        text: "hello"
      });
      assert.deepEqual(parseTodoCommand("note: API key = 123"), {
        isTodoCommand: true,
        action: "appendNote",
        text: "API key = 123"
      });
      assert.deepEqual(parseTodoCommand("n quick snippet"), {
        isTodoCommand: true,
        action: "appendNote",
        text: "quick snippet"
      });
    });

    it("does NOT hijack normal searches starting with n or note*", () => {
      for (const query of ["n", "node", "notebook", "notesapp", "netflix"]) {
        assert.deepEqual(parseTodoCommand(query), {
          isTodoCommand: false,
          action: null,
          text: "",
          focus: false
        });
      }
    });
  });

  describe("Background, New Tab & Static Checks", () => {
    it("routes OPEN_NOTES_DRAWER to active tab", async () => {
      const sent = [];
      globalThis.chrome = {
        tabs: {
          sendMessage: async (tabId, msg) => {
            sent.push({ tabId, msg });
            return { success: true };
          }
        }
      };

      const res = await triggerTodoDrawerOnTab(
        { id: 42, url: "https://example.com" },
        TODO_MESSAGE_TYPES.OPEN_NOTES
      );
      assert.equal(res.triggered, true);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].msg.type, TODO_MESSAGE_TYPES.OPEN_NOTES);
    });

    it("wires #notesDrawerBtn in newtab/index.html and exposes EN/JA i18n", () => {
      const html = fs.readFileSync(path.join(appDir, "src/newtab/index.html"), "utf8");
      const i18nJs = fs.readFileSync(path.join(appDir, "src/newtab/i18n.js"), "utf8");
      const appJs = fs.readFileSync(path.join(appDir, "src/newtab/app.js"), "utf8");
      const overlayJs = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");
      const drawerJs = fs.readFileSync(path.join(appDir, "src/content/todo-drawer.js"), "utf8");
      const storeJs = fs.readFileSync(path.join(appDir, "src/todo/todo-store.js"), "utf8");
      const bgJs = fs.readFileSync(path.join(appDir, "src/background/index.js"), "utf8");

      assert.ok(html.includes('id="notesDrawerBtn"'));
      assert.ok(appJs.includes("notesDrawerBtn"));
      assert.ok(appJs.includes("openNotes"));
      assert.ok(bgJs.includes("NOTE_APPEND"));
      assert.ok(bgJs.includes("OPEN_NOTES"));
      assert.ok(overlayJs.includes("OPEN_NOTES_DRAWER"));
      assert.ok(overlayJs.includes("NOTE_APPEND"));

      setLanguage("en");
      assert.equal(t("moreNotesDrawer"), "Scratchpad");
      setLanguage("ja");
      assert.equal(t("moreNotesDrawer"), "スクラッチパッド");
      setLanguage("en");

      for (const [name, src] of [
        ["todo-drawer.js", drawerJs],
        ["todo-store.js", storeJs],
        ["i18n.js", i18nJs],
        ["index.html", html]
      ]) {
        assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(src), false, `${name} must have zero Chinese characters`);
      }
      assert.equal(drawerJs.includes("innerHTML"), false, "todo-drawer.js must have zero innerHTML");
      assert.equal(/^\s*(import|export)\s+/m.test(drawerJs), false, "todo-drawer.js must have zero ES imports/exports");
    });
  });

  describe("todo-drawer.js Peer Dock & Scratchpad Shadow DOM Execution", () => {
    it("renders peer To-Do and Notes buttons, opens Notes mode, manages slots, formats JSON, and supports Clear + Undo", async () => {
      const drawerSrc = fs.readFileSync(path.join(appDir, "src/content/todo-drawer.js"), "utf8");
      const storageBacking = {};
      const onChangedListeners = [];
      let clipboardCopied = "";
      let innerHtmlSetCount = 0;

      function makeNode(tagName, isSvg = false) {
        const classes = new Set();
        const attrs = {};
        const listeners = {};
        const children = [];
        const styleObj = {};
        const node = {
          tagName: String(tagName || "DIV").toUpperCase(),
          isSvg,
          nodeType: 1,
          children,
          attributes: attrs,
          style: styleObj,
          classList: {
            add: (...c) => c.forEach((x) => classes.add(x)),
            remove: (...c) => c.forEach((x) => classes.delete(x)),
            toggle: (c, force) => {
              if (force === undefined) {
                if (classes.has(c)) classes.delete(c);
                else classes.add(c);
              } else if (force) classes.add(c);
              else classes.delete(c);
            },
            contains: (c) => classes.has(c)
          },
          setAttribute: (k, v) => {
            attrs[k] = String(v);
            if (k === "id") node.id = String(v);
          },
          getAttribute: (k) => attrs[k] ?? null,
          removeAttribute: (k) => {
            delete attrs[k];
          },
          addEventListener: (type, fn) => {
            listeners[type] = listeners[type] || [];
            listeners[type].push(fn);
          },
          dispatchEvent: (evt) => {
            const eventObj = { target: node, stopPropagation() {}, preventDefault() {}, ...evt };
            for (const fn of listeners[evt.type] || []) {
              fn(eventObj);
            }
          },
          appendChild: (child) => {
            children.push(child);
            return child;
          },
          replaceChildren: (...next) => {
            children.length = 0;
            children.push(...next);
          },
          attachShadow: () => {
            const sr = makeNode("SHADOW_ROOT");
            sr.activeElement = null;
            node.shadowRoot = sr;
            return sr;
          },
          focus: () => {
            if (hostNode?.shadowRoot) hostNode.shadowRoot.activeElement = node;
          },
          select: () => {},
          value: "",
          textContent: "",
          checked: false
        };
        Object.defineProperty(node, "className", {
          get: () => Array.from(classes).join(" "),
          set: (val) => {
            classes.clear();
            String(val || "")
              .split(/\s+/)
              .filter(Boolean)
              .forEach((c) => classes.add(c));
          }
        });
        Object.defineProperty(node, "innerHTML", {
          get: () => "",
          set: () => {
            innerHtmlSetCount++;
            throw new Error("innerHTML must never be used");
          }
        });
        return node;
      }

      let hostNode = null;
      const docEl = makeNode("HTML");
      const mockDocument = {
        readyState: "complete",
        documentElement: docEl,
        body: makeNode("BODY"),
        createElement: (tag) => makeNode(tag, false),
        createElementNS: (_ns, tag) => makeNode(tag, true),
        getElementById: (id) => docEl.children.find((c) => c.id === id) || null,
        addEventListener: () => {}
      };

      const mockWindow = {
        innerWidth: 1280,
        innerHeight: 800,
        location: { protocol: "https:", hostname: "example.com", href: "https://example.com" },
        addEventListener: () => {}
      };
      mockWindow.window = mockWindow;

      const context = {
        window: mockWindow,
        document: mockDocument,
        navigator: {
          language: "en-US",
          platform: "MacIntel",
          clipboard: {
            writeText: async (txt) => {
              clipboardCopied = txt;
            }
          }
        },
        chrome: {
          storage: {
            local: {
              get: async (keys) => {
                const out = {};
                const list = Array.isArray(keys) ? keys : [keys];
                for (const k of list) {
                  if (k in storageBacking) out[k] = storageBacking[k];
                }
                return out;
              },
              set: async (obj) => {
                const changes = {};
                for (const [k, v] of Object.entries(obj)) {
                  changes[k] = { oldValue: storageBacking[k], newValue: v };
                  storageBacking[k] = v;
                }
                for (const fn of onChangedListeners) {
                  fn(changes, "local");
                }
              }
            },
            onChanged: {
              addListener: (fn) => onChangedListeners.push(fn)
            }
          },
          runtime: { onMessage: { addListener: () => {} } }
        },
        setTimeout,
        clearTimeout,
        URL,
        Date,
        Math,
        console
      };

      vm.runInNewContext(drawerSrc, context);
      await new Promise((r) => setTimeout(r, 15));

      hostNode = docEl.children.find((c) => c.id === "powerless-toy-todo-host");
      assert.ok(hostNode?.shadowRoot);

      function findNodes(root, predicate, acc = []) {
        if (!root) return acc;
        if (predicate(root)) acc.push(root);
        for (const ch of root.children || []) findNodes(ch, predicate, acc);
        return acc;
      }

      // Verify peer edge dock contains BOTH peer buttons
      const [dockEl] = findNodes(hostNode.shadowRoot, (n) => n.id === "ptEdgeDock");
      const [todoBtn] = findNodes(dockEl, (n) => n.classList?.contains("pt-todo-handle"));
      const [notesBtn] = findNodes(dockEl, (n) => n.classList?.contains("pt-notes-handle"));
      assert.ok(dockEl && todoBtn && notesBtn, "Edge dock must have both peer To-Do and Notes buttons");

      // Click Notes peer button directly -> opens in Scratchpad mode
      notesBtn.dispatchEvent({ type: "click" });
      assert.equal(mockWindow.__POWERLESS_TOY_TODO_DRAWER__.isOpen(), true);
      const [titleEl] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-drawer-title"));
      assert.equal(titleEl.textContent, "Scratchpad");

      // Type invalid JSON and test JSON button preserves text and shows error
      const [textarea] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-textarea"));
      const [jsonBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-json-btn"));
      const [statusEl] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-status"));
      const [statsEl] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-stats"));

      textarea.value = "{bad";
      textarea.dispatchEvent({ type: "input" });
      assert.equal(statsEl.textContent, "1 lines · 4 chars");
      jsonBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(textarea.value, "{bad", "Invalid JSON must never destroy text");
      assert.equal(statusEl.textContent, "Invalid JSON");

      // Valid JSON pretty-prints and updates dot indicator
      textarea.value = '{"hello":"world"}';
      textarea.dispatchEvent({ type: "input" });
      jsonBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(textarea.value, '{\n  "hello": "world"\n}');
      assert.equal(storageBacking[SCRATCHPAD_KEY].slots[0].content, '{\n  "hello": "world"\n}');

      const [dotEl] = findNodes(notesBtn, (n) => n.classList?.contains("pt-notes-handle-dot"));
      assert.equal(dotEl.style.display, "block");

      // Copy button copies slot text
      const [copyBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-copy-btn"));
      copyBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(clipboardCopied, '{\n  "hello": "world"\n}');

      // Mono toggle persists
      const [monoBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-mono-btn"));
      monoBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(storageBacking[SCRATCHPAD_KEY].mono, true);
      assert.equal(textarea.classList.contains("is-mono"), true);

      // Clear + Undo restores text
      const [clearBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-clear-btn"));
      const [undoBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-notes-undo-btn"));
      clearBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(textarea.value, "");
      assert.equal(undoBtn.style.display, "inline-flex");

      undoBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(textarea.value, '{\n  "hello": "world"\n}');

      // Add a 4th slot and switch between slots
      const [addSlotBtn] = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-slot-add-btn"));
      addSlotBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(storageBacking[SCRATCHPAD_KEY].slots.length, 4);
      assert.equal(textarea.value, "");

      const slotPills = findNodes(hostNode.shadowRoot, (n) => n.classList?.contains("pt-slot-pill"));
      assert.equal(slotPills.length, 4);
      slotPills[0].dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(textarea.value, '{\n  "hello": "world"\n}');

      // Switch to To-Do mode via open()
      mockWindow.__POWERLESS_TOY_TODO_DRAWER__.open();
      assert.equal(titleEl.textContent, "To-Do");

      // Re-open Notes directly via openNotes()
      mockWindow.__POWERLESS_TOY_TODO_DRAWER__.openNotes();
      assert.equal(titleEl.textContent, "Scratchpad");

      assert.equal(innerHtmlSetCount, 0);
    });
  });
});
