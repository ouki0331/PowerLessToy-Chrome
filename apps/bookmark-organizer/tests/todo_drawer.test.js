import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

import {
  TODO_ITEMS_KEY,
  TODO_SETTINGS_KEY,
  TODO_TIMER_KEY,
  TODO_FOCUS_LOG_KEY,
  TODO_MESSAGE_TYPES,
  DEFAULT_TODO_SETTINGS,
  DEFAULT_TODO_TIMER,
  _resetMemoryTodoStore,
  parseTodoCommand,
  computeSnapPosition,
  isHostDisabled,
  formatTodoLogTime,
  normalizeTodoTimer,
  getTimerRemainingMs,
  formatTimerBadge,
  formatTimerClock,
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
  saveTodoSettings,
  loadTodoTimer,
  saveTodoTimer,
  startTodoTimer,
  pauseTodoTimer,
  resumeTodoTimer,
  resetTodoTimer,
  completeTodoTimer,
  loadFocusLogs,
  appendFocusLog,
  clearFocusLogs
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
      for (const query of ["", "t", "test", "twitter", "todos", "token", "focused", "focusing", null, undefined]) {
        assert.deepEqual(parseTodoCommand(query), {
          isTodoCommand: false,
          action: null,
          text: "",
          focus: false
        });
      }
    });

    it("parses focus, focus <minutes>, and focus <minutes> <task>", () => {
      assert.deepEqual(parseTodoCommand("focus"), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 25,
        text: ""
      });
      assert.deepEqual(parseTodoCommand("  FOCUS  "), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 25,
        text: ""
      });
      assert.deepEqual(parseTodoCommand("focus 15"), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 15,
        text: ""
      });
      assert.deepEqual(parseTodoCommand("focus 45 Ship release"), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 45,
        text: "Ship release"
      });
      assert.deepEqual(parseTodoCommand("focus: 30 Deep work"), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 30,
        text: "Deep work"
      });
      assert.deepEqual(parseTodoCommand("focus Write docs"), {
        isTodoCommand: true,
        action: "focus",
        durationMin: 25,
        text: "Write docs"
      });
    });
  });

  describe("Focus Timer Helpers, Lifecycle & Log Deduplication", () => {
    it("formats timer badge, clock, remainingMs, and normalizes invalid state", () => {
      assert.equal(formatTimerBadge(25 * 60 * 1000), "25m");
      assert.equal(formatTimerBadge(24 * 60 * 1000 + 1000), "25m");
      assert.equal(formatTimerBadge(24 * 60 * 1000), "24m");
      assert.equal(formatTimerBadge(60 * 1000), "1m");
      assert.equal(formatTimerBadge(45 * 1000), "00:45");
      assert.equal(formatTimerBadge(0), "00:00");

      assert.equal(formatTimerClock(25 * 60 * 1000), "25:00");
      assert.equal(formatTimerClock(60 * 1000), "01:00");
      assert.equal(formatTimerClock(45 * 1000), "00:45");
      assert.equal(formatTimerClock(0), "00:00");

      const running = normalizeTodoTimer({
        status: "running",
        durationMin: 25,
        remainingMs: 25 * 60 * 1000,
        endAt: 1000 + 120000
      });
      assert.equal(getTimerRemainingMs(running, 1000 + 30000), 90000);
      assert.equal(getTimerRemainingMs(running, 1000 + 200000), 0);

      // Running without valid endAt falls back to idle
      const brokenRunning = normalizeTodoTimer({ status: "running", durationMin: 15, endAt: null });
      assert.equal(brokenRunning.status, "idle");
      assert.equal(brokenRunning.durationMin, 15);
      assert.equal(brokenRunning.endAt, null);
    });

    it("supports start, pause, resume, reset, complete, and deduplicates focus logs by sessionId", async () => {
      const initial = await loadTodoTimer();
      assert.deepEqual(initial, DEFAULT_TODO_TIMER);

      const started = await startTodoTimer({ durationMin: 15, taskId: "t1", taskText: "Review PR" }, 10000);
      assert.equal(started.status, "running");
      assert.equal(started.durationMin, 15);
      assert.equal(started.remainingMs, 15 * 60 * 1000);
      assert.equal(started.endAt, 10000 + 15 * 60 * 1000);
      assert.equal(started.taskId, "t1");
      assert.equal(started.taskText, "Review PR");
      assert.ok(started.sessionId);

      const paused = await pauseTodoTimer(10000 + 5 * 60 * 1000);
      assert.equal(paused.status, "paused");
      assert.equal(paused.remainingMs, 10 * 60 * 1000);
      assert.equal(paused.endAt, null);

      const resumed = await resumeTodoTimer(10000 + 6 * 60 * 1000);
      assert.equal(resumed.status, "running");
      assert.equal(resumed.endAt, 10000 + 6 * 60 * 1000 + 10 * 60 * 1000);

      const reset = await resetTodoTimer(45);
      assert.equal(reset.status, "idle");
      assert.equal(reset.durationMin, 45);
      assert.equal(reset.remainingMs, 45 * 60 * 1000);
      assert.equal(reset.sessionId, null);

      const secondStart = await startTodoTimer({ durationMin: 25, taskText: "Deep Work" }, 50000);
      const completed = await completeTodoTimer(50000 + 25 * 60 * 1000);
      assert.equal(completed.status, "completed");
      assert.equal(completed.remainingMs, 0);

      // Calling completeTodoTimer again or appendFocusLog with same sessionId must NOT duplicate
      await completeTodoTimer(50000 + 25 * 60 * 1000 + 500);
      await appendFocusLog({
        sessionId: secondStart.sessionId,
        taskId: null,
        text: "Deep Work",
        durationMin: 25,
        timestamp: 50000 + 25 * 60 * 1000
      });

      const logs = await loadFocusLogs();
      assert.equal(logs.length, 1);
      assert.equal(logs[0].sessionId, secondStart.sessionId);
      assert.equal(logs[0].durationMin, 25);

      const savedSound = await saveTodoTimer({ soundEnabled: false });
      assert.equal(savedSound.soundEnabled, false);

      // buildTodoActivityLog merges focused entries descending and deduplicates sessionId
      const activity = buildTodoActivityLog(
        [{ id: "todo_1", text: "Task A", done: true, createdAt: 1000, completedAt: 3000 }],
        [
          { sessionId: "s1", text: "Deep Work", durationMin: 25, timestamp: 2000 },
          { sessionId: "s1", text: "Deep Work", durationMin: 25, timestamp: 2000 }
        ]
      );
      assert.equal(activity.length, 3);
      assert.equal(activity[0].type, "completed");
      assert.equal(activity[1].type, "focused");
      assert.equal(activity[1].durationMin, 25);
      assert.equal(activity[1].timestamp, 2000);
      assert.equal(activity[2].type, "created");

      await clearFocusLogs();
      assert.deepEqual(await loadFocusLogs(), []);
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
      const overlaySrc = fs.readFileSync(path.join(appDir, "src/content/overlay.js"), "utf8");
      const bgSrc = fs.readFileSync(path.join(appDir, "src/background/index.js"), "utf8");
      const overlayStringsMatch = overlaySrc.match(/const STRINGS = \{[\s\S]*?\n  \};/);

      assert.equal(drawerSrc.includes("innerHTML"), false, "todo-drawer.js must never use innerHTML");
      assert.equal(/^\s*(import|export)\s+/m.test(drawerSrc), false, "todo-drawer.js must have zero ES import/export");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(drawerSrc), false, "todo-drawer.js must have zero Chinese characters");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(storeSrc), false, "todo-store.js must have zero Chinese characters");
      assert.ok(overlayStringsMatch, "overlay.js must define STRINGS");
      assert.equal(SIMPLIFIED_CHINESE_MARKERS.test(overlayStringsMatch[0]), false, "overlay.js STRINGS must have zero Chinese characters");
      assert.equal(TODO_MESSAGE_TYPES.START_TIMER, "TODO_TIMER_START");
      assert.ok(bgSrc.includes("TODO_MESSAGE_TYPES.START_TIMER"), "background/index.js must handle START_TIMER");
      assert.ok(overlaySrc.includes("TODO_TIMER_START"), "overlay.js must send TODO_TIMER_START");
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

    it("renders Focus Timer bar, runs 1s interval only while running, and deduplicates completion across tabs", async () => {
      const drawerSrc = fs.readFileSync(path.join(appDir, "src/content/todo-drawer.js"), "utf8");
      const storageBacking = {};
      const onChangedListeners = [];
      let innerHtmlSetCount = 0;

      function createTabEnv(hidden = false) {
        let nextIntervalId = 1;
        const activeIntervals = new Map();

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
              throw new Error("innerHTML must never be used");
            }
          });
          return node;
        }

        const docEl = makeNode("HTML");
        const mockDocument = {
          readyState: "complete",
          hidden,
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
          setInterval: (fn) => {
            const id = nextIntervalId++;
            activeIntervals.set(id, fn);
            return id;
          },
          clearInterval: (id) => {
            activeIntervals.delete(id);
          },
          URL,
          Date,
          Math,
          console
        };

        vm.runInNewContext(drawerSrc, context);
        return { docEl, mockWindow, activeIntervals };
      }

      function findNodes(root, predicate, acc = []) {
        if (!root) return acc;
        if (predicate(root)) acc.push(root);
        for (const ch of root.children || []) findNodes(ch, predicate, acc);
        return acc;
      }

      const tab1 = createTabEnv(false);
      const tab2 = createTabEnv(true);
      await new Promise((r) => setTimeout(r, 15));

      // Idle state must NOT run any 1s interval
      assert.equal(tab1.activeIntervals.size, 0);
      assert.equal(tab2.activeIntervals.size, 0);

      tab1.mockWindow.__POWERLESS_TOY_TODO_DRAWER__.open();
      const host1 = tab1.docEl.children.find((c) => c.id === "powerless-toy-todo-host");

      // Add a task and click its Play/Timer button
      const [inputEl] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-composer-input"));
      const [addBtn] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-add-btn"));
      inputEl.value = "Finish focus timer";
      addBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 15));

      const [taskTimerBtn] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-task-timer-btn"));
      assert.ok(taskTimerBtn, "Task row must render a Play/Timer button");
      taskTimerBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 15));

      assert.equal(storageBacking[TODO_TIMER_KEY].status, "running");
      assert.equal(storageBacking[TODO_TIMER_KEY].taskText, "Finish focus timer");
      assert.equal(tab1.activeIntervals.size, 1, "1s interval runs while timer is running");
      assert.equal(tab2.activeIntervals.size, 1, "Tab 2 synced and started interval");

      const [handle1] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-todo-handle"));
      const [handleTimer1] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-todo-handle-timer"));
      assert.equal(handle1.classList.contains("is-timer-running"), true);
      assert.equal(handleTimer1.textContent, "25m");

      // Pause clears interval
      const [pauseBtn] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-timer-btn") && n.classList?.contains("is-primary"));
      pauseBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(storageBacking[TODO_TIMER_KEY].status, "paused");
      assert.equal(tab1.activeIntervals.size, 0, "Interval cleared on pause");
      assert.equal(tab2.activeIntervals.size, 0, "Tab 2 interval cleared on pause");
      assert.equal(handle1.classList.contains("is-timer-paused"), true);

      // Resume restarts interval
      const [resumeBtn] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-timer-btn") && n.classList?.contains("is-primary"));
      resumeBtn.dispatchEvent({ type: "click" });
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(storageBacking[TODO_TIMER_KEY].status, "running");
      assert.equal(tab1.activeIntervals.size, 1);

      // Simulate < 60s countdown tick
      const underMinuteTimer = { ...storageBacking[TODO_TIMER_KEY], endAt: Date.now() + 45000 };
      storageBacking[TODO_TIMER_KEY] = underMinuteTimer;
      for (const fn of onChangedListeners) {
        fn({ [TODO_TIMER_KEY]: { newValue: underMinuteTimer } }, "local");
      }
      for (const tickFn of tab1.activeIntervals.values()) tickFn();
      const [clock1] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-timer-clock"));
      assert.equal(handleTimer1.textContent, "00:45");
      assert.equal(clock1.textContent, "00:45");

      // Simulate expiration across both tabs simultaneously
      const expiredTimer = { ...storageBacking[TODO_TIMER_KEY], endAt: Date.now() - 1000 };
      storageBacking[TODO_TIMER_KEY] = expiredTimer;
      for (const fn of onChangedListeners) {
        fn({ [TODO_TIMER_KEY]: { newValue: expiredTimer } }, "local");
      }
      await new Promise((r) => setTimeout(r, 420));

      assert.equal(storageBacking[TODO_TIMER_KEY].status, "completed");
      assert.equal(tab1.activeIntervals.size, 0, "Interval cleared on completion");
      assert.equal(tab2.activeIntervals.size, 0);
      assert.equal(storageBacking[TODO_FOCUS_LOG_KEY]?.length, 1, "Must log focus session only once across tabs");
      assert.equal(storageBacking[TODO_FOCUS_LOG_KEY][0].text, "Finish focus timer");

      const [completeBanner] = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-timer-complete"));
      assert.ok(completeBanner, "Completion banner should render");

      // Switch to Log tab and confirm focused badge renders
      const tabBtns = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-tab-btn"));
      tabBtns[1].dispatchEvent({ type: "click" });
      const focusedBadges = findNodes(host1.shadowRoot, (n) => n.classList?.contains("pt-log-badge") && n.classList?.contains("is-focused"));
      assert.equal(focusedBadges.length, 1);
      assert.equal(innerHtmlSetCount, 0);
    });
  });
});
