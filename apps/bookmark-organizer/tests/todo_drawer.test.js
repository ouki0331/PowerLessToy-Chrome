import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  TODO_ITEMS_KEY,
  TODO_SETTINGS_KEY,
  TODO_MESSAGE_TYPES,
  DEFAULT_TODO_SETTINGS,
  _resetMemoryTodoStore,
  parseTodoCommand,
  computeSnapPosition,
  isHostDisabled,
  formatTodoLogTime,
  buildTodoActivityLog,
  loadTodos,
  saveTodos,
  addTodo,
  toggleTodo,
  toggleFocusTodo,
  updateTodoText,
  deleteTodo,
  clearCompletedTodos,
  loadTodoSettings,
  saveTodoSettings
} from "../src/todo/todo-store.js";
import { triggerTodoDrawerOnTab, handleToggleTodoDrawerCommand } from "../src/background/index.js";
import { t, setLanguage } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const SIMPLIFIED_CHINESE_MARKERS =
  /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

describe("Floating Snap-to-Edge To-Do Drawer & Terminal Quick-Add", () => {
  beforeEach(() => {
    _resetMemoryTodoStore();
    delete globalThis.chrome;
  });

  describe("parseTodoCommand", () => {
    it("parses empty todo commands as open action", () => {
      assert.deepEqual(parseTodoCommand("todo"), {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("  TODO  "), {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("todo:   "), {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("todo !"), {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      });
    });

    it("parses todo <task> and t <task> with optional ! Focus prefix", () => {
      assert.deepEqual(parseTodoCommand("todo Review PR #42"), {
        isTodoCommand: true,
        action: "add",
        text: "Review PR #42",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("todo: Buy coffee beans"), {
        isTodoCommand: true,
        action: "add",
        text: "Buy coffee beans",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("t ship release"), {
        isTodoCommand: true,
        action: "add",
        text: "ship release",
        focus: false
      });
      assert.deepEqual(parseTodoCommand("t !Fix prod alert"), {
        isTodoCommand: true,
        action: "add",
        text: "Fix prod alert",
        focus: true
      });
      assert.deepEqual(parseTodoCommand("todo !  Prepare demo"), {
        isTodoCommand: true,
        action: "add",
        text: "Prepare demo",
        focus: true
      });
    });

    it("does NOT hijack normal bookmark searches", () => {
      for (const query of ["", "t", "test", "twitter", "todos", "token", null, undefined]) {
        assert.deepEqual(parseTodoCommand(query), {
          isTodoCommand: false,
          action: null,
          text: "",
          focus: false
        });
      }
    });
  });

  describe("computeSnapPosition", () => {
    it("snaps to nearest of 4 edges and clamps offsetRatio", () => {
      assert.deepEqual(computeSnapPosition(980, 400, 1000, 800), {
        edge: "right",
        offsetRatio: 0.5
      });
      assert.deepEqual(computeSnapPosition(15, 200, 1000, 800), {
        edge: "left",
        offsetRatio: 0.25
      });
      assert.deepEqual(computeSnapPosition(500, 12, 1000, 800), {
        edge: "top",
        offsetRatio: 0.5
      });
      assert.deepEqual(computeSnapPosition(300, 790, 1000, 800), {
        edge: "bottom",
        offsetRatio: 0.3
      });
    });

    it("clamps offsetRatio at extremes and handles invalid viewport sizes", () => {
      assert.deepEqual(computeSnapPosition(995, 2, 1000, 800), {
        edge: "top",
        offsetRatio: 0.94
      });
      assert.deepEqual(computeSnapPosition(5, 799, 1000, 800), {
        edge: "bottom",
        offsetRatio: 0.06
      });
      assert.deepEqual(computeSnapPosition(100, 100, 0, 0), {
        edge: DEFAULT_TODO_SETTINGS.edge,
        offsetRatio: DEFAULT_TODO_SETTINGS.offsetRatio
      });
    });
  });

  describe("isHostDisabled & formatTodoLogTime", () => {
    it("checks disabled hosts case-insensitively", () => {
      const settings = { disabledHosts: ["YouTube.com", "news.ycombinator.com"] };
      assert.equal(isHostDisabled(settings, "youtube.com"), true);
      assert.equal(isHostDisabled(settings, "NEWS.YCOMBINATOR.COM"), true);
      assert.equal(isHostDisabled(settings, "github.com"), false);
      assert.equal(isHostDisabled(settings, ""), false);
      assert.equal(isHostDisabled(null, "github.com"), false);
    });

    it("formats timestamps cleanly in EN and JA without Chinese markers", () => {
      const now = new Date(2026, 4, 15, 16, 30, 0).getTime();
      const todayTs = new Date(2026, 4, 15, 9, 5, 0).getTime();
      const yesterdayTs = new Date(2026, 4, 14, 21, 45, 0).getTime();
      const olderTs = new Date(2026, 4, 2, 8, 12, 0).getTime();

      assert.equal(formatTodoLogTime(todayTs, "en", now), "Today 09:05");
      assert.equal(formatTodoLogTime(todayTs, "ja", now), "今日 09:05");
      assert.equal(formatTodoLogTime(yesterdayTs, "en", now), "Yesterday 21:45");
      assert.equal(formatTodoLogTime(yesterdayTs, "ja", now), "昨日 21:45");
      assert.equal(formatTodoLogTime(olderTs, "en", now), "05/02 08:12");
      assert.equal(formatTodoLogTime(null, "en", now), "");

      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(formatTodoLogTime(todayTs, "ja", now)), false);
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(formatTodoLogTime(yesterdayTs, "ja", now)), false);
    });
  });

  describe("Storage CRUD, Timestamps & Isolation", () => {
    it("performs full CRUD lifecycle with createdAt/completedAt timestamps and activity log", async () => {
      const empty = await loadTodos();
      assert.deepEqual(empty, []);

      assert.equal(await addTodo({ text: "   " }), null);

      const first = await addTodo({
        text: "Write unit tests",
        focus: true,
        sourceUrl: "https://example.com/pr/1",
        sourceTitle: "PR #1"
      });
      assert.ok(first.id);
      assert.equal(first.text, "Write unit tests");
      assert.equal(first.focus, true);
      assert.equal(first.done, false);
      assert.equal(first.completedAt, null);
      assert.equal(typeof first.createdAt, "number");
      assert.equal(first.sourceUrl, "https://example.com/pr/1");

      const second = await addTodo("Buy groceries");
      assert.equal(second.text, "Buy groceries");
      assert.equal(second.focus, false);

      let list = await loadTodos();
      assert.equal(list.length, 2);
      assert.equal(list[0].id, second.id);

      const toggledDone = await toggleTodo(first.id);
      assert.equal(toggledDone.done, true);
      assert.equal(typeof toggledDone.completedAt, "number");

      const log = buildTodoActivityLog(await loadTodos());
      assert.equal(log.length, 3);
      assert.equal(log[0].type, "completed");
      assert.equal(log[0].todoId, first.id);

      const toggledBack = await toggleTodo(first.id);
      assert.equal(toggledBack.done, false);
      assert.equal(toggledBack.completedAt, null);

      const toggledFocus = await toggleFocusTodo(second.id);
      assert.equal(toggledFocus.focus, true);

      const renamed = await updateTodoText(second.id, "  Buy oat milk  ");
      assert.equal(renamed.text, "Buy oat milk");
      assert.equal(await updateTodoText(second.id, "   "), null);

      await toggleTodo(second.id);
      const cleared = await clearCompletedTodos();
      assert.equal(cleared.removedCount, 1);
      assert.equal(cleared.items.length, 1);

      const deleted = await deleteTodo(first.id);
      assert.equal(deleted, true);
      assert.equal(await deleteTodo("missing-id"), false);
      assert.deepEqual(await loadTodos(), []);
    });

    it("persists and normalizes todo settings in chrome.storage.local", async () => {
      const storageState = {};
      globalThis.chrome = {
        storage: {
          local: {
            get: async (key) => ({ [key]: storageState[key] }),
            set: async (obj) => Object.assign(storageState, obj)
          }
        }
      };

      const initial = await loadTodoSettings();
      assert.deepEqual(initial, DEFAULT_TODO_SETTINGS);

      const saved = await saveTodoSettings({
        edge: "bottom",
        offsetRatio: 1.5,
        pinned: true,
        hoverOpen: false,
        disabledHosts: [" Example.com ", "example.com"]
      });
      assert.equal(saved.edge, "bottom");
      assert.equal(saved.offsetRatio, 0.94);
      assert.equal(saved.pinned, true);
      assert.equal(saved.hoverOpen, false);
      assert.deepEqual(saved.disabledHosts, ["example.com"]);
      assert.ok(storageState[TODO_SETTINGS_KEY]);

      await saveTodos([{ text: "Isolated task" }]);
      assert.ok(Array.isArray(storageState[TODO_ITEMS_KEY]));
      assert.equal(storageState[TODO_ITEMS_KEY][0].text, "Isolated task");
    });

    it("keeps bookmark import-export and IndexedDB completely isolated from To-Do keys", () => {
      const importExportSrc = fs.readFileSync(
        path.join(appDir, "src/newtab/import-export.js"),
        "utf8"
      );
      const dbSrc = fs.readFileSync(path.join(appDir, "src/newtab/db.js"), "utf8");
      assert.equal(importExportSrc.includes(TODO_ITEMS_KEY), false);
      assert.equal(importExportSrc.includes(TODO_SETTINGS_KEY), false);
      assert.equal(dbSrc.includes(TODO_ITEMS_KEY), false);
      assert.equal(dbSrc.includes(TODO_SETTINGS_KEY), false);
    });
  });

  describe("Background Command & Messaging Integration", () => {
    it("routes toggle-todo-drawer and skips restricted URLs", async () => {
      const sent = [];
      const injected = [];
      globalThis.chrome = {
        tabs: {
          query: async () => [{ id: 10, url: "chrome://extensions" }],
          sendMessage: async (tabId, msg) => {
            sent.push({ tabId, msg });
            if (sent.length === 1) throw new Error("No listener");
            return { success: true };
          }
        },
        scripting: {
          executeScript: async (opts) => injected.push(opts)
        }
      };

      const restrictedRes = await handleToggleTodoDrawerCommand();
      assert.equal(restrictedRes.triggered, false);
      assert.equal(restrictedRes.reason, "restricted");
      assert.equal(injected.length, 0);

      const webRes = await triggerTodoDrawerOnTab(
        { id: 22, url: "https://example.com/docs" },
        TODO_MESSAGE_TYPES.TOGGLE_DRAWER
      );
      assert.equal(webRes.triggered, true);
      assert.equal(injected.length, 1);
      assert.deepEqual(injected[0].files, ["src/content/todo-drawer.js"]);
      assert.equal(sent[1].tabId, 22);
      assert.equal(sent[1].msg.type, TODO_MESSAGE_TYPES.TOGGLE_DRAWER);
    });
  });

  describe("Manifest, New Tab Wiring, Zero innerHTML, Zero ES Imports & EN/JA Only", () => {
    it("registers content script and Alt+Shift+T command in manifest.base.json and manifest.json", () => {
      for (const file of ["manifest.base.json", "manifest.json"]) {
        const manifest = JSON.parse(fs.readFileSync(path.join(appDir, file), "utf8"));
        assert.ok(manifest.commands["toggle-todo-drawer"], `${file} missing toggle-todo-drawer`);
        assert.equal(manifest.commands["toggle-todo-drawer"].suggested_key.default, "Alt+Shift+T");
        assert.equal(manifest.commands["toggle-todo-drawer"].suggested_key.mac, "Alt+Shift+T");
        assert.ok(
          manifest.content_scripts[0].js.includes("src/content/todo-drawer.js"),
          `${file} missing src/content/todo-drawer.js in content_scripts`
        );
      }
    });

    it("loads todo-drawer.js externally in newtab/index.html and exposes EN/JA i18n", () => {
      const html = fs.readFileSync(path.join(appDir, "src/newtab/index.html"), "utf8");
      assert.ok(html.includes('src="../content/todo-drawer.js"'));
      assert.ok(html.includes('id="todoDrawerBtn"'));

      setLanguage("en");
      assert.equal(t("moreTodoDrawer"), "To-Do Drawer");
      setLanguage("ja");
      assert.equal(t("moreTodoDrawer"), "To-Do ドロワー");
      setLanguage("en");
    });

    it("verifies todo-drawer.js has ZERO innerHTML, ZERO ES imports/exports, and ZERO Chinese characters", () => {
      const drawerSrc = fs.readFileSync(path.join(appDir, "src/content/todo-drawer.js"), "utf8");
      const storeSrc = fs.readFileSync(path.join(appDir, "src/todo/todo-store.js"), "utf8");

      assert.equal(drawerSrc.includes("innerHTML"), false, "todo-drawer.js must never use innerHTML");
      assert.equal(/^\s*(import|export)\s+/m.test(drawerSrc), false, "todo-drawer.js must have zero ES import/export");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(drawerSrc), false, "todo-drawer.js must have zero Chinese characters");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(storeSrc), false, "todo-store.js must have zero Chinese characters");
    });
  });

  describe("todo-drawer.js Shadow DOM Execution in node:vm", () => {
    it("mounts Shadow DOM, opens drawer, adds task, toggles done/focus, and switches to Log tab with zero innerHTML", async () => {
      const drawerSrc = fs.readFileSync(path.join(appDir, "src/content/todo-drawer.js"), "utf8");
      const storageBacking = {};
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
            node.shadowRoot = sr;
            return sr;
          },
          focus: () => {},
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
            throw new Error("innerHTML must never be used in todo-drawer.js");
          }
        });
        return node;
      }

      const docListeners = {};
      const bodyEl = makeNode("BODY");
      const docEl = makeNode("HTML");
      const mockDocument = {
        readyState: "complete",
        documentElement: docEl,
        body: bodyEl,
        createElement: (tag) => makeNode(tag, false),
        createElementNS: (_ns, tag) => makeNode(tag, true),
        getElementById: (id) => docEl.children.find((c) => c.id === id) || null,
        addEventListener: (type, fn) => {
          docListeners[type] = docListeners[type] || [];
          docListeners[type].push(fn);
        }
      };

      const mockWindow = {
        innerWidth: 1280,
        innerHeight: 800,
        location: { protocol: "https:", hostname: "example.com", href: "https://example.com/app" },
        addEventListener: () => {}
      };
      mockWindow.window = mockWindow;

      const context = {
        window: mockWindow,
        document: mockDocument,
        navigator: { language: "en-US", platform: "MacIntel" },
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
              set: async (obj) => Object.assign(storageBacking, obj)
            },
            onChanged: { addListener: () => {} }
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
      // Allow init() microtasks to flush
      await new Promise((r) => setTimeout(r, 10));

      assert.ok(mockWindow.__POWERLESS_TOY_TODO_DRAWER__);
      const host = docEl.children.find((c) => c.id === "powerless-toy-todo-host");
      assert.ok(host, "Host element must be mounted");
      assert.ok(host.shadowRoot, "Shadow root must be attached");

      // Open drawer via exposed API
      mockWindow.__POWERLESS_TOY_TODO_DRAWER__.open();
      assert.equal(mockWindow.__POWERLESS_TOY_TODO_DRAWER__.isOpen(), true);

      // Find composer input and add button inside shadow tree
      function findNodes(root, predicate, acc = []) {
        if (!root) return acc;
        if (predicate(root)) acc.push(root);
        for (const ch of root.children || []) findNodes(ch, predicate, acc);
        return acc;
      }

      const [inputEl] = findNodes(host.shadowRoot, (n) => n.classList?.contains("pt-composer-input"));
      const [addBtn] = findNodes(host.shadowRoot, (n) => n.classList?.contains("pt-add-btn"));
      assert.ok(inputEl && addBtn);

      inputEl.value = "!Ship To-Do drawer";
      addBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));

      assert.equal(storageBacking[TODO_ITEMS_KEY]?.length, 1);
      assert.equal(storageBacking[TODO_ITEMS_KEY][0].text, "Ship To-Do drawer");
      assert.equal(storageBacking[TODO_ITEMS_KEY][0].focus, true);

      // Toggle done
      const [checkbox] = findNodes(host.shadowRoot, (n) => n.classList?.contains("pt-checkbox"));
      assert.ok(checkbox);
      checkbox.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(storageBacking[TODO_ITEMS_KEY][0].done, true);
      assert.equal(typeof storageBacking[TODO_ITEMS_KEY][0].completedAt, "number");

      // Switch to Log tab
      const tabBtns = findNodes(host.shadowRoot, (n) => n.classList?.contains("pt-tab-btn"));
      assert.equal(tabBtns.length, 2);
      tabBtns[1].dispatchEvent({ type: "click" });
      const logRows = findNodes(host.shadowRoot, (n) => n.classList?.contains("pt-log-row"));
      assert.equal(logRows.length, 2);

      // Close drawer
      mockWindow.__POWERLESS_TOY_TODO_DRAWER__.close();
      assert.equal(mockWindow.__POWERLESS_TOY_TODO_DRAWER__.isOpen(), false);
      assert.equal(innerHtmlSetCount, 0);
    });
  });
});
