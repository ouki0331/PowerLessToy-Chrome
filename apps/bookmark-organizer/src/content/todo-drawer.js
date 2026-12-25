/**
 * Floating Snap-to-Edge To-Do Drawer (100% Local & Isolated)
 *
 * - Self-contained IIFE with zero ES module imports (works as MV3 content script & <script> in newtab).
 * - Isolated inside Shadow DOM (#powerless-toy-todo-host).
 * - Pure DOM construction via createElement / createElementNS / textContent.
 * - Subtle edge-docked handle (0.3 idle opacity, 0.95 hover), draggable to any of 4 edges.
 * - Hover-to-open (220ms default), click-to-toggle, click-outside auto-hide (unless Pinned), Escape to close.
 * - Strictly English (en) and Japanese (ja) UI strings only.
 */

(function () {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return;
  }

  if (window.__POWERLESS_TOY_TODO_DRAWER_INITIALIZED__) {
    return;
  }
  window.__POWERLESS_TOY_TODO_DRAWER_INITIALIZED__ = true;

  const TODO_ITEMS_KEY = "powerless_toy_todos_v1";
  const TODO_SETTINGS_KEY = "powerless_toy_todo_settings_v1";
  const TODO_TIMER_KEY = "powerless_toy_todo_timer_v1";
  const TODO_FOCUS_LOG_KEY = "powerless_toy_todo_focus_log_v1";
  const SCRATCHPAD_KEY = "powerless_toy_scratchpad_v1";
  const MAX_SCRATCHPAD_SLOTS = 8;
  const LANG_KEY = "powerless_toy_lang";
  const HOST_ID = "powerless-toy-todo-host";
  const DRAG_THRESHOLD_PX = 5;
  const HOVER_CLICK_GRACE_MS = 400;
  const VALID_EDGES = ["top", "bottom", "left", "right"];
  const TIMER_PRESETS_MIN = [15, 25, 45];

  const DEFAULT_SCRATCHPAD = {
    activeSlotId: "slot_1",
    mono: false,
    slots: [
      { id: "slot_1", title: "#1", content: "", updatedAt: 0 },
      { id: "slot_2", title: "#2", content: "", updatedAt: 0 },
      { id: "slot_3", title: "#3", content: "", updatedAt: 0 }
    ]
  };

  const DEFAULT_SETTINGS = {
    edge: "right",
    offsetRatio: 0.35,
    hoverOpen: true,
    hoverDelayMs: 220,
    pinned: false,
    disabledHosts: []
  };

  const DEFAULT_TIMER = {
    status: "idle",
    durationMin: 25,
    remainingMs: 25 * 60 * 1000,
    endAt: null,
    taskId: null,
    taskText: "",
    soundEnabled: true,
    sessionId: null
  };

  const memoryFallback = new Map();

  const LABELS = {
    en: {
      title: "To-Do",
      handleAria: "Open To-Do Drawer (drag to move to any edge)",
      tabTasks: "Tasks",
      tabLog: "Log",
      inputPlaceholder: "Add a task... (! prefix for Focus)",
      addBtn: "Add",
      attachPageTitle: "Attach current page link",
      attachedPrefix: "Page:",
      detachPageAria: "Remove attached page",
      focusToggleAddTitle: "Mark new task as Focus (!)",
      pinTitle: "Pin drawer (keep open on outside click)",
      unpinTitle: "Unpin drawer",
      settingsTitle: "Drawer settings",
      closeTitle: "Close (Esc)",
      sectionFocus: "Focus",
      sectionActive: "Active",
      completedHeader: (count) => `Completed (${count})`,
      clearDone: "Clear Done",
      emptyTitle: "All clear",
      emptyDesc: "Add a task above, or press Ctrl+Shift+K and type t <task>.",
      emptyDescMac: "Add a task above, or press Cmd+Shift+K and type t <task>.",
      logSummary: (created, completed, focused = 0) =>
        focused > 0
          ? `${created} created · ${completed} completed · ${focused} focused`
          : `${created} created · ${completed} completed`,
      logCreated: "Created",
      logCompleted: "Completed",
      logFocused: (min) => `Focused ${min}m`,
      logEmpty: "No activity recorded yet.",
      focusSessionDefault: "Focus Session",
      timerStart: "Start",
      timerPause: "Pause",
      timerResume: "Resume",
      timerReset: "Reset",
      timerRestart: "Restart",
      timerDismiss: "Dismiss",
      timerCompleteMsg: (min) => `${min}m focus complete!`,
      timerSoundOnAria: "Mute completion chime",
      timerSoundOffAria: "Unmute completion chime",
      timerUnbindAria: "Clear linked task",
      startTaskTimerAria: "Start focus timer for this task",
      markDoneAria: "Mark as done",
      markUndoneAria: "Mark as active",
      focusOnAria: "Pin to Focus",
      focusOffAria: "Remove from Focus",
      editTaskAria: "Edit task",
      deleteTaskAria: "Delete task",
      openLinkTitle: "Open attached page in new tab",
      settingsHoverLabel: "Hover handle to open",
      settingsDockLabel: "Dock edge",
      edgeTop: "Top",
      edgeBottom: "Bottom",
      edgeLeft: "Left",
      edgeRight: "Right",
      settingsHideSiteLabel: (host) => `Hide handle on ${host}`,
      settingsHideSiteHint: "Press Alt+Shift+T anytime to open.",
      today: "Today",
      yesterday: "Yesterday",
      notesTitle: "Scratchpad",
      notesHandleAria: "Open Scratchpad (drag to move to any edge)",
      switchToNotesTitle: "Switch to Scratchpad",
      switchToTodoTitle: "Switch to To-Do",
      notesPlaceholder: "Jot down snippets, links, JSON, or temporary notes...",
      addSlotTitle: "Add note slot",
      deleteSlotAria: "Delete slot",
      renameSlotHint: "Double-click to rename",
      copyBtn: "Copy",
      copiedBtn: "Copied",
      jsonBtn: "JSON",
      jsonError: "Invalid JSON",
      monoBtn: "Mono",
      clearBtn: "Clear",
      undoBtn: "Undo",
      notesStats: (lines, chars) => `${lines} lines · ${chars} chars`
    },
    ja: {
      title: "To-Do",
      handleAria: "To-Do ドロワーを開く（ドラッグで4辺へ移動）",
      tabTasks: "タスク",
      tabLog: "ログ",
      inputPlaceholder: "タスクを追加...（先頭に ! でフォーカス）",
      addBtn: "追加",
      attachPageTitle: "現在のページリンクを添付",
      attachedPrefix: "ページ:",
      detachPageAria: "添付ページを外す",
      focusToggleAddTitle: "新しいタスクをフォーカスにする (!)",
      pinTitle: "ドロワーを固定（外側クリックで閉じない）",
      unpinTitle: "固定を解除",
      settingsTitle: "ドロワー設定",
      closeTitle: "閉じる (Esc)",
      sectionFocus: "フォーカス",
      sectionActive: "進行中",
      completedHeader: (count) => `完了済み (${count})`,
      clearDone: "完了を削除",
      emptyTitle: "タスクはありません",
      emptyDesc: "上の入力欄から追加、または Ctrl+Shift+K で t <タスク> と入力できます。",
      emptyDescMac: "上の入力欄から追加、または Cmd+Shift+K で t <タスク> と入力できます。",
      logSummary: (created, completed, focused = 0) =>
        focused > 0
          ? `作成 ${created}件 · 完了 ${completed}件 · 集中 ${focused}回`
          : `作成 ${created}件 · 完了 ${completed}件`,
      logCreated: "作成",
      logCompleted: "完了",
      logFocused: (min) => `集中 ${min}分`,
      logEmpty: "まだアクティビティ記録がありません。",
      focusSessionDefault: "フォーカスセッション",
      timerStart: "開始",
      timerPause: "一時停止",
      timerResume: "再開",
      timerReset: "リセット",
      timerRestart: "もう一度",
      timerDismiss: "閉じる",
      timerCompleteMsg: (min) => `${min}分のフォーカス完了！`,
      timerSoundOnAria: "完了チャイムをミュート",
      timerSoundOffAria: "完了チャイムをオン",
      timerUnbindAria: "タスク紐づけを解除",
      startTaskTimerAria: "このタスクでフォーカスタイマーを開始",
      markDoneAria: "完了にする",
      markUndoneAria: "未完了に戻す",
      focusOnAria: "フォーカスに固定",
      focusOffAria: "フォーカスを解除",
      editTaskAria: "タスクを編集",
      deleteTaskAria: "タスクを削除",
      openLinkTitle: "添付ページを新しいタブで開く",
      settingsHoverLabel: "ホバーでドロワーを開く",
      settingsDockLabel: "固定する辺",
      edgeTop: "上",
      edgeBottom: "下",
      edgeLeft: "左",
      edgeRight: "右",
      settingsHideSiteLabel: (host) => `${host} でハンドルを隠す`,
      settingsHideSiteHint: "Alt+Shift+T でいつでも開けます。",
      today: "今日",
      yesterday: "昨日",
      notesTitle: "メモ",
      notesHandleAria: "スクラッチパッドを開く（ドラッグで4辺へ移動）",
      switchToNotesTitle: "スクラッチパッドに切替",
      switchToTodoTitle: "To-Do に切替",
      notesPlaceholder: "メモ、スニペット、JSON などを一時保存...",
      addSlotTitle: "スロットを追加",
      deleteSlotAria: "スロットを削除",
      renameSlotHint: "ダブルクリックで名前変更",
      copyBtn: "コピー",
      copiedBtn: "コピー済",
      jsonBtn: "JSON",
      jsonError: "無効なJSON",
      monoBtn: "等幅",
      clearBtn: "消去",
      undoBtn: "元に戻す",
      notesStats: (lines, chars) => `${lines}行 · ${chars}文字`
    }
  };

  const isMac = typeof navigator !== "undefined" && /Mac|iPod|iPhone|iPad/.test(navigator.platform || "");

  function resolveFallbackLang() {
    try {
      const nav = (navigator.language || "en").toLowerCase();
      return nav.startsWith("ja") ? "ja" : "en";
    } catch {
      return "en";
    }
  }

  const state = {
    todos: [],
    settings: { ...DEFAULT_SETTINGS, disabledHosts: [] },
    timer: { ...DEFAULT_TIMER },
    focusLogs: [],
    scratchpad: {
      activeSlotId: DEFAULT_SCRATCHPAD.activeSlotId,
      mono: DEFAULT_SCRATCHPAD.mono,
      slots: DEFAULT_SCRATCHPAD.slots.map((s) => ({ ...s }))
    },
    lang: resolveFallbackLang(),
    isOpen: false,
    drawerMode: "todo", // "todo" | "notes"
    activeTab: "tasks", // "tasks" | "log"
    completedExpanded: false,
    settingsPopoverOpen: false,
    attachCurrentPage: false,
    composeFocus: false,
    editingTodoId: null,
    editingSlotId: null,
    notesFeedback: null,
    lastClearedBackup: null,
    openedByHoverAt: 0
  };

  function getL() {
    return state.lang === "ja" ? LABELS.ja : LABELS.en;
  }

  function clampOffsetRatio(ratio) {
    const num = Number(ratio);
    if (!Number.isFinite(num)) return DEFAULT_SETTINGS.offsetRatio;
    const clamped = Math.min(Math.max(num, 0.06), 0.94);
    return Math.round(clamped * 10000) / 10000;
  }

  function normalizeSettings(raw) {
    if (!raw || typeof raw !== "object") {
      return { ...DEFAULT_SETTINGS, disabledHosts: [] };
    }
    const edge = VALID_EDGES.includes(raw.edge) ? raw.edge : DEFAULT_SETTINGS.edge;
    const offsetRatio = clampOffsetRatio(raw.offsetRatio);
    const hoverOpen = raw.hoverOpen !== false;
    const rawDelay = Number(raw.hoverDelayMs);
    const hoverDelayMs =
      Number.isFinite(rawDelay) && rawDelay >= 0 && rawDelay <= 2000
        ? Math.round(rawDelay)
        : DEFAULT_SETTINGS.hoverDelayMs;
    const pinned = Boolean(raw.pinned);
    const hostSet = new Set();
    if (Array.isArray(raw.disabledHosts)) {
      for (const h of raw.disabledHosts) {
        const clean = String(h || "").trim().toLowerCase();
        if (clean) hostSet.add(clean);
      }
    }
    return {
      edge,
      offsetRatio,
      hoverOpen,
      hoverDelayMs,
      pinned,
      disabledHosts: Array.from(hostSet)
    };
  }

  function sanitizeTodoItem(raw) {
    if (!raw || typeof raw !== "object") return null;
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    if (!text) return null;
    const createdAt =
      typeof raw.createdAt === "number" && Number.isFinite(raw.createdAt) && raw.createdAt > 0
        ? raw.createdAt
        : Date.now();
    const done = Boolean(raw.done);
    const completedAt =
      done && typeof raw.completedAt === "number" && Number.isFinite(raw.completedAt) && raw.completedAt > 0
        ? raw.completedAt
        : done
          ? createdAt
          : null;
    return {
      id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateId(),
      text,
      done,
      focus: Boolean(raw.focus),
      sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl.trim() : "",
      sourceTitle: typeof raw.sourceTitle === "string" ? raw.sourceTitle.trim() : "",
      createdAt,
      completedAt
    };
  }

  function generateId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `todo_${crypto.randomUUID()}`;
    }
    return `todo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function clampTimerDurationMin(val) {
    const num = Number(val);
    if (!Number.isFinite(num) || num <= 0) return DEFAULT_TIMER.durationMin;
    return Math.min(Math.max(Math.round(num), 1), 180);
  }

  function generateFocusSessionId() {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `focus_${crypto.randomUUID()}`;
    }
    return `focus_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function normalizeTodoTimer(raw) {
    if (!raw || typeof raw !== "object") {
      return { ...DEFAULT_TIMER };
    }
    const validStatuses = ["idle", "running", "paused", "completed"];
    let status = validStatuses.includes(raw.status) ? raw.status : "idle";
    const durationMin = clampTimerDurationMin(raw.durationMin);
    const defaultMs = durationMin * 60 * 1000;

    let endAt = null;
    if (status === "running") {
      if (typeof raw.endAt === "number" && Number.isFinite(raw.endAt) && raw.endAt > 0) {
        endAt = raw.endAt;
      } else {
        status = "idle";
      }
    }

    const rawRemaining = Number(raw.remainingMs);
    let remainingMs;
    if (status === "completed") {
      remainingMs = 0;
    } else if (Number.isFinite(rawRemaining) && rawRemaining >= 0) {
      remainingMs = Math.round(rawRemaining);
    } else {
      remainingMs = defaultMs;
    }

    return {
      status,
      durationMin,
      remainingMs,
      endAt,
      taskId: typeof raw.taskId === "string" && raw.taskId.trim() ? raw.taskId.trim() : null,
      taskText: typeof raw.taskText === "string" ? raw.taskText.trim() : "",
      soundEnabled: raw.soundEnabled !== false,
      sessionId: typeof raw.sessionId === "string" && raw.sessionId.trim() ? raw.sessionId.trim() : null
    };
  }

  function getTimerRemainingMs(timer, now = Date.now()) {
    if (!timer || typeof timer !== "object") return DEFAULT_TIMER.remainingMs;
    if (timer.status === "completed") return 0;
    if (timer.status === "running") {
      if (typeof timer.endAt === "number" && Number.isFinite(timer.endAt)) {
        return Math.max(0, timer.endAt - now);
      }
      return Math.max(0, Number(timer.remainingMs) || 0);
    }
    const rawRemaining = Number(timer.remainingMs);
    if (Number.isFinite(rawRemaining) && rawRemaining >= 0) {
      return rawRemaining;
    }
    return clampTimerDurationMin(timer.durationMin) * 60 * 1000;
  }

  function formatTimerBadge(remainingMs) {
    const ms = Math.max(0, Number(remainingMs) || 0);
    if (ms >= 60000) {
      return `${Math.ceil(ms / 60000)}m`;
    }
    const secs = Math.ceil(ms / 1000);
    if (secs >= 60) {
      return `${Math.ceil(secs / 60)}m`;
    }
    return `00:${String(secs).padStart(2, "0")}`;
  }

  function formatTimerClock(remainingMs) {
    const ms = Math.max(0, Number(remainingMs) || 0);
    const totalSec = Math.ceil(ms / 1000);
    const mins = Math.floor(totalSec / 60);
    const secs = totalSec % 60;
    return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }

  function sanitizeFocusLogEntry(raw) {
    if (!raw || typeof raw !== "object") return null;
    const sessionId =
      typeof raw.sessionId === "string" && raw.sessionId.trim() ? raw.sessionId.trim() : "";
    const id =
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim()
        : sessionId
          ? `focus_log_${sessionId}`
          : generateFocusSessionId();
    const durationMin = clampTimerDurationMin(raw.durationMin);
    const text = typeof raw.text === "string" ? raw.text.trim() : "";
    const ts =
      typeof raw.timestamp === "number" && Number.isFinite(raw.timestamp) && raw.timestamp > 0
        ? raw.timestamp
        : typeof raw.ts === "number" && Number.isFinite(raw.ts) && raw.ts > 0
          ? raw.ts
          : Date.now();
    return {
      id,
      sessionId: sessionId || id,
      taskId: typeof raw.taskId === "string" && raw.taskId.trim() ? raw.taskId.trim() : null,
      text,
      durationMin,
      timestamp: ts
    };
  }

  function dedupeFocusLogs(rawList) {
    if (!Array.isArray(rawList)) return [];
    const clean = [];
    const seen = new Set();
    for (const entry of rawList) {
      const sanitized = sanitizeFocusLogEntry(entry);
      if (!sanitized || seen.has(sanitized.sessionId)) continue;
      seen.add(sanitized.sessionId);
      clean.push(sanitized);
    }
    return clean;
  }

  function computeSnapPosition(x, y, w, h) {
    const width = Number(w);
    const height = Number(h);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return { edge: DEFAULT_SETTINGS.edge, offsetRatio: DEFAULT_SETTINGS.offsetRatio };
    }
    const cx = Math.min(Math.max(Number(x) || 0, 0), width);
    const cy = Math.min(Math.max(Number(y) || 0, 0), height);
    const candidates = [
      { edge: "right", dist: width - cx, ratio: cy / height },
      { edge: "left", dist: cx, ratio: cy / height },
      { edge: "top", dist: cy, ratio: cx / width },
      { edge: "bottom", dist: height - cy, ratio: cx / width }
    ];
    candidates.sort((a, b) => a.dist - b.dist);
    return {
      edge: candidates[0].edge,
      offsetRatio: clampOffsetRatio(candidates[0].ratio)
    };
  }

  function getCurrentWebHostname() {
    try {
      const proto = window.location?.protocol || "";
      if (proto !== "http:" && proto !== "https:") return "";
      return String(window.location?.hostname || "").trim().toLowerCase();
    } catch {
      return "";
    }
  }

  function isHostDisabled(settings, hostname) {
    const host = String(hostname || "").trim().toLowerCase();
    if (!host || !settings || !Array.isArray(settings.disabledHosts)) return false;
    return settings.disabledHosts.some((h) => String(h || "").trim().toLowerCase() === host);
  }

  function formatLogTime(ts) {
    if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) return "";
    const l = getL();
    const d = new Date(ts);
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    const startOfDay = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
    const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
    if (diffDays === 0) return `${l.today} ${hhmm}`;
    if (diffDays === 1) return `${l.yesterday} ${hhmm}`;
    if (d.getFullYear() === now.getFullYear()) {
      return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hhmm}`;
    }
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
  }

  function sanitizeHttpUrl(rawUrl) {
    if (!rawUrl || typeof rawUrl !== "string") return "";
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return parsed.toString();
      }
    } catch {}
    return "";
  }

  async function storageGet(keys) {
    if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
      try {
        return await chrome.storage.local.get(keys);
      } catch {}
    }
    const res = {};
    const list = Array.isArray(keys) ? keys : [keys];
    for (const k of list) {
      if (memoryFallback.has(k)) res[k] = memoryFallback.get(k);
    }
    return res;
  }

  async function storageSet(obj) {
    if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
      try {
        await chrome.storage.local.set(obj);
        return;
      } catch {}
    }
    for (const [k, v] of Object.entries(obj || {})) {
      memoryFallback.set(k, v);
    }
  }

  async function persistTodos(nextTodos) {
    const clean = [];
    for (const item of nextTodos) {
      const sanitized = sanitizeTodoItem(item);
      if (sanitized) clean.push(sanitized);
    }
    state.todos = clean;
    await storageSet({ [TODO_ITEMS_KEY]: clean });
  }

  async function persistSettings(patch) {
    const next = normalizeSettings({ ...state.settings, ...patch });
    state.settings = next;
    await storageSet({ [TODO_SETTINGS_KEY]: next });
  }

  function normalizeScratchpad(raw) {
    if (!raw || typeof raw !== "object") {
      return {
        activeSlotId: DEFAULT_SCRATCHPAD.activeSlotId,
        mono: DEFAULT_SCRATCHPAD.mono,
        slots: DEFAULT_SCRATCHPAD.slots.map((s) => ({ ...s }))
      };
    }
    const slots = [];
    const seenIds = new Set();
    if (Array.isArray(raw.slots)) {
      for (const entry of raw.slots) {
        if (!entry || typeof entry !== "object") continue;
        if (slots.length >= MAX_SCRATCHPAD_SLOTS) break;
        const fallbackId = `slot_${slots.length + 1}`;
        const rawId = typeof entry.id === "string" && entry.id.trim() ? entry.id.trim() : fallbackId;
        if (seenIds.has(rawId)) continue;
        seenIds.add(rawId);
        const rawTitle = typeof entry.title === "string" ? entry.title.trim() : "";
        const title = rawTitle ? rawTitle.slice(0, 24) : `#${slots.length + 1}`;
        const content = typeof entry.content === "string" ? entry.content : "";
        const updatedAt =
          typeof entry.updatedAt === "number" && Number.isFinite(entry.updatedAt) && entry.updatedAt >= 0
            ? entry.updatedAt
            : 0;
        slots.push({ id: rawId, title, content, updatedAt });
      }
    }
    const finalSlots = slots.length > 0 ? slots : DEFAULT_SCRATCHPAD.slots.map((s) => ({ ...s }));
    const requestedActive = typeof raw.activeSlotId === "string" ? raw.activeSlotId.trim() : "";
    const activeSlotId = finalSlots.some((s) => s.id === requestedActive)
      ? requestedActive
      : finalSlots[0].id;
    return {
      activeSlotId,
      mono: Boolean(raw.mono),
      slots: finalSlots
    };
  }

  function formatJsonText(rawText) {
    if (typeof rawText !== "string" || !rawText.trim()) {
      return { ok: false, error: "Empty JSON" };
    }
    try {
      const parsed = JSON.parse(rawText);
      return { ok: true, formatted: JSON.stringify(parsed, null, 2) };
    } catch (err) {
      return { ok: false, error: err?.message || "Invalid JSON" };
    }
  }

  function getActiveScratchpadSlot() {
    const slots = state.scratchpad?.slots || [];
    return slots.find((s) => s.id === state.scratchpad.activeSlotId) || slots[0] || null;
  }

  async function persistScratchpad(nextPad) {
    const normalized = normalizeScratchpad(nextPad || state.scratchpad);
    state.scratchpad = normalized;
    scratchpadDirty = false;
    await storageSet({ [SCRATCHPAD_KEY]: normalized });
    return normalized;
  }

  function scheduleScratchpadSave() {
    scratchpadDirty = true;
    if (scratchpadSaveTimer) {
      clearTimeout(scratchpadSaveTimer);
    }
    scratchpadSaveTimer = setTimeout(() => {
      scratchpadSaveTimer = null;
      persistScratchpad(state.scratchpad).catch(() => {});
    }, 200);
  }

  async function flushScratchpadSave() {
    if (scratchpadSaveTimer) {
      clearTimeout(scratchpadSaveTimer);
      scratchpadSaveTimer = null;
    }
    if (scratchpadDirty) {
      await persistScratchpad(state.scratchpad);
    }
  }

  async function persistTimer(nextOrPatch) {
    const next = normalizeTodoTimer({
      ...state.timer,
      ...(nextOrPatch && typeof nextOrPatch === "object" ? nextOrPatch : {})
    });
    state.timer = next;
    await storageSet({ [TODO_TIMER_KEY]: next });
    syncTimerInterval();
  }

  async function startFocusTimer({ durationMin, taskId, taskText } = {}) {
    const nextMin =
      durationMin !== undefined ? clampTimerDurationMin(durationMin) : state.timer.durationMin;
    const remMs = nextMin * 60 * 1000;
    const now = Date.now();
    await persistTimer({
      status: "running",
      durationMin: nextMin,
      remainingMs: remMs,
      endAt: now + remMs,
      taskId: typeof taskId === "string" && taskId.trim() ? taskId.trim() : null,
      taskText: typeof taskText === "string" ? taskText.trim() : "",
      sessionId: generateFocusSessionId()
    });
    renderAll();
  }

  async function pauseFocusTimer() {
    if (state.timer.status !== "running") return;
    const remMs = getTimerRemainingMs(state.timer, Date.now());
    if (remMs <= 0) {
      await handleTimerExpired();
      return;
    }
    await persistTimer({
      status: "paused",
      remainingMs: remMs,
      endAt: null
    });
    renderAll();
  }

  async function resumeFocusTimer() {
    if (state.timer.status !== "paused") return;
    const remMs = getTimerRemainingMs(state.timer, Date.now());
    if (remMs <= 0) {
      await handleTimerExpired();
      return;
    }
    const now = Date.now();
    await persistTimer({
      status: "running",
      remainingMs: remMs,
      endAt: now + remMs
    });
    renderAll();
  }

  async function resetFocusTimer(durationMin) {
    const nextMin =
      durationMin !== undefined ? clampTimerDurationMin(durationMin) : state.timer.durationMin;
    await persistTimer({
      status: "idle",
      durationMin: nextMin,
      remainingMs: nextMin * 60 * 1000,
      endAt: null,
      sessionId: null
    });
    renderAll();
  }

  async function toggleTimerSound() {
    await persistTimer({
      soundEnabled: !state.timer.soundEnabled
    });
    renderTimerBar();
  }

  async function unbindTimerTask() {
    await persistTimer({
      taskId: null,
      taskText: ""
    });
    renderAll();
  }

  function playGentleChime(sessionId) {
    if (sessionId && chimePlayedSessionIds.has(sessionId)) return;
    if (sessionId) chimePlayedSessionIds.add(sessionId);
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (typeof AudioCtx !== "function") return;
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      const playTone = (freq, startOffset, durationSec) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + startOffset);
        gain.gain.setValueAtTime(0.0001, now + startOffset);
        gain.gain.exponentialRampToValueAtTime(0.08, now + startOffset + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + startOffset + durationSec);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + startOffset);
        osc.stop(now + startOffset + durationSec + 0.02);
      };

      playTone(523.25, 0, 0.35);
      playTone(659.25, 0.16, 0.45);

      setTimeout(() => {
        try {
          ctx.close?.();
        } catch {}
      }, 1000);
    } catch {}
  }

  async function handleTimerExpired() {
    const sessionId = state.timer.sessionId;
    if (completingSessionId && completingSessionId === sessionId) return;
    completingSessionId = sessionId || "__completing__";

    try {
      if (typeof document !== "undefined" && document.hidden) {
        await new Promise((r) => setTimeout(r, 150 + Math.floor(Math.random() * 200)));
      }

      const fresh = await storageGet([TODO_TIMER_KEY, TODO_FOCUS_LOG_KEY]);
      const latestTimer = normalizeTodoTimer(fresh?.[TODO_TIMER_KEY] || state.timer);
      if (latestTimer.status !== "running") {
        state.timer = latestTimer;
        if (Array.isArray(fresh?.[TODO_FOCUS_LOG_KEY])) {
          state.focusLogs = dedupeFocusLogs(fresh[TODO_FOCUS_LOG_KEY]);
        }
        syncTimerInterval();
        renderAll();
        return;
      }

      const now = Date.now();
      const activeSessionId = latestTimer.sessionId || generateFocusSessionId();
      const completedTimer = normalizeTodoTimer({
        ...latestTimer,
        status: "completed",
        remainingMs: 0,
        endAt: null
      });

      const existingLogs = Array.isArray(fresh?.[TODO_FOCUS_LOG_KEY])
        ? dedupeFocusLogs(fresh[TODO_FOCUS_LOG_KEY])
        : dedupeFocusLogs(state.focusLogs);

      const alreadyLogged = existingLogs.some((entry) => entry.sessionId === activeSessionId);
      const nextLogs = alreadyLogged
        ? existingLogs
        : [
            {
              id: `focus_log_${activeSessionId}`,
              sessionId: activeSessionId,
              taskId: latestTimer.taskId,
              text: latestTimer.taskText || "",
              durationMin: latestTimer.durationMin,
              timestamp: now
            },
            ...existingLogs
          ].slice(0, 200);

      state.timer = completedTimer;
      state.focusLogs = nextLogs;
      syncTimerInterval();

      const toSave = { [TODO_TIMER_KEY]: completedTimer };
      if (!alreadyLogged) {
        toSave[TODO_FOCUS_LOG_KEY] = nextLogs;
      }
      await storageSet(toSave);

      if (completedTimer.soundEnabled && typeof document !== "undefined" && !document.hidden) {
        playGentleChime(activeSessionId);
      }
      renderAll();
    } finally {
      completingSessionId = null;
    }
  }

  function stopTimerInterval() {
    if (timerIntervalId !== null) {
      if (typeof clearInterval === "function") {
        clearInterval(timerIntervalId);
      }
      timerIntervalId = null;
    }
  }

  function updateTimerDisplayOnly(remMs) {
    if (handleTimerEl && (state.timer.status === "running" || state.timer.status === "paused")) {
      handleTimerEl.textContent = formatTimerBadge(remMs);
    }
    if (timerClockEl) {
      timerClockEl.textContent = formatTimerClock(remMs);
    }
  }

  function onTimerTick() {
    if (state.timer.status !== "running") {
      stopTimerInterval();
      return;
    }
    const remMs = getTimerRemainingMs(state.timer, Date.now());
    if (remMs <= 0) {
      stopTimerInterval();
      handleTimerExpired().catch(() => {});
      return;
    }
    updateTimerDisplayOnly(remMs);
  }

  function syncTimerInterval() {
    if (state.timer.status === "running") {
      if (getTimerRemainingMs(state.timer, Date.now()) <= 0) {
        stopTimerInterval();
        handleTimerExpired().catch(() => {});
        return;
      }
      if (timerIntervalId === null && typeof setInterval === "function") {
        timerIntervalId = setInterval(() => {
          onTimerTick();
        }, 1000);
      }
    } else {
      stopTimerInterval();
    }
  }

  async function loadInitialState() {
    const res = await storageGet([
      TODO_ITEMS_KEY,
      TODO_SETTINGS_KEY,
      TODO_TIMER_KEY,
      TODO_FOCUS_LOG_KEY,
      SCRATCHPAD_KEY,
      LANG_KEY
    ]);
    if (Array.isArray(res?.[TODO_ITEMS_KEY])) {
      state.todos = res[TODO_ITEMS_KEY].map(sanitizeTodoItem).filter(Boolean);
    }
    state.settings = normalizeSettings(res?.[TODO_SETTINGS_KEY]);
    state.timer = normalizeTodoTimer(res?.[TODO_TIMER_KEY]);
    state.focusLogs = dedupeFocusLogs(res?.[TODO_FOCUS_LOG_KEY]);
    state.scratchpad = normalizeScratchpad(res?.[SCRATCHPAD_KEY]);
    if (res?.[LANG_KEY] === "ja" || res?.[LANG_KEY] === "en") {
      state.lang = res[LANG_KEY];
    }
  }

  // SVG icon builder (pure DOM createElementNS)
  function createSvg(childrenDefs, size = 15) {
    const SVG_NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("width", String(size));
    svg.setAttribute("height", String(size));
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.9");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    for (const def of childrenDefs) {
      const node = document.createElementNS(SVG_NS, def.tag || "path");
      for (const [k, v] of Object.entries(def.attrs || {})) {
        node.setAttribute(k, String(v));
      }
      svg.appendChild(node);
    }
    return svg;
  }

  function iconCheckSquare(size = 15) {
    return createSvg([
      { tag: "polyline", attrs: { points: "9 11 12 14 22 4" } },
      { tag: "path", attrs: { d: "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" } }
    ], size);
  }

  function iconCheck(size = 12) {
    return createSvg([{ tag: "polyline", attrs: { points: "20 6 9 17 4 12" } }], size);
  }

  function iconPin(size = 14) {
    return createSvg([
      { tag: "path", attrs: { d: "M12 17v5" } },
      { tag: "path", attrs: { d: "M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V7a1 1 0 0 1 1-1 2 2 0 0 0 0-4H8a2 2 0 0 0 0 4 1 1 0 0 1 1 1z" } }
    ], size);
  }

  function iconSettings(size = 14) {
    return createSvg([
      { tag: "circle", attrs: { cx: "12", cy: "12", r: "3" } },
      { tag: "path", attrs: { d: "M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" } }
    ], size);
  }

  function iconClose(size = 14) {
    return createSvg([
      { tag: "line", attrs: { x1: "18", y1: "6", x2: "6", y2: "18" } },
      { tag: "line", attrs: { x1: "6", y1: "6", x2: "18", y2: "18" } }
    ], size);
  }

  function iconStar(filled = false, size = 13) {
    const svg = createSvg([
      {
        tag: "polygon",
        attrs: {
          points: "12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"
        }
      }
    ], size);
    if (filled) {
      svg.setAttribute("fill", "currentColor");
    }
    return svg;
  }

  function iconLink(size = 13) {
    return createSvg([
      { tag: "path", attrs: { d: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" } },
      { tag: "path", attrs: { d: "M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" } }
    ], size);
  }

  function iconEdit(size = 13) {
    return createSvg([
      { tag: "path", attrs: { d: "M17 3a2.828 2.828 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5L17 3z" } }
    ], size);
  }

  function iconTrash(size = 13) {
    return createSvg([
      { tag: "polyline", attrs: { points: "3 6 5 6 21 6" } },
      { tag: "path", attrs: { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" } }
    ], size);
  }

  function iconChevron(expanded = false, size = 13) {
    return createSvg([
      { tag: "polyline", attrs: { points: expanded ? "18 15 12 9 6 15" : "6 9 12 15 18 9" } }
    ], size);
  }

  function iconPlus(size = 13) {
    return createSvg([
      { tag: "line", attrs: { x1: "12", y1: "5", x2: "12", y2: "19" } },
      { tag: "line", attrs: { x1: "5", y1: "12", x2: "19", y2: "12" } }
    ], size);
  }

  function iconPlay(size = 12) {
    const svg = createSvg([
      { tag: "polygon", attrs: { points: "6 3 20 12 6 21 6 3" } }
    ], size);
    svg.setAttribute("fill", "currentColor");
    return svg;
  }

  function iconPause(size = 12) {
    return createSvg([
      { tag: "rect", attrs: { x: "6", y: "4", width: "4", height: "16" } },
      { tag: "rect", attrs: { x: "14", y: "4", width: "4", height: "16" } }
    ], size);
  }

  function iconRotateCcw(size = 12) {
    return createSvg([
      { tag: "polyline", attrs: { points: "1 4 1 10 7 10" } },
      { tag: "path", attrs: { d: "M3.51 15a9 9 0 1 0 2.13-9.36L1 10" } }
    ], size);
  }

  function iconTimer(size = 13) {
    return createSvg([
      { tag: "circle", attrs: { cx: "12", cy: "13", r: "8" } },
      { tag: "path", attrs: { d: "M12 9v4l2 2" } },
      { tag: "path", attrs: { d: "M9 2h6" } }
    ], size);
  }

  function iconVolumeOn(size = 13) {
    return createSvg([
      { tag: "polygon", attrs: { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" } },
      { tag: "path", attrs: { d: "M15.54 8.46a5 5 0 0 1 0 7.07" } }
    ], size);
  }

  function iconVolumeOff(size = 13) {
    return createSvg([
      { tag: "polygon", attrs: { points: "11 5 6 9 2 9 2 15 6 15 11 19 11 5" } },
      { tag: "line", attrs: { x1: "22", y1: "9", x2: "16", y2: "15" } },
      { tag: "line", attrs: { x1: "16", y1: "9", x2: "22", y2: "15" } }
    ], size);
  }

  function iconNote(size = 14) {
    return createSvg([
      { tag: "path", attrs: { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" } },
      { tag: "polyline", attrs: { points: "14 2 14 8 20 8" } },
      { tag: "line", attrs: { x1: "16", y1: "13", x2: "8", y2: "13" } },
      { tag: "line", attrs: { x1: "16", y1: "17", x2: "8", y2: "17" } }
    ], size);
  }

  const SHADOW_STYLES = `
    :host {
      all: initial;
      position: fixed;
      top: 0;
      left: 0;
      width: 0;
      height: 0;
      z-index: 2147483646;
      pointer-events: none;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Hiragino Sans", "Noto Sans JP", sans-serif;
      --pt-bg: rgba(255, 255, 255, 0.96);
      --pt-bg-subtle: #f4f6fa;
      --pt-bg-hover: rgba(15, 23, 42, 0.05);
      --pt-border: rgba(15, 23, 42, 0.12);
      --pt-text: #0f172a;
      --pt-muted: #64748b;
      --pt-accent: #2563eb;
      --pt-accent-soft: rgba(37, 99, 235, 0.12);
      --pt-focus: #d97706;
      --pt-focus-soft: rgba(217, 119, 6, 0.12);
      --pt-success: #16a34a;
      --pt-success-soft: rgba(22, 163, 74, 0.12);
      --pt-danger: #dc2626;
      --pt-shadow: 0 16px 40px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    @media (prefers-color-scheme: dark) {
      :host {
        --pt-bg: rgba(24, 28, 36, 0.96);
        --pt-bg-subtle: #222834;
        --pt-bg-hover: rgba(255, 255, 255, 0.07);
        --pt-border: rgba(255, 255, 255, 0.13);
        --pt-text: #f1f5f9;
        --pt-muted: #94a3b8;
        --pt-accent: #60a5fa;
        --pt-accent-soft: rgba(96, 165, 250, 0.16);
        --pt-focus: #fbbf24;
        --pt-focus-soft: rgba(251, 191, 36, 0.15);
        --pt-success: #4ade80;
        --pt-success-soft: rgba(74, 222, 128, 0.14);
        --pt-danger: #f87171;
        --pt-shadow: 0 18px 46px rgba(0, 0, 0, 0.55), 0 3px 12px rgba(0, 0, 0, 0.35);
      }
    }
    :host([data-theme="light"]) {
      --pt-bg: rgba(255, 255, 255, 0.96);
      --pt-bg-subtle: #f4f6fa;
      --pt-bg-hover: rgba(15, 23, 42, 0.05);
      --pt-border: rgba(15, 23, 42, 0.12);
      --pt-text: #0f172a;
      --pt-muted: #64748b;
      --pt-accent: #2563eb;
      --pt-accent-soft: rgba(37, 99, 235, 0.12);
      --pt-focus: #d97706;
      --pt-focus-soft: rgba(217, 119, 6, 0.12);
      --pt-success: #16a34a;
      --pt-success-soft: rgba(22, 163, 74, 0.12);
      --pt-danger: #dc2626;
      --pt-shadow: 0 16px 40px rgba(15, 23, 42, 0.18), 0 2px 8px rgba(15, 23, 42, 0.08);
    }
    :host([data-theme="dark"]) {
      --pt-bg: rgba(24, 28, 36, 0.96);
      --pt-bg-subtle: #222834;
      --pt-bg-hover: rgba(255, 255, 255, 0.07);
      --pt-border: rgba(255, 255, 255, 0.13);
      --pt-text: #f1f5f9;
      --pt-muted: #94a3b8;
      --pt-accent: #60a5fa;
      --pt-accent-soft: rgba(96, 165, 250, 0.16);
      --pt-focus: #fbbf24;
      --pt-focus-soft: rgba(251, 191, 36, 0.15);
      --pt-success: #4ade80;
      --pt-success-soft: rgba(74, 222, 128, 0.14);
      --pt-danger: #f87171;
      --pt-shadow: 0 18px 46px rgba(0, 0, 0, 0.55), 0 3px 12px rgba(0, 0, 0, 0.35);
    }
    * {
      box-sizing: border-box;
    }

    /* Subtle floating snap-to-edge peer dock (To-Do + Scratchpad) */
    .pt-edge-dock {
      position: fixed;
      pointer-events: auto;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 2px;
      background: var(--pt-bg);
      color: var(--pt-text);
      border: 1px solid var(--pt-border);
      box-shadow: 0 4px 14px rgba(15, 23, 42, 0.14);
      backdrop-filter: blur(10px);
      -webkit-backdrop-filter: blur(10px);
      opacity: 0.3;
      cursor: grab;
      user-select: none;
      touch-action: none;
      transition: opacity 0.18s ease, transform 0.18s ease, background-color 0.18s ease, border-color 0.18s ease;
    }
    .pt-edge-dock:hover,
    .pt-edge-dock:focus-within,
    .pt-edge-dock.is-open,
    .pt-edge-dock.is-dragging {
      opacity: 0.95;
      border-color: var(--pt-accent);
      outline: none;
    }
    .pt-edge-dock.is-dragging {
      cursor: grabbing;
      border-radius: 10px !important;
      transition: none;
      transform: scale(1.04);
    }
    .pt-edge-dock.edge-right {
      flex-direction: column;
      width: auto;
      min-width: 30px;
      padding: 5px 3px;
      border-right: none;
      border-radius: 10px 0 0 10px;
    }
    .pt-edge-dock.edge-left {
      flex-direction: column;
      width: auto;
      min-width: 30px;
      padding: 5px 3px;
      border-left: none;
      border-radius: 0 10px 10px 0;
    }
    .pt-edge-dock.edge-top {
      flex-direction: row;
      height: 30px;
      padding: 3px 6px;
      border-top: none;
      border-radius: 0 0 10px 10px;
    }
    .pt-edge-dock.edge-bottom {
      flex-direction: row;
      height: 30px;
      padding: 3px 6px;
      border-bottom: none;
      border-radius: 10px 10px 0 0;
    }
    .pt-edge-dock.is-hidden {
      display: none !important;
    }
    .pt-edge-dock.is-timer-running {
      opacity: 0.78;
      border-color: var(--pt-focus);
    }
    .pt-edge-dock.is-timer-paused {
      opacity: 0.65;
      border-color: var(--pt-border);
    }
    .pt-dock-divider {
      display: block;
      background: var(--pt-border);
      flex-shrink: 0;
    }
    .pt-edge-dock.edge-right .pt-dock-divider,
    .pt-edge-dock.edge-left .pt-dock-divider {
      width: 16px;
      height: 1px;
      margin: 2px 0;
    }
    .pt-edge-dock.edge-top .pt-dock-divider,
    .pt-edge-dock.edge-bottom .pt-dock-divider {
      width: 1px;
      height: 16px;
      margin: 0 2px;
    }
    .pt-dock-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 3px;
      border: none;
      background: transparent;
      color: var(--pt-text);
      border-radius: 7px;
      cursor: pointer;
      padding: 4px 3px;
      margin: 0;
      user-select: none;
      touch-action: none;
      transition: background-color 0.14s ease;
    }
    .pt-edge-dock.edge-right .pt-dock-btn,
    .pt-edge-dock.edge-left .pt-dock-btn {
      flex-direction: column;
      min-width: 24px;
      min-height: 24px;
    }
    .pt-edge-dock.edge-top .pt-dock-btn,
    .pt-edge-dock.edge-bottom .pt-dock-btn {
      flex-direction: row;
      min-width: 24px;
      height: 22px;
      padding: 2px 5px;
    }
    .pt-dock-btn:hover,
    .pt-dock-btn:focus-visible {
      background: var(--pt-bg-hover);
      outline: none;
    }
    .pt-dock-btn.is-active-mode {
      background: var(--pt-accent-soft);
    }
    .pt-edge-dock.is-dragging .pt-dock-btn {
      cursor: grabbing;
    }
    .pt-todo-handle-icon,
    .pt-notes-handle-icon {
      display: inline-flex;
      color: var(--pt-accent);
    }
    .pt-notes-handle-dot {
      width: 5px;
      height: 5px;
      border-radius: 999px;
      background: var(--pt-accent);
    }
    .pt-todo-handle-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 16px;
      height: 16px;
      padding: 0 4px;
      border-radius: 999px;
      background: var(--pt-accent);
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      line-height: 1;
    }
    .pt-todo-handle-timer {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      padding: 2px 4px;
      border-radius: 999px;
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
      font-size: 9.5px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      line-height: 1.1;
      white-space: nowrap;
    }
    .pt-todo-handle.is-timer-paused .pt-todo-handle-timer {
      background: var(--pt-bg-subtle);
      color: var(--pt-muted);
    }

    /* Drawer Panel */
    .pt-todo-drawer {
      position: fixed;
      pointer-events: auto;
      display: flex;
      flex-direction: column;
      background: var(--pt-bg);
      color: var(--pt-text);
      border: 1px solid var(--pt-border);
      border-radius: 14px;
      box-shadow: var(--pt-shadow);
      backdrop-filter: blur(16px);
      -webkit-backdrop-filter: blur(16px);
      overflow: hidden;
      opacity: 0;
      visibility: hidden;
      transition: transform 0.22s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.18s ease, visibility 0.18s ease;
    }
    .pt-todo-drawer.edge-right {
      top: 12px;
      bottom: 12px;
      right: 12px;
      width: min(360px, calc(100vw - 24px));
      transform: translateX(calc(100% + 24px));
    }
    .pt-todo-drawer.edge-left {
      top: 12px;
      bottom: 12px;
      left: 12px;
      width: min(360px, calc(100vw - 24px));
      transform: translateX(calc(-100% - 24px));
    }
    .pt-todo-drawer.edge-top {
      top: 12px;
      left: 50%;
      width: min(540px, calc(100vw - 24px));
      max-height: min(460px, calc(100vh - 24px));
      transform: translate(-50%, calc(-100% - 24px));
    }
    .pt-todo-drawer.edge-bottom {
      bottom: 12px;
      left: 50%;
      width: min(540px, calc(100vw - 24px));
      max-height: min(460px, calc(100vh - 24px));
      transform: translate(-50%, calc(100% + 24px));
    }
    .pt-todo-drawer.is-open {
      opacity: 1;
      visibility: visible;
    }
    .pt-todo-drawer.edge-right.is-open,
    .pt-todo-drawer.edge-left.is-open {
      transform: translateX(0);
    }
    .pt-todo-drawer.edge-top.is-open,
    .pt-todo-drawer.edge-bottom.is-open {
      transform: translate(-50%, 0);
    }

    /* Header */
    .pt-drawer-header {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 11px 12px;
      background: var(--pt-bg-subtle);
      border-bottom: 1px solid var(--pt-border);
      flex-shrink: 0;
    }
    .pt-drawer-title-group {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .pt-drawer-title-icon {
      display: inline-flex;
      color: var(--pt-accent);
    }
    .pt-drawer-title {
      font-size: 14px;
      font-weight: 700;
      margin: 0;
      letter-spacing: -0.01em;
    }
    .pt-drawer-count {
      font-size: 11px;
      font-weight: 700;
      padding: 1px 7px;
      border-radius: 999px;
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-drawer-tabs {
      display: inline-flex;
      align-items: center;
      gap: 2px;
      padding: 2px;
      border-radius: 8px;
      background: var(--pt-bg);
      border: 1px solid var(--pt-border);
    }
    .pt-tab-btn {
      border: none;
      background: transparent;
      color: var(--pt-muted);
      font-size: 11.5px;
      font-weight: 600;
      padding: 4px 9px;
      border-radius: 6px;
      cursor: pointer;
      font-family: inherit;
      transition: background-color 0.14s ease, color 0.14s ease;
    }
    .pt-tab-btn:hover {
      color: var(--pt-text);
    }
    .pt-tab-btn.is-active {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-header-actions {
      display: flex;
      align-items: center;
      gap: 2px;
      flex-shrink: 0;
    }
    .pt-icon-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 26px;
      height: 26px;
      border: 1px solid transparent;
      border-radius: 7px;
      background: transparent;
      color: var(--pt-muted);
      cursor: pointer;
      padding: 0;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .pt-icon-btn:hover {
      background: var(--pt-bg-hover);
      color: var(--pt-text);
    }
    .pt-icon-btn.is-active {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
      border-color: rgba(37, 99, 235, 0.25);
    }
    .pt-icon-btn.is-focus-active {
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
    }
    .pt-icon-btn.is-danger:hover {
      color: var(--pt-danger);
      background: rgba(220, 38, 38, 0.1);
    }

    /* Quick Settings Popover */
    .pt-settings-popover {
      position: absolute;
      top: 48px;
      right: 12px;
      width: 248px;
      background: var(--pt-bg);
      border: 1px solid var(--pt-border);
      border-radius: 10px;
      box-shadow: var(--pt-shadow);
      padding: 12px;
      z-index: 10;
      display: flex;
      flex-direction: column;
      gap: 10px;
      font-size: 12px;
    }
    .pt-settings-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pt-settings-label {
      font-weight: 600;
      color: var(--pt-text);
    }
    .pt-settings-sub {
      font-size: 11px;
      color: var(--pt-muted);
      margin-top: 2px;
    }
    .pt-edge-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 4px;
      margin-top: 5px;
    }
    .pt-edge-btn {
      border: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      padding: 5px 4px;
      border-radius: 6px;
      cursor: pointer;
      font-family: inherit;
    }
    .pt-edge-btn:hover {
      color: var(--pt-text);
      border-color: var(--pt-accent);
    }
    .pt-edge-btn.is-active {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
      border-color: var(--pt-accent);
    }
    .pt-toggle-input {
      accent-color: var(--pt-accent);
      width: 15px;
      height: 15px;
      cursor: pointer;
    }

    /* Quick Add Bar */
    .pt-composer {
      padding: 10px 12px;
      border-bottom: 1px solid var(--pt-border);
      display: flex;
      flex-direction: column;
      gap: 6px;
      flex-shrink: 0;
    }
    .pt-composer-row {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .pt-composer-input {
      flex: 1;
      min-width: 0;
      height: 32px;
      padding: 0 10px;
      border: 1px solid var(--pt-border);
      border-radius: 8px;
      background: var(--pt-bg-subtle);
      color: var(--pt-text);
      font-size: 12.5px;
      font-family: inherit;
      outline: none;
    }
    .pt-composer-input:focus {
      border-color: var(--pt-accent);
      background: var(--pt-bg);
    }
    .pt-add-btn {
      height: 32px;
      padding: 0 11px;
      border: none;
      border-radius: 8px;
      background: var(--pt-accent);
      color: #ffffff;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      flex-shrink: 0;
    }
    .pt-add-btn:hover {
      filter: brightness(1.06);
    }
    .pt-attached-chip {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      padding: 4px 8px;
      border-radius: 6px;
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
      font-size: 11px;
    }
    .pt-attached-text {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }

    /* Body */
    .pt-drawer-body {
      flex: 1;
      overflow-y: auto;
      padding: 10px 12px 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .pt-section-label {
      display: flex;
      align-items: center;
      justify-content: space-between;
      font-size: 10.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--pt-muted);
      padding: 2px 2px 4px;
    }
    .pt-section-label.is-focus {
      color: var(--pt-focus);
    }
    .pt-task-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .pt-task-row {
      display: flex;
      align-items: flex-start;
      gap: 8px;
      padding: 7px 8px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: transparent;
      transition: background-color 0.12s ease, border-color 0.12s ease;
    }
    .pt-task-row:hover {
      background: var(--pt-bg-hover);
      border-color: var(--pt-border);
    }
    .pt-task-row.is-focus {
      background: var(--pt-focus-soft);
      border-color: rgba(217, 119, 6, 0.25);
    }
    .pt-task-row.is-done {
      opacity: 0.72;
    }
    .pt-checkbox {
      width: 17px;
      height: 17px;
      margin-top: 1px;
      border-radius: 5px;
      border: 1.5px solid var(--pt-muted);
      background: transparent;
      color: #ffffff;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
      flex-shrink: 0;
      padding: 0;
    }
    .pt-checkbox:hover {
      border-color: var(--pt-accent);
    }
    .pt-checkbox.is-checked {
      background: var(--pt-success);
      border-color: var(--pt-success);
    }
    .pt-task-main {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 3px;
    }
    .pt-task-text {
      font-size: 13px;
      line-height: 1.4;
      color: var(--pt-text);
      word-break: break-word;
    }
    .pt-task-row.is-done .pt-task-text {
      text-decoration: line-through;
      color: var(--pt-muted);
    }
    .pt-task-edit-input {
      width: 100%;
      padding: 3px 6px;
      font-size: 13px;
      font-family: inherit;
      border: 1px solid var(--pt-accent);
      border-radius: 6px;
      background: var(--pt-bg);
      color: var(--pt-text);
      outline: none;
    }
    .pt-task-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      font-size: 10.5px;
      color: var(--pt-muted);
    }
    .pt-source-link {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      color: var(--pt-accent);
      text-decoration: none;
      max-width: 180px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pt-source-link:hover {
      text-decoration: underline;
    }
    .pt-task-actions {
      display: flex;
      align-items: center;
      gap: 1px;
      opacity: 0.45;
      transition: opacity 0.12s ease;
      flex-shrink: 0;
    }
    .pt-task-row:hover .pt-task-actions,
    .pt-task-row:focus-within .pt-task-actions,
    .pt-task-actions.has-active-focus {
      opacity: 1;
    }

    /* Completed Collapsible */
    .pt-completed-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding-top: 6px;
      border-top: 1px solid var(--pt-border);
    }
    .pt-collapse-btn {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      border: none;
      background: transparent;
      color: var(--pt-muted);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      padding: 3px 4px;
      border-radius: 6px;
      font-family: inherit;
    }
    .pt-collapse-btn:hover {
      color: var(--pt-text);
      background: var(--pt-bg-hover);
    }
    .pt-clear-done-btn {
      border: none;
      background: transparent;
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      padding: 3px 6px;
      border-radius: 6px;
      font-family: inherit;
    }
    .pt-clear-done-btn:hover {
      color: var(--pt-danger);
      background: rgba(220, 38, 38, 0.1);
    }

    /* Empty State */
    .pt-empty {
      padding: 28px 16px;
      text-align: center;
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 6px;
    }
    .pt-empty-title {
      font-size: 13.5px;
      font-weight: 700;
      color: var(--pt-text);
    }
    .pt-empty-desc {
      font-size: 12px;
      line-height: 1.5;
      color: var(--pt-muted);
      max-width: 260px;
    }

    /* Log View */
    .pt-log-summary {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--pt-muted);
      padding: 4px 6px;
      border-radius: 6px;
      background: var(--pt-bg-subtle);
    }
    .pt-log-row {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 8px;
      padding: 7px 6px;
      border-bottom: 1px solid var(--pt-border);
      font-size: 12px;
    }
    .pt-log-row:last-child {
      border-bottom: none;
    }
    .pt-log-left {
      display: flex;
      align-items: flex-start;
      gap: 7px;
      min-width: 0;
      flex: 1;
    }
    .pt-log-badge {
      font-size: 10px;
      font-weight: 700;
      padding: 1px 6px;
      border-radius: 999px;
      flex-shrink: 0;
      margin-top: 1px;
    }
    .pt-log-badge.is-created {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
    }
    .pt-log-badge.is-completed {
      background: var(--pt-success-soft);
      color: var(--pt-success);
    }
    .pt-log-badge.is-focused {
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
    }
    .pt-log-text {
      color: var(--pt-text);
      word-break: break-word;
      line-height: 1.4;
    }
    .pt-log-time {
      font-size: 10.5px;
      color: var(--pt-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }

    /* Compact Focus Timer Bar */
    .pt-timer-bar {
      padding: 8px 12px;
      border-bottom: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      display: flex;
      flex-direction: column;
      gap: 6px;
      flex-shrink: 0;
    }
    .pt-timer-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
    }
    .pt-timer-task {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      min-width: 0;
      flex: 1;
      font-size: 11.5px;
      font-weight: 600;
      color: var(--pt-muted);
    }
    .pt-timer-task.has-task {
      color: var(--pt-focus);
    }
    .pt-timer-task-label {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .pt-timer-presets {
      display: inline-flex;
      align-items: center;
      gap: 3px;
      flex-shrink: 0;
    }
    .pt-timer-preset {
      border: 1px solid var(--pt-border);
      background: var(--pt-bg);
      color: var(--pt-muted);
      font-size: 10.5px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 999px;
      cursor: pointer;
      font-family: inherit;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .pt-timer-preset:hover {
      color: var(--pt-text);
      border-color: var(--pt-focus);
    }
    .pt-timer-preset.is-active {
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
      border-color: var(--pt-focus);
    }
    .pt-timer-main {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .pt-timer-clock {
      font-size: 20px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      letter-spacing: 0.02em;
      color: var(--pt-text);
      line-height: 1.1;
    }
    .pt-timer-bar.is-running .pt-timer-clock {
      color: var(--pt-focus);
    }
    .pt-timer-controls {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex-shrink: 0;
    }
    .pt-timer-btn {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 26px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--pt-border);
      background: var(--pt-bg);
      color: var(--pt-text);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
    }
    .pt-timer-btn:hover {
      background: var(--pt-bg-hover);
    }
    .pt-timer-btn.is-primary {
      border-color: transparent;
      background: var(--pt-focus);
      color: #ffffff;
    }
    .pt-timer-btn.is-primary:hover {
      filter: brightness(1.06);
    }
    .pt-timer-complete {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 8px;
      background: var(--pt-success-soft);
      color: var(--pt-success);
      font-size: 11.5px;
      font-weight: 600;
    }
    .pt-timer-complete-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-shrink: 0;
    }
    .pt-task-row.is-timer-bound {
      border-color: rgba(217, 119, 6, 0.35);
    }
    .pt-icon-btn.is-timer-active {
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
    }

    /* Scratchpad (Notes) View */
    .pt-notes-view {
      flex: 1;
      display: flex;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;
    }
    .pt-notes-slots {
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 8px 12px;
      border-bottom: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .pt-slot-pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      height: 24px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid var(--pt-border);
      background: var(--pt-bg);
      color: var(--pt-muted);
      font-size: 11.5px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .pt-slot-pill:hover {
      color: var(--pt-text);
      border-color: var(--pt-accent);
    }
    .pt-slot-pill.is-active {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
      border-color: var(--pt-accent);
    }
    .pt-slot-close-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 14px;
      height: 14px;
      border: none;
      border-radius: 4px;
      background: transparent;
      color: inherit;
      cursor: pointer;
      padding: 0;
      opacity: 0.7;
    }
    .pt-slot-close-btn:hover {
      opacity: 1;
      background: var(--pt-bg-hover);
      color: var(--pt-danger);
    }
    .pt-slot-add-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 24px;
      height: 24px;
      border-radius: 7px;
      border: 1px dashed var(--pt-border);
      background: transparent;
      color: var(--pt-muted);
      cursor: pointer;
      padding: 0;
    }
    .pt-slot-add-btn:hover {
      color: var(--pt-accent);
      border-color: var(--pt-accent);
      background: var(--pt-accent-soft);
    }
    .pt-slot-rename-input {
      width: 68px;
      height: 24px;
      padding: 0 6px;
      border-radius: 7px;
      border: 1px solid var(--pt-accent);
      background: var(--pt-bg);
      color: var(--pt-text);
      font-size: 11.5px;
      font-weight: 600;
      font-family: inherit;
      outline: none;
    }
    .pt-notes-editor-wrap {
      flex: 1;
      display: flex;
      min-height: 0;
      padding: 10px 12px;
    }
    .pt-notes-textarea {
      flex: 1;
      width: 100%;
      height: 100%;
      min-height: 160px;
      resize: none;
      border: 1px solid var(--pt-border);
      border-radius: 10px;
      padding: 10px 12px;
      background: var(--pt-bg-subtle);
      color: var(--pt-text);
      font-size: 13px;
      line-height: 1.55;
      font-family: inherit;
      outline: none;
    }
    .pt-notes-textarea:focus {
      border-color: var(--pt-accent);
      background: var(--pt-bg);
    }
    .pt-notes-textarea.is-mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
      font-size: 12px;
    }
    .pt-notes-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 8px 12px 10px;
      border-top: 1px solid var(--pt-border);
      background: var(--pt-bg-subtle);
      flex-shrink: 0;
    }
    .pt-notes-actions {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      flex-wrap: wrap;
    }
    .pt-notes-tool-btn {
      height: 24px;
      padding: 0 8px;
      border-radius: 6px;
      border: 1px solid var(--pt-border);
      background: var(--pt-bg);
      color: var(--pt-muted);
      font-size: 11px;
      font-weight: 600;
      cursor: pointer;
      font-family: inherit;
      transition: background-color 0.12s ease, color 0.12s ease, border-color 0.12s ease;
    }
    .pt-notes-tool-btn:hover {
      color: var(--pt-text);
      border-color: var(--pt-accent);
    }
    .pt-notes-tool-btn.is-active {
      background: var(--pt-accent-soft);
      color: var(--pt-accent);
      border-color: var(--pt-accent);
    }
    .pt-notes-tool-btn.is-undo {
      background: var(--pt-focus-soft);
      color: var(--pt-focus);
      border-color: var(--pt-focus);
    }
    .pt-notes-tool-btn.is-danger:hover {
      color: var(--pt-danger);
      border-color: var(--pt-danger);
    }
    .pt-notes-meta {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 11px;
      color: var(--pt-muted);
      white-space: nowrap;
      flex-shrink: 0;
    }
    .pt-notes-status {
      font-weight: 600;
    }
    .pt-notes-status.is-error {
      color: var(--pt-danger);
    }
    .pt-notes-status.is-ok {
      color: var(--pt-success);
    }
  `;

  // DOM References
  let hostEl = null;
  let shadowRoot = null;
  let edgeDockEl = null;
  let dockDividerEl = null;
  let handleEl = null;
  let handleIconEl = null;
  let handleBadgeEl = null;
  let handleTimerEl = null;
  let notesHandleEl = null;
  let notesIconEl = null;
  let notesDotEl = null;
  let drawerEl = null;
  let titleIconEl = null;
  let titleEl = null;
  let countBadgeEl = null;
  let tabsEl = null;
  let tasksTabBtn = null;
  let logTabBtn = null;
  let peerSwitchBtn = null;
  let pinBtn = null;
  let settingsBtn = null;
  let closeBtn = null;
  let settingsPopoverEl = null;
  let composerEl = null;
  let composerInput = null;
  let composerFocusBtn = null;
  let composerAttachBtn = null;
  let composerAddBtn = null;
  let attachedChipEl = null;
  let timerBarEl = null;
  let timerClockEl = null;
  let drawerBodyEl = null;
  let notesViewEl = null;
  let notesSlotsBarEl = null;
  let notesTextareaEl = null;
  let notesCopyBtn = null;
  let notesJsonBtn = null;
  let notesMonoBtn = null;
  let notesClearBtn = null;
  let notesUndoBtn = null;
  let notesStatusEl = null;
  let notesStatsEl = null;

  let hoverOpenTimer = null;
  let hoverOpenMode = "todo";
  let timerIntervalId = null;
  let completingSessionId = null;
  const chimePlayedSessionIds = new Set();
  let dragState = null;
  let justDraggedAt = 0;
  let scratchpadSaveTimer = null;
  let scratchpadDirty = false;
  let notesFeedbackTimer = null;
  let notesUndoTimer = null;

  function syncThemeAttribute() {
    if (!hostEl) return;
    try {
      const docTheme = document.documentElement?.getAttribute("data-theme");
      if (docTheme === "dark" || docTheme === "light") {
        hostEl.setAttribute("data-theme", docTheme);
      } else {
        hostEl.removeAttribute("data-theme");
      }
    } catch {}
  }

  function clearHoverTimer() {
    if (hoverOpenTimer) {
      clearTimeout(hoverOpenTimer);
      hoverOpenTimer = null;
    }
  }

  function isEventInsideHost(e) {
    if (!hostEl) return false;
    if (e.target === hostEl) return true;
    if (typeof e.composedPath === "function") {
      const path = e.composedPath();
      if (Array.isArray(path) && path.includes(hostEl)) return true;
    }
    return false;
  }

  function applyHandlePosition() {
    if (!edgeDockEl) return;
    const edge = state.settings.edge;
    const ratio = state.settings.offsetRatio;
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;

    edgeDockEl.classList.remove("edge-top", "edge-bottom", "edge-left", "edge-right");
    edgeDockEl.classList.add(`edge-${edge}`);

    // Reset inline edges
    edgeDockEl.style.top = "";
    edgeDockEl.style.bottom = "";
    edgeDockEl.style.left = "";
    edgeDockEl.style.right = "";

    if (edge === "right" || edge === "left") {
      const dockH = 82;
      const topPx = Math.round(Math.min(Math.max(ratio * vh - dockH / 2, 12), Math.max(12, vh - dockH - 12)));
      edgeDockEl.style.top = `${topPx}px`;
      if (edge === "right") {
        edgeDockEl.style.right = "0px";
      } else {
        edgeDockEl.style.left = "0px";
      }
    } else {
      const dockW = 82;
      const leftPx = Math.round(Math.min(Math.max(ratio * vw - dockW / 2, 12), Math.max(12, vw - dockW - 12)));
      edgeDockEl.style.left = `${leftPx}px`;
      if (edge === "top") {
        edgeDockEl.style.top = "0px";
      } else {
        edgeDockEl.style.bottom = "0px";
      }
    }

    const hostDisabled = isHostDisabled(state.settings, getCurrentWebHostname());
    edgeDockEl.classList.toggle("is-hidden", hostDisabled && !state.isOpen);
    edgeDockEl.classList.toggle("is-open", state.isOpen);
    if (handleEl) {
      handleEl.classList.toggle("is-active-mode", state.isOpen && state.drawerMode === "todo");
    }
    if (notesHandleEl) {
      notesHandleEl.classList.toggle("is-active-mode", state.isOpen && state.drawerMode === "notes");
    }
  }

  function applyDrawerEdgeClass() {
    if (!drawerEl) return;
    drawerEl.classList.remove("edge-top", "edge-bottom", "edge-left", "edge-right");
    drawerEl.classList.add(`edge-${state.settings.edge}`);
    drawerEl.classList.toggle("is-open", state.isOpen);
  }

  function renderHandleBadge() {
    if (!handleBadgeEl || !countBadgeEl) return;
    const activeCount = state.todos.filter((t) => !t.done).length;
    if (activeCount > 0) {
      const text = activeCount > 99 ? "99+" : String(activeCount);
      handleBadgeEl.textContent = text;
      handleBadgeEl.style.display = "inline-flex";
      countBadgeEl.textContent = String(activeCount);
      countBadgeEl.style.display = state.drawerMode === "todo" ? "inline-flex" : "none";
    } else {
      handleBadgeEl.style.display = "none";
      countBadgeEl.style.display = "none";
    }

    if (handleTimerEl && handleEl) {
      const isRunning = state.timer.status === "running";
      const isPaused = state.timer.status === "paused";
      handleEl.classList.toggle("is-timer-running", isRunning);
      handleEl.classList.toggle("is-timer-paused", isPaused);
      if (edgeDockEl) {
        edgeDockEl.classList.toggle("is-timer-running", isRunning);
        edgeDockEl.classList.toggle("is-timer-paused", isPaused);
      }
      if (isRunning || isPaused) {
        handleTimerEl.textContent = formatTimerBadge(getTimerRemainingMs(state.timer));
        handleTimerEl.style.display = "inline-flex";
      } else {
        handleTimerEl.textContent = "";
        handleTimerEl.style.display = "none";
      }
    }

    if (notesDotEl) {
      const activeSlot = getActiveScratchpadSlot();
      const hasNote = Boolean(activeSlot && activeSlot.content && activeSlot.content.trim());
      notesDotEl.style.display = hasNote ? "block" : "none";
    }
  }

  function renderHeader() {
    const l = getL();
    const isNotes = state.drawerMode === "notes";
    if (titleIconEl) {
      titleIconEl.replaceChildren(isNotes ? iconNote(16) : iconCheckSquare(16));
    }
    if (titleEl) titleEl.textContent = isNotes ? l.notesTitle : l.title;
    if (drawerEl) {
      drawerEl.setAttribute("aria-label", isNotes ? l.notesTitle : "To-Do Drawer");
    }
    if (handleEl) handleEl.setAttribute("aria-label", l.handleAria);
    if (notesHandleEl) notesHandleEl.setAttribute("aria-label", l.notesHandleAria);
    if (tabsEl) {
      tabsEl.style.display = isNotes ? "none" : "inline-flex";
    }
    if (tasksTabBtn) {
      tasksTabBtn.textContent = l.tabTasks;
      tasksTabBtn.classList.toggle("is-active", state.activeTab === "tasks");
    }
    if (logTabBtn) {
      logTabBtn.textContent = l.tabLog;
      logTabBtn.classList.toggle("is-active", state.activeTab === "log");
    }
    if (peerSwitchBtn) {
      peerSwitchBtn.replaceChildren(isNotes ? iconCheckSquare(14) : iconNote(14));
      peerSwitchBtn.title = isNotes ? l.switchToTodoTitle : l.switchToNotesTitle;
      peerSwitchBtn.setAttribute("aria-label", peerSwitchBtn.title);
    }
    if (pinBtn) {
      pinBtn.classList.toggle("is-active", state.settings.pinned);
      pinBtn.title = state.settings.pinned ? l.unpinTitle : l.pinTitle;
      pinBtn.setAttribute("aria-label", pinBtn.title);
      pinBtn.setAttribute("aria-pressed", state.settings.pinned ? "true" : "false");
    }
    if (settingsBtn) {
      settingsBtn.classList.toggle("is-active", state.settingsPopoverOpen);
      settingsBtn.title = l.settingsTitle;
      settingsBtn.setAttribute("aria-label", l.settingsTitle);
    }
    if (closeBtn) {
      closeBtn.title = l.closeTitle;
      closeBtn.setAttribute("aria-label", l.closeTitle);
    }
  }

  function renderSettingsPopover() {
    if (!settingsPopoverEl) return;
    if (!state.settingsPopoverOpen) {
      settingsPopoverEl.style.display = "none";
      settingsPopoverEl.replaceChildren();
      return;
    }

    const l = getL();
    settingsPopoverEl.style.display = "flex";
    settingsPopoverEl.replaceChildren();

    // Hover open toggle
    const hoverRow = document.createElement("label");
    hoverRow.className = "pt-settings-row";
    hoverRow.style.cursor = "pointer";
    const hoverLabel = document.createElement("span");
    hoverLabel.className = "pt-settings-label";
    hoverLabel.textContent = l.settingsHoverLabel;
    const hoverInput = document.createElement("input");
    hoverInput.type = "checkbox";
    hoverInput.className = "pt-toggle-input";
    hoverInput.checked = Boolean(state.settings.hoverOpen);
    hoverInput.addEventListener("change", async () => {
      await persistSettings({ hoverOpen: hoverInput.checked });
    });
    hoverRow.appendChild(hoverLabel);
    hoverRow.appendChild(hoverInput);
    settingsPopoverEl.appendChild(hoverRow);

    // Quick Edge Dock buttons
    const dockWrap = document.createElement("div");
    const dockLabel = document.createElement("div");
    dockLabel.className = "pt-settings-label";
    dockLabel.textContent = l.settingsDockLabel;
    dockWrap.appendChild(dockLabel);

    const grid = document.createElement("div");
    grid.className = "pt-edge-grid";
    const edgeDefs = [
      { edge: "top", label: l.edgeTop },
      { edge: "bottom", label: l.edgeBottom },
      { edge: "left", label: l.edgeLeft },
      { edge: "right", label: l.edgeRight }
    ];
    for (const def of edgeDefs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `pt-edge-btn${state.settings.edge === def.edge ? " is-active" : ""}`;
      btn.textContent = def.label;
      btn.addEventListener("click", async () => {
        await persistSettings({ edge: def.edge });
        applyHandlePosition();
        applyDrawerEdgeClass();
        renderSettingsPopover();
      });
      grid.appendChild(btn);
    }
    dockWrap.appendChild(grid);
    settingsPopoverEl.appendChild(dockWrap);

    // Hide on this site toggle (http/https only)
    const hostname = getCurrentWebHostname();
    if (hostname) {
      const hostWrap = document.createElement("div");
      const hostRow = document.createElement("label");
      hostRow.className = "pt-settings-row";
      hostRow.style.cursor = "pointer";
      const hostLabel = document.createElement("span");
      hostLabel.className = "pt-settings-label";
      hostLabel.textContent = l.settingsHideSiteLabel(hostname);
      const hostInput = document.createElement("input");
      hostInput.type = "checkbox";
      hostInput.className = "pt-toggle-input";
      hostInput.checked = isHostDisabled(state.settings, hostname);
      hostInput.addEventListener("change", async () => {
        const nextSet = new Set(state.settings.disabledHosts || []);
        if (hostInput.checked) {
          nextSet.add(hostname);
        } else {
          nextSet.delete(hostname);
        }
        await persistSettings({ disabledHosts: Array.from(nextSet) });
        applyHandlePosition();
      });
      hostRow.appendChild(hostLabel);
      hostRow.appendChild(hostInput);
      hostWrap.appendChild(hostRow);

      const hint = document.createElement("div");
      hint.className = "pt-settings-sub";
      hint.textContent = l.settingsHideSiteHint;
      hostWrap.appendChild(hint);
      settingsPopoverEl.appendChild(hostWrap);
    }
  }

  function renderComposer() {
    if (!composerEl) return;
    const l = getL();
    composerEl.style.display = state.drawerMode === "todo" && state.activeTab === "tasks" ? "flex" : "none";
    if (composerInput) composerInput.placeholder = l.inputPlaceholder;
    if (composerAddBtn) composerAddBtn.textContent = l.addBtn;
    if (composerFocusBtn) {
      composerFocusBtn.title = l.focusToggleAddTitle;
      composerFocusBtn.setAttribute("aria-label", l.focusToggleAddTitle);
      composerFocusBtn.classList.toggle("is-focus-active", state.composeFocus);
      composerFocusBtn.replaceChildren(iconStar(state.composeFocus, 13));
    }
    if (composerAttachBtn) {
      composerAttachBtn.title = l.attachPageTitle;
      composerAttachBtn.setAttribute("aria-label", l.attachPageTitle);
      composerAttachBtn.classList.toggle("is-active", state.attachCurrentPage);
    }

    if (attachedChipEl) {
      if (state.attachCurrentPage) {
        attachedChipEl.style.display = "flex";
        attachedChipEl.replaceChildren();
        const textSpan = document.createElement("span");
        textSpan.className = "pt-attached-text";
        const pageTitle = (document.title || "").trim() || window.location.href;
        textSpan.textContent = `${l.attachedPrefix} ${pageTitle}`;
        const removeBtn = document.createElement("button");
        removeBtn.type = "button";
        removeBtn.className = "pt-icon-btn";
        removeBtn.style.width = "18px";
        removeBtn.style.height = "18px";
        removeBtn.setAttribute("aria-label", l.detachPageAria);
        removeBtn.appendChild(iconClose(11));
        removeBtn.addEventListener("click", () => {
          state.attachCurrentPage = false;
          renderComposer();
        });
        attachedChipEl.appendChild(textSpan);
        attachedChipEl.appendChild(removeBtn);
      } else {
        attachedChipEl.style.display = "none";
        attachedChipEl.replaceChildren();
      }
    }
  }

  function splitMultilineTodoText(rawText) {
    if (typeof rawText !== "string" || !/\r?\n/.test(rawText)) return [];
    const lines = rawText.split(/\r?\n/);
    const results = [];
    for (const line of lines) {
      let clean = line.trim();
      if (!clean) continue;
      // Strip common Markdown/bullet/numbered list prefixes (e.g., "- ", "* ", "- [ ] ", "1. ")
      clean = clean
        .replace(/^(?:[-*•・]|(?:\d+[.)]))\s+(?:\[[ xX]\]\s+)?/, "")
        .replace(/^\[[ xX]\]\s+/, "")
        .trim();
      if (!clean) continue;
      const hasBang = clean.startsWith("!");
      const text = (hasBang ? clean.slice(1) : clean).trim();
      if (text) {
        results.push({ text, focus: hasBang });
      }
    }
    return results;
  }

  async function handlePasteInComposer(e) {
    if (!composerInput) return;
    const pasted = e.clipboardData?.getData?.("text/plain") || "";
    const parsedLines = splitMultilineTodoText(pasted);
    if (parsedLines.length < 2) return;

    e.preventDefault();
    let sourceUrl = "";
    let sourceTitle = "";
    if (state.attachCurrentPage) {
      sourceUrl = sanitizeHttpUrl(window.location.href);
      sourceTitle = (document.title || "").trim();
    }

    const baseNow = Date.now();
    const newItems = parsedLines.map((entry, idx) => ({
      id: generateId(),
      text: entry.text,
      done: false,
      focus: Boolean(state.composeFocus || entry.focus),
      sourceUrl,
      sourceTitle,
      createdAt: baseNow + idx,
      completedAt: null
    }));

    composerInput.value = "";
    state.composeFocus = false;
    state.attachCurrentPage = false;

    await persistTodos([...newItems, ...state.todos]);
    renderAll();
    composerInput.focus();
  }

  async function handleAddFromComposer() {
    if (!composerInput) return;
    const raw = composerInput.value.trim();
    if (!raw) return;

    const hasBang = raw.startsWith("!");
    const text = (hasBang ? raw.slice(1) : raw).trim();
    if (!text) return;

    const focus = Boolean(state.composeFocus || hasBang);
    let sourceUrl = "";
    let sourceTitle = "";
    if (state.attachCurrentPage) {
      sourceUrl = sanitizeHttpUrl(window.location.href);
      sourceTitle = (document.title || "").trim();
    }

    const newItem = {
      id: generateId(),
      text,
      done: false,
      focus,
      sourceUrl,
      sourceTitle,
      createdAt: Date.now(),
      completedAt: null
    };

    composerInput.value = "";
    state.composeFocus = false;
    state.attachCurrentPage = false;

    await persistTodos([newItem, ...state.todos]);
    renderAll();
    composerInput.focus();
  }

  function renderTimerBar() {
    if (!timerBarEl) return;
    const l = getL();
    if (state.drawerMode !== "todo" || state.activeTab !== "tasks") {
      timerBarEl.style.display = "none";
      timerClockEl = null;
      return;
    }
    timerBarEl.style.display = "flex";
    timerBarEl.classList.toggle("is-running", state.timer.status === "running");
    timerBarEl.replaceChildren();
    timerClockEl = null;

    // Top row: Bound task label + presets + sound toggle
    const topRow = document.createElement("div");
    topRow.className = "pt-timer-top";

    const taskChip = document.createElement("div");
    const hasTask = Boolean(state.timer.taskText);
    taskChip.className = `pt-timer-task${hasTask ? " has-task" : ""}`;
    taskChip.appendChild(iconTimer(12));
    const taskLabel = document.createElement("span");
    taskLabel.className = "pt-timer-task-label";
    taskLabel.textContent = hasTask ? state.timer.taskText : l.focusSessionDefault;
    taskChip.appendChild(taskLabel);

    if (hasTask) {
      const unbindBtn = document.createElement("button");
      unbindBtn.type = "button";
      unbindBtn.className = "pt-icon-btn";
      unbindBtn.style.width = "18px";
      unbindBtn.style.height = "18px";
      unbindBtn.title = l.timerUnbindAria;
      unbindBtn.setAttribute("aria-label", l.timerUnbindAria);
      unbindBtn.appendChild(iconClose(11));
      unbindBtn.addEventListener("click", () => {
        unbindTimerTask();
      });
      taskChip.appendChild(unbindBtn);
    }

    const presetsWrap = document.createElement("div");
    presetsWrap.className = "pt-timer-presets";
    for (const min of TIMER_PRESETS_MIN) {
      const presetBtn = document.createElement("button");
      presetBtn.type = "button";
      presetBtn.className = `pt-timer-preset${state.timer.durationMin === min ? " is-active" : ""}`;
      presetBtn.textContent = `${min}m`;
      presetBtn.addEventListener("click", () => {
        resetFocusTimer(min);
      });
      presetsWrap.appendChild(presetBtn);
    }

    const soundBtn = document.createElement("button");
    soundBtn.type = "button";
    soundBtn.className = `pt-icon-btn${state.timer.soundEnabled ? " is-active" : ""}`;
    soundBtn.style.width = "22px";
    soundBtn.style.height = "22px";
    soundBtn.title = state.timer.soundEnabled ? l.timerSoundOnAria : l.timerSoundOffAria;
    soundBtn.setAttribute("aria-label", soundBtn.title);
    soundBtn.appendChild(state.timer.soundEnabled ? iconVolumeOn(12) : iconVolumeOff(12));
    soundBtn.addEventListener("click", () => {
      toggleTimerSound();
    });
    presetsWrap.appendChild(soundBtn);

    topRow.appendChild(taskChip);
    topRow.appendChild(presetsWrap);
    timerBarEl.appendChild(topRow);

    if (state.timer.status === "completed") {
      const banner = document.createElement("div");
      banner.className = "pt-timer-complete";

      const msg = document.createElement("span");
      msg.textContent = l.timerCompleteMsg(state.timer.durationMin);

      const completeActions = document.createElement("div");
      completeActions.className = "pt-timer-complete-actions";

      const restartBtn = document.createElement("button");
      restartBtn.type = "button";
      restartBtn.className = "pt-timer-btn is-primary";
      restartBtn.textContent = l.timerRestart;
      restartBtn.addEventListener("click", () => {
        startFocusTimer({
          durationMin: state.timer.durationMin,
          taskId: state.timer.taskId,
          taskText: state.timer.taskText
        });
      });

      const dismissBtn = document.createElement("button");
      dismissBtn.type = "button";
      dismissBtn.className = "pt-timer-btn";
      dismissBtn.textContent = l.timerDismiss;
      dismissBtn.addEventListener("click", () => {
        resetFocusTimer(state.timer.durationMin);
      });

      completeActions.appendChild(restartBtn);
      completeActions.appendChild(dismissBtn);
      banner.appendChild(msg);
      banner.appendChild(completeActions);
      timerBarEl.appendChild(banner);
      return;
    }

    // Main row: Digital clock + Start/Pause/Resume + Reset
    const mainRow = document.createElement("div");
    mainRow.className = "pt-timer-main";

    timerClockEl = document.createElement("div");
    timerClockEl.className = "pt-timer-clock";
    timerClockEl.textContent = formatTimerClock(getTimerRemainingMs(state.timer));

    const controls = document.createElement("div");
    controls.className = "pt-timer-controls";

    const primaryBtn = document.createElement("button");
    primaryBtn.type = "button";
    primaryBtn.className = "pt-timer-btn is-primary";

    if (state.timer.status === "running") {
      primaryBtn.appendChild(iconPause(11));
      const lbl = document.createElement("span");
      lbl.textContent = l.timerPause;
      primaryBtn.appendChild(lbl);
      primaryBtn.addEventListener("click", () => {
        pauseFocusTimer();
      });
    } else if (state.timer.status === "paused") {
      primaryBtn.appendChild(iconPlay(11));
      const lbl = document.createElement("span");
      lbl.textContent = l.timerResume;
      primaryBtn.appendChild(lbl);
      primaryBtn.addEventListener("click", () => {
        resumeFocusTimer();
      });
    } else {
      primaryBtn.appendChild(iconPlay(11));
      const lbl = document.createElement("span");
      lbl.textContent = l.timerStart;
      primaryBtn.appendChild(lbl);
      primaryBtn.addEventListener("click", () => {
        startFocusTimer({
          durationMin: state.timer.durationMin,
          taskId: state.timer.taskId,
          taskText: state.timer.taskText
        });
      });
    }
    controls.appendChild(primaryBtn);

    if (state.timer.status === "running" || state.timer.status === "paused") {
      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "pt-timer-btn";
      resetBtn.title = l.timerReset;
      resetBtn.setAttribute("aria-label", l.timerReset);
      resetBtn.appendChild(iconRotateCcw(11));
      const resetLbl = document.createElement("span");
      resetLbl.textContent = l.timerReset;
      resetBtn.appendChild(resetLbl);
      resetBtn.addEventListener("click", () => {
        resetFocusTimer(state.timer.durationMin);
      });
      controls.appendChild(resetBtn);
    }

    mainRow.appendChild(timerClockEl);
    mainRow.appendChild(controls);
    timerBarEl.appendChild(mainRow);
  }

  function createTaskRow(item) {
    const l = getL();
    const isBoundActive =
      !item.done &&
      state.timer.taskId === item.id &&
      (state.timer.status === "running" || state.timer.status === "paused");
    const row = document.createElement("div");
    row.className = `pt-task-row${item.focus && !item.done ? " is-focus" : ""}${isBoundActive ? " is-timer-bound" : ""}${item.done ? " is-done" : ""}`;

    const checkbox = document.createElement("button");
    checkbox.type = "button";
    checkbox.className = `pt-checkbox${item.done ? " is-checked" : ""}`;
    checkbox.setAttribute("aria-label", item.done ? l.markUndoneAria : l.markDoneAria);
    if (item.done) {
      checkbox.appendChild(iconCheck(11));
    }
    checkbox.addEventListener("click", async () => {
      const now = Date.now();
      const nextDone = !item.done;
      const next = state.todos.map((t) =>
        t.id === item.id
          ? { ...t, done: nextDone, focus: nextDone ? false : t.focus, completedAt: nextDone ? now : null }
          : t
      );
      await persistTodos(next);
      if (nextDone && state.timer?.taskId === item.id) {
        await persistTimer({ taskId: null, taskText: "" });
      }
      renderAll();
    });
    row.appendChild(checkbox);

    const main = document.createElement("div");
    main.className = "pt-task-main";

    if (state.editingTodoId === item.id) {
      const editInput = document.createElement("input");
      editInput.type = "text";
      editInput.className = "pt-task-edit-input";
      editInput.value = item.text;
      const commitEdit = async () => {
        const trimmed = editInput.value.trim();
        state.editingTodoId = null;
        if (trimmed && trimmed !== item.text) {
          const next = state.todos.map((t) => (t.id === item.id ? { ...t, text: trimmed } : t));
          await persistTodos(next);
        }
        renderAll();
      };
      editInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          commitEdit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          state.editingTodoId = null;
          renderAll();
        }
      });
      editInput.addEventListener("blur", () => {
        if (state.editingTodoId === item.id) {
          commitEdit();
        }
      });
      main.appendChild(editInput);
      setTimeout(() => {
        try {
          editInput.focus();
          editInput.select();
        } catch {}
      }, 0);
    } else {
      const textEl = document.createElement("div");
      textEl.className = "pt-task-text";
      textEl.textContent = item.text;
      textEl.addEventListener("dblclick", () => {
        if (!item.done) {
          state.editingTodoId = item.id;
          renderBody();
        }
      });
      main.appendChild(textEl);
    }

    const safeUrl = sanitizeHttpUrl(item.sourceUrl);
    const metaTime = item.done && item.completedAt ? formatLogTime(item.completedAt) : "";
    if (safeUrl || metaTime) {
      const meta = document.createElement("div");
      meta.className = "pt-task-meta";
      if (metaTime) {
        const timeSpan = document.createElement("span");
        timeSpan.textContent = metaTime;
        meta.appendChild(timeSpan);
      }
      if (safeUrl) {
        const link = document.createElement("a");
        link.className = "pt-source-link";
        link.href = safeUrl;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        link.title = l.openLinkTitle;
        link.appendChild(iconLink(11));
        const label = document.createElement("span");
        try {
          label.textContent = item.sourceTitle || new URL(safeUrl).hostname;
        } catch {
          label.textContent = item.sourceTitle || safeUrl;
        }
        link.appendChild(label);
        meta.appendChild(link);
      }
      main.appendChild(meta);
    }

    row.appendChild(main);

    const actions = document.createElement("div");
    actions.className = `pt-task-actions${item.focus && !item.done ? " has-active-focus" : ""}`;

    if (!item.done) {
      const timerBtn = document.createElement("button");
      timerBtn.type = "button";
      timerBtn.className = `pt-icon-btn pt-task-timer-btn${isBoundActive ? " is-timer-active" : ""}`;
      timerBtn.title = l.startTaskTimerAria;
      timerBtn.setAttribute("aria-label", l.startTaskTimerAria);
      timerBtn.appendChild(iconPlay(11));
      timerBtn.addEventListener("click", () => {
        startFocusTimer({
          durationMin: state.timer.durationMin || 25,
          taskId: item.id,
          taskText: item.text
        });
      });
      actions.appendChild(timerBtn);

      const focusBtn = document.createElement("button");
      focusBtn.type = "button";
      focusBtn.className = `pt-icon-btn${item.focus ? " is-focus-active" : ""}`;
      focusBtn.title = item.focus ? l.focusOffAria : l.focusOnAria;
      focusBtn.setAttribute("aria-label", focusBtn.title);
      focusBtn.appendChild(iconStar(item.focus, 13));
      focusBtn.addEventListener("click", async () => {
        const next = state.todos.map((t) => (t.id === item.id ? { ...t, focus: !t.focus } : t));
        await persistTodos(next);
        renderAll();
      });
      actions.appendChild(focusBtn);

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "pt-icon-btn";
      editBtn.title = l.editTaskAria;
      editBtn.setAttribute("aria-label", l.editTaskAria);
      editBtn.appendChild(iconEdit(13));
      editBtn.addEventListener("click", () => {
        state.editingTodoId = item.id;
        renderBody();
      });
      actions.appendChild(editBtn);
    }

    const delBtn = document.createElement("button");
    delBtn.type = "button";
    delBtn.className = "pt-icon-btn is-danger";
    delBtn.title = l.deleteTaskAria;
    delBtn.setAttribute("aria-label", l.deleteTaskAria);
    delBtn.appendChild(iconTrash(13));
    delBtn.addEventListener("click", async () => {
      const next = state.todos.filter((t) => t.id !== item.id);
      await persistTodos(next);
      renderAll();
    });
    actions.appendChild(delBtn);

    row.appendChild(actions);
    return row;
  }

  function renderTasksTab() {
    const l = getL();
    const focusItems = state.todos.filter((t) => !t.done && t.focus);
    const activeItems = state.todos.filter((t) => !t.done && !t.focus);
    const doneItems = state.todos.filter((t) => t.done);

    if (focusItems.length === 0 && activeItems.length === 0 && doneItems.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pt-empty";
      const emptyTitle = document.createElement("div");
      emptyTitle.className = "pt-empty-title";
      emptyTitle.textContent = l.emptyTitle;
      const emptyDesc = document.createElement("div");
      emptyDesc.className = "pt-empty-desc";
      emptyDesc.textContent = isMac ? l.emptyDescMac : l.emptyDesc;
      empty.appendChild(emptyTitle);
      empty.appendChild(emptyDesc);
      drawerBodyEl.appendChild(empty);
      return;
    }

    if (focusItems.length > 0) {
      const wrap = document.createElement("div");
      const label = document.createElement("div");
      label.className = "pt-section-label is-focus";
      label.textContent = l.sectionFocus;
      wrap.appendChild(label);

      const list = document.createElement("div");
      list.className = "pt-task-list";
      for (const item of focusItems) {
        list.appendChild(createTaskRow(item));
      }
      wrap.appendChild(list);
      drawerBodyEl.appendChild(wrap);
    }

    if (activeItems.length > 0) {
      const wrap = document.createElement("div");
      if (focusItems.length > 0) {
        const label = document.createElement("div");
        label.className = "pt-section-label";
        label.textContent = l.sectionActive;
        wrap.appendChild(label);
      }
      const list = document.createElement("div");
      list.className = "pt-task-list";
      for (const item of activeItems) {
        list.appendChild(createTaskRow(item));
      }
      wrap.appendChild(list);
      drawerBodyEl.appendChild(wrap);
    } else if (focusItems.length === 0 && doneItems.length > 0) {
      const empty = document.createElement("div");
      empty.className = "pt-empty";
      empty.style.padding = "18px 12px";
      const emptyTitle = document.createElement("div");
      emptyTitle.className = "pt-empty-title";
      emptyTitle.textContent = l.emptyTitle;
      empty.appendChild(emptyTitle);
      drawerBodyEl.appendChild(empty);
    }

    if (doneItems.length > 0) {
      const doneWrap = document.createElement("div");
      const header = document.createElement("div");
      header.className = "pt-completed-header";

      const collapseBtn = document.createElement("button");
      collapseBtn.type = "button";
      collapseBtn.className = "pt-collapse-btn";
      collapseBtn.appendChild(iconChevron(state.completedExpanded, 13));
      const labelSpan = document.createElement("span");
      labelSpan.textContent = l.completedHeader(doneItems.length);
      collapseBtn.appendChild(labelSpan);
      collapseBtn.addEventListener("click", () => {
        state.completedExpanded = !state.completedExpanded;
        renderBody();
      });

      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.className = "pt-clear-done-btn";
      clearBtn.textContent = l.clearDone;
      clearBtn.addEventListener("click", async () => {
        const next = state.todos.filter((t) => !t.done);
        await persistTodos(next);
        renderAll();
      });

      header.appendChild(collapseBtn);
      header.appendChild(clearBtn);
      doneWrap.appendChild(header);

      if (state.completedExpanded) {
        const list = document.createElement("div");
        list.className = "pt-task-list";
        list.style.marginTop = "6px";
        const sortedDone = [...doneItems].sort((a, b) => (b.completedAt || 0) - (a.completedAt || 0));
        for (const item of sortedDone) {
          list.appendChild(createTaskRow(item));
        }
        doneWrap.appendChild(list);
      }
      drawerBodyEl.appendChild(doneWrap);
    }
  }

  function renderLogTab() {
    const l = getL();
    const events = [];
    let createdCount = 0;
    let completedCount = 0;
    let focusedCount = 0;

    for (const item of state.todos) {
      if (typeof item.createdAt === "number" && Number.isFinite(item.createdAt)) {
        createdCount++;
        events.push({
          type: "created",
          text: item.text,
          ts: item.createdAt
        });
      }
      if (item.done && typeof item.completedAt === "number" && Number.isFinite(item.completedAt)) {
        completedCount++;
        events.push({
          type: "completed",
          text: item.text,
          ts: item.completedAt
        });
      }
    }

    for (const entry of dedupeFocusLogs(state.focusLogs)) {
      focusedCount++;
      events.push({
        type: "focused",
        text: entry.text || l.focusSessionDefault,
        durationMin: entry.durationMin,
        ts: entry.timestamp
      });
    }

    events.sort((a, b) => {
      if (b.ts !== a.ts) return b.ts - a.ts;
      if (a.type === b.type) return 0;
      if (a.type === "completed") return -1;
      if (b.type === "completed") return 1;
      if (a.type === "focused") return -1;
      return 1;
    });

    const summary = document.createElement("div");
    summary.className = "pt-log-summary";
    summary.textContent = l.logSummary(createdCount, completedCount, focusedCount);
    drawerBodyEl.appendChild(summary);

    if (events.length === 0) {
      const empty = document.createElement("div");
      empty.className = "pt-empty";
      const desc = document.createElement("div");
      desc.className = "pt-empty-desc";
      desc.textContent = l.logEmpty;
      empty.appendChild(desc);
      drawerBodyEl.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    for (const ev of events) {
      const row = document.createElement("div");
      row.className = "pt-log-row";

      const left = document.createElement("div");
      left.className = "pt-log-left";

      const badge = document.createElement("span");
      if (ev.type === "completed") {
        badge.className = "pt-log-badge is-completed";
        badge.textContent = l.logCompleted;
      } else if (ev.type === "focused") {
        badge.className = "pt-log-badge is-focused";
        badge.textContent = l.logFocused(ev.durationMin);
      } else {
        badge.className = "pt-log-badge is-created";
        badge.textContent = l.logCreated;
      }

      const textEl = document.createElement("span");
      textEl.className = "pt-log-text";
      textEl.textContent = ev.text;

      left.appendChild(badge);
      left.appendChild(textEl);

      const timeEl = document.createElement("span");
      timeEl.className = "pt-log-time";
      timeEl.textContent = formatLogTime(ev.ts);

      row.appendChild(left);
      row.appendChild(timeEl);
      list.appendChild(row);
    }
    drawerBodyEl.appendChild(list);
  }

  function setNotesFeedback(type, message, durationMs = 1600) {
    if (notesFeedbackTimer) {
      clearTimeout(notesFeedbackTimer);
      notesFeedbackTimer = null;
    }
    state.notesFeedback = { type, message };
    renderNotesFooter();
    notesFeedbackTimer = setTimeout(() => {
      notesFeedbackTimer = null;
      state.notesFeedback = null;
      renderNotesFooter();
    }, durationMs);
  }

  function clearUndoBackup() {
    if (notesUndoTimer) {
      clearTimeout(notesUndoTimer);
      notesUndoTimer = null;
    }
    state.lastClearedBackup = null;
  }

  function renderNotesSlots() {
    if (!notesSlotsBarEl) return;
    const l = getL();
    notesSlotsBarEl.replaceChildren();
    const slots = state.scratchpad.slots;
    const activeId = state.scratchpad.activeSlotId;

    for (const slot of slots) {
      const isActive = slot.id === activeId;
      if (state.editingSlotId === slot.id) {
        const renameInput = document.createElement("input");
        renameInput.type = "text";
        renameInput.className = "pt-slot-rename-input";
        renameInput.value = slot.title;
        renameInput.maxLength = 24;
        const commitRename = async () => {
          const nextTitle = renameInput.value.trim();
          state.editingSlotId = null;
          if (nextTitle && nextTitle !== slot.title) {
            const nextSlots = state.scratchpad.slots.map((s) =>
              s.id === slot.id ? { ...s, title: nextTitle } : s
            );
            await persistScratchpad({ ...state.scratchpad, slots: nextSlots });
          }
          renderNotesSlots();
        };
        renameInput.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commitRename();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            state.editingSlotId = null;
            renderNotesSlots();
          }
        });
        renameInput.addEventListener("blur", () => {
          if (state.editingSlotId === slot.id) {
            commitRename();
          }
        });
        notesSlotsBarEl.appendChild(renameInput);
        setTimeout(() => {
          try {
            renameInput.focus();
            renameInput.select();
          } catch {}
        }, 0);
        continue;
      }

      const pill = document.createElement("button");
      pill.type = "button";
      pill.className = `pt-slot-pill${isActive ? " is-active" : ""}`;
      pill.title = l.renameSlotHint;

      const labelSpan = document.createElement("span");
      labelSpan.textContent = slot.title;
      pill.appendChild(labelSpan);

      pill.addEventListener("click", async () => {
        if (slot.id === state.scratchpad.activeSlotId) return;
        await flushScratchpadSave();
        clearUndoBackup();
        state.notesFeedback = null;
        await persistScratchpad({ ...state.scratchpad, activeSlotId: slot.id });
        renderAll();
        setTimeout(() => {
          try {
            notesTextareaEl?.focus();
          } catch {}
        }, 0);
      });

      pill.addEventListener("dblclick", (e) => {
        e.preventDefault();
        state.editingSlotId = slot.id;
        renderNotesSlots();
      });

      if (isActive && slots.length > 1) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "pt-slot-close-btn";
        delBtn.title = l.deleteSlotAria;
        delBtn.setAttribute("aria-label", l.deleteSlotAria);
        delBtn.appendChild(iconClose(10));
        delBtn.addEventListener("click", async (e) => {
          e.stopPropagation();
          await flushScratchpadSave();
          clearUndoBackup();
          const idx = slots.findIndex((s) => s.id === slot.id);
          const nextSlots = slots.filter((s) => s.id !== slot.id);
          const fallbackSlot = nextSlots[Math.max(0, idx - 1)] || nextSlots[0];
          await persistScratchpad({
            ...state.scratchpad,
            activeSlotId: fallbackSlot.id,
            slots: nextSlots
          });
          renderAll();
        });
        pill.appendChild(delBtn);
      }

      notesSlotsBarEl.appendChild(pill);
    }

    if (slots.length < MAX_SCRATCHPAD_SLOTS) {
      const addSlotBtn = document.createElement("button");
      addSlotBtn.type = "button";
      addSlotBtn.className = "pt-slot-add-btn";
      addSlotBtn.title = l.addSlotTitle;
      addSlotBtn.setAttribute("aria-label", l.addSlotTitle);
      addSlotBtn.appendChild(iconPlus(12));
      addSlotBtn.addEventListener("click", async () => {
        if (state.scratchpad.slots.length >= MAX_SCRATCHPAD_SLOTS) return;
        await flushScratchpadSave();
        clearUndoBackup();
        const existingTitles = new Set(state.scratchpad.slots.map((s) => s.title));
        let num = state.scratchpad.slots.length + 1;
        while (existingTitles.has(`#${num}`)) num++;
        const newId = `slot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const newSlot = { id: newId, title: `#${num}`, content: "", updatedAt: Date.now() };
        await persistScratchpad({
          ...state.scratchpad,
          activeSlotId: newId,
          slots: [...state.scratchpad.slots, newSlot]
        });
        renderAll();
        setTimeout(() => {
          try {
            notesTextareaEl?.focus();
          } catch {}
        }, 0);
      });
      notesSlotsBarEl.appendChild(addSlotBtn);
    }
  }

  function renderNotesFooter() {
    const l = getL();
    const activeSlot = getActiveScratchpadSlot();
    const content = activeSlot ? activeSlot.content : "";

    if (notesCopyBtn) {
      notesCopyBtn.textContent = state.notesFeedback?.type === "copied" ? l.copiedBtn : l.copyBtn;
      notesCopyBtn.classList.toggle("is-active", state.notesFeedback?.type === "copied");
    }
    if (notesJsonBtn) {
      notesJsonBtn.textContent = l.jsonBtn;
    }
    if (notesMonoBtn) {
      notesMonoBtn.textContent = l.monoBtn;
      notesMonoBtn.classList.toggle("is-active", Boolean(state.scratchpad.mono));
      notesMonoBtn.setAttribute("aria-pressed", state.scratchpad.mono ? "true" : "false");
    }
    if (notesClearBtn) {
      notesClearBtn.textContent = l.clearBtn;
    }
    if (notesUndoBtn) {
      const canUndo = Boolean(state.lastClearedBackup && activeSlot && state.lastClearedBackup.slotId === activeSlot.id);
      notesUndoBtn.textContent = l.undoBtn;
      notesUndoBtn.style.display = canUndo ? "inline-flex" : "none";
    }
    if (notesStatusEl && notesStatsEl) {
      if (state.notesFeedback?.type === "error") {
        notesStatusEl.textContent = state.notesFeedback.message;
        notesStatusEl.className = "pt-notes-status is-error";
        notesStatusEl.style.display = "inline";
        notesStatsEl.style.display = "none";
      } else {
        notesStatusEl.textContent = "";
        notesStatusEl.style.display = "none";
        const lines = content === "" ? 0 : content.split(/\r?\n/).length;
        notesStatsEl.textContent = l.notesStats(lines, content.length);
        notesStatsEl.style.display = "inline";
      }
    }
  }

  function renderNotesView({ syncTextareaValue = true } = {}) {
    if (!notesViewEl) return;
    const isNotes = state.drawerMode === "notes";
    notesViewEl.style.display = isNotes ? "flex" : "none";
    if (!isNotes) return;

    const l = getL();
    const activeSlot = getActiveScratchpadSlot();
    renderNotesSlots();

    if (notesTextareaEl) {
      notesTextareaEl.placeholder = l.notesPlaceholder;
      notesTextareaEl.classList.toggle("is-mono", Boolean(state.scratchpad.mono));
      const nextVal = activeSlot ? activeSlot.content : "";
      if (syncTextareaValue && notesTextareaEl.value !== nextVal) {
        notesTextareaEl.value = nextVal;
      }
    }

    renderNotesFooter();
  }

  function renderBody() {
    if (!drawerBodyEl) return;
    if (state.drawerMode !== "todo") {
      drawerBodyEl.style.display = "none";
      return;
    }
    drawerBodyEl.style.display = "flex";
    drawerBodyEl.replaceChildren();
    if (state.activeTab === "log") {
      renderLogTab();
    } else {
      renderTasksTab();
    }
  }

  function renderAll({ syncTextareaValue = true } = {}) {
    syncThemeAttribute();
    applyHandlePosition();
    applyDrawerEdgeClass();
    renderHandleBadge();
    renderHeader();
    renderSettingsPopover();
    renderComposer();
    renderTimerBar();
    renderBody();
    renderNotesView({ syncTextareaValue });
  }

  function openDrawer({ byHover = false, mode } = {}) {
    clearHoverTimer();
    if (!hostEl) mountUi();
    if (mode === "notes" || mode === "todo") {
      state.drawerMode = mode;
    }
    state.isOpen = true;
    state.openedByHoverAt = byHover ? Date.now() : 0;
    renderAll();
    if (!byHover) {
      if (state.drawerMode === "notes" && notesTextareaEl) {
        setTimeout(() => {
          try {
            notesTextareaEl.focus();
          } catch {}
        }, 40);
      } else if (state.drawerMode === "todo" && composerInput && state.activeTab === "tasks") {
        setTimeout(() => {
          try {
            composerInput.focus();
          } catch {}
        }, 40);
      }
    }
  }

  function closeDrawer() {
    clearHoverTimer();
    flushScratchpadSave().catch(() => {});
    state.isOpen = false;
    state.settingsPopoverOpen = false;
    state.editingTodoId = null;
    state.editingSlotId = null;
    renderAll();
  }

  function toggleDrawer(mode = "todo") {
    if (state.isOpen && state.drawerMode === mode) {
      closeDrawer();
    } else {
      openDrawer({ byHover: false, mode });
    }
  }

  function mountUi() {
    if (hostEl && shadowRoot) return;
    const mountTarget = document.documentElement || document.body;
    if (!mountTarget) return;

    hostEl = document.getElementById(HOST_ID);
    if (!hostEl) {
      hostEl = document.createElement("div");
      hostEl.id = HOST_ID;
      mountTarget.appendChild(hostEl);
    }
    shadowRoot = hostEl.shadowRoot || hostEl.attachShadow({ mode: "open" });
    shadowRoot.replaceChildren();

    const styleEl = document.createElement("style");
    styleEl.textContent = SHADOW_STYLES;
    shadowRoot.appendChild(styleEl);

    // Subtle Peer-Level Edge Dock (To-Do + Scratchpad)
    edgeDockEl = document.createElement("div");
    edgeDockEl.id = "ptEdgeDock";
    edgeDockEl.className = "pt-edge-dock edge-right";

    handleEl = document.createElement("button");
    handleEl.type = "button";
    handleEl.className = "pt-dock-btn pt-todo-handle";
    handleIconEl = document.createElement("span");
    handleIconEl.className = "pt-todo-handle-icon";
    handleIconEl.appendChild(iconCheckSquare(14));
    handleBadgeEl = document.createElement("span");
    handleBadgeEl.className = "pt-todo-handle-badge";
    handleBadgeEl.style.display = "none";
    handleTimerEl = document.createElement("span");
    handleTimerEl.className = "pt-todo-handle-timer";
    handleTimerEl.style.display = "none";
    handleEl.appendChild(handleIconEl);
    handleEl.appendChild(handleBadgeEl);
    handleEl.appendChild(handleTimerEl);

    dockDividerEl = document.createElement("span");
    dockDividerEl.className = "pt-dock-divider";
    dockDividerEl.setAttribute("aria-hidden", "true");

    notesHandleEl = document.createElement("button");
    notesHandleEl.type = "button";
    notesHandleEl.className = "pt-dock-btn pt-notes-handle";
    notesIconEl = document.createElement("span");
    notesIconEl.className = "pt-notes-handle-icon";
    notesIconEl.appendChild(iconNote(14));
    notesDotEl = document.createElement("span");
    notesDotEl.className = "pt-notes-handle-dot";
    notesDotEl.style.display = "none";
    notesHandleEl.appendChild(notesIconEl);
    notesHandleEl.appendChild(notesDotEl);

    edgeDockEl.appendChild(handleEl);
    edgeDockEl.appendChild(dockDividerEl);
    edgeDockEl.appendChild(notesHandleEl);

    // Dock pointer drag + snap (works from either peer button)
    const startDockDrag = (e) => {
      if (e.button !== 0) return;
      clearHoverTimer();
      dragState = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        isDragging: false
      };
      try {
        edgeDockEl.setPointerCapture?.(e.pointerId);
      } catch {}
    };

    const moveDockDrag = (e) => {
      if (!dragState || dragState.pointerId !== e.pointerId) return;
      const dist = Math.hypot(e.clientX - dragState.startX, e.clientY - dragState.startY);
      if (!dragState.isDragging && dist >= DRAG_THRESHOLD_PX) {
        dragState.isDragging = true;
        clearHoverTimer();
        edgeDockEl.classList.add("is-dragging");
      }
      if (dragState.isDragging) {
        const vw = window.innerWidth || 1280;
        const vh = window.innerHeight || 800;
        const leftPx = Math.min(Math.max(e.clientX - 18, 6), Math.max(6, vw - 42));
        const topPx = Math.min(Math.max(e.clientY - 18, 6), Math.max(6, vh - 42));
        edgeDockEl.style.right = "";
        edgeDockEl.style.bottom = "";
        edgeDockEl.style.left = `${Math.round(leftPx)}px`;
        edgeDockEl.style.top = `${Math.round(topPx)}px`;
      }
    };

    const finishDrag = async (e) => {
      if (!dragState || dragState.pointerId !== e.pointerId) return;
      const wasDragging = dragState.isDragging;
      dragState = null;
      edgeDockEl.classList.remove("is-dragging");
      try {
        edgeDockEl.releasePointerCapture?.(e.pointerId);
      } catch {}

      if (wasDragging) {
        justDraggedAt = Date.now();
        const snapped = computeSnapPosition(
          e.clientX,
          e.clientY,
          window.innerWidth || 1280,
          window.innerHeight || 800
        );
        await persistSettings(snapped);
        applyHandlePosition();
        applyDrawerEdgeClass();
        renderSettingsPopover();
      }
    };

    edgeDockEl.addEventListener("pointerdown", startDockDrag);
    edgeDockEl.addEventListener("pointermove", moveDockDrag);
    edgeDockEl.addEventListener("pointerup", finishDrag);
    edgeDockEl.addEventListener("pointercancel", finishDrag);

    const handlePeerClick = (mode) => {
      if (Date.now() - justDraggedAt < 250) return;
      if (
        state.isOpen &&
        state.drawerMode === mode &&
        state.openedByHoverAt &&
        Date.now() - state.openedByHoverAt < HOVER_CLICK_GRACE_MS
      ) {
        state.openedByHoverAt = 0;
        if (mode === "notes") {
          notesTextareaEl?.focus();
        } else if (composerInput && state.activeTab === "tasks") {
          composerInput.focus();
        }
        return;
      }
      if (state.isOpen && state.drawerMode !== mode) {
        flushScratchpadSave().catch(() => {});
        openDrawer({ byHover: false, mode });
        return;
      }
      toggleDrawer(mode);
    };

    const handlePeerHoverEnter = (mode) => {
      if (!state.settings.hoverOpen || state.isOpen || dragState?.isDragging) return;
      clearHoverTimer();
      hoverOpenMode = mode;
      hoverOpenTimer = setTimeout(() => {
        if (!state.isOpen && !dragState?.isDragging) {
          openDrawer({ byHover: true, mode: hoverOpenMode });
        }
      }, state.settings.hoverDelayMs);
    };

    handleEl.addEventListener("click", () => handlePeerClick("todo"));
    handleEl.addEventListener("pointerenter", () => handlePeerHoverEnter("todo"));
    handleEl.addEventListener("pointerleave", () => clearHoverTimer());

    notesHandleEl.addEventListener("click", () => handlePeerClick("notes"));
    notesHandleEl.addEventListener("pointerenter", () => handlePeerHoverEnter("notes"));
    notesHandleEl.addEventListener("pointerleave", () => clearHoverTimer());

    shadowRoot.appendChild(edgeDockEl);

    // Drawer Panel
    drawerEl = document.createElement("aside");
    drawerEl.className = "pt-todo-drawer edge-right";
    drawerEl.setAttribute("role", "dialog");
    drawerEl.setAttribute("aria-label", "To-Do Drawer");

    // Header
    const header = document.createElement("div");
    header.className = "pt-drawer-header";

    const titleGroup = document.createElement("div");
    titleGroup.className = "pt-drawer-title-group";
    titleIconEl = document.createElement("span");
    titleIconEl.className = "pt-drawer-title-icon";
    titleIconEl.appendChild(iconCheckSquare(16));
    titleEl = document.createElement("h2");
    titleEl.className = "pt-drawer-title";
    countBadgeEl = document.createElement("span");
    countBadgeEl.className = "pt-drawer-count";
    countBadgeEl.style.display = "none";
    titleGroup.appendChild(titleIconEl);
    titleGroup.appendChild(titleEl);
    titleGroup.appendChild(countBadgeEl);

    tabsEl = document.createElement("div");
    tabsEl.className = "pt-drawer-tabs";
    tabsEl.setAttribute("role", "tablist");

    tasksTabBtn = document.createElement("button");
    tasksTabBtn.type = "button";
    tasksTabBtn.className = "pt-tab-btn is-active";
    tasksTabBtn.setAttribute("role", "tab");
    tasksTabBtn.addEventListener("click", () => {
      state.activeTab = "tasks";
      renderHeader();
      renderComposer();
      renderTimerBar();
      renderBody();
    });

    logTabBtn = document.createElement("button");
    logTabBtn.type = "button";
    logTabBtn.className = "pt-tab-btn";
    logTabBtn.setAttribute("role", "tab");
    logTabBtn.addEventListener("click", () => {
      state.activeTab = "log";
      renderHeader();
      renderComposer();
      renderTimerBar();
      renderBody();
    });
    tabsEl.appendChild(tasksTabBtn);
    tabsEl.appendChild(logTabBtn);

    const headerActions = document.createElement("div");
    headerActions.className = "pt-header-actions";

    peerSwitchBtn = document.createElement("button");
    peerSwitchBtn.type = "button";
    peerSwitchBtn.className = "pt-icon-btn pt-peer-switch-btn";
    peerSwitchBtn.appendChild(iconNote(14));
    peerSwitchBtn.addEventListener("click", async () => {
      await flushScratchpadSave();
      const nextMode = state.drawerMode === "notes" ? "todo" : "notes";
      openDrawer({ byHover: false, mode: nextMode });
    });

    pinBtn = document.createElement("button");
    pinBtn.type = "button";
    pinBtn.className = "pt-icon-btn";
    pinBtn.appendChild(iconPin(14));
    pinBtn.addEventListener("click", async () => {
      await persistSettings({ pinned: !state.settings.pinned });
      renderHeader();
    });

    settingsBtn = document.createElement("button");
    settingsBtn.type = "button";
    settingsBtn.className = "pt-icon-btn";
    settingsBtn.appendChild(iconSettings(14));
    settingsBtn.addEventListener("click", () => {
      state.settingsPopoverOpen = !state.settingsPopoverOpen;
      renderHeader();
      renderSettingsPopover();
    });

    closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "pt-icon-btn";
    closeBtn.appendChild(iconClose(14));
    closeBtn.addEventListener("click", () => closeDrawer());

    headerActions.appendChild(peerSwitchBtn);
    headerActions.appendChild(pinBtn);
    headerActions.appendChild(settingsBtn);
    headerActions.appendChild(closeBtn);

    settingsPopoverEl = document.createElement("div");
    settingsPopoverEl.className = "pt-settings-popover";
    settingsPopoverEl.style.display = "none";

    header.appendChild(titleGroup);
    header.appendChild(tabsEl);
    header.appendChild(headerActions);
    header.appendChild(settingsPopoverEl);
    drawerEl.appendChild(header);

    // Quick-Add Composer
    composerEl = document.createElement("div");
    composerEl.className = "pt-composer";

    const composerRow = document.createElement("div");
    composerRow.className = "pt-composer-row";

    composerInput = document.createElement("input");
    composerInput.type = "text";
    composerInput.className = "pt-composer-input";
    composerInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        handleAddFromComposer();
      }
    });
    composerInput.addEventListener("paste", (e) => {
      handlePasteInComposer(e).catch(() => {});
    });

    composerFocusBtn = document.createElement("button");
    composerFocusBtn.type = "button";
    composerFocusBtn.className = "pt-icon-btn";
    composerFocusBtn.appendChild(iconStar(false, 13));
    composerFocusBtn.addEventListener("click", () => {
      state.composeFocus = !state.composeFocus;
      renderComposer();
      composerInput.focus();
    });

    composerAttachBtn = document.createElement("button");
    composerAttachBtn.type = "button";
    composerAttachBtn.className = "pt-icon-btn";
    composerAttachBtn.appendChild(iconLink(13));
    composerAttachBtn.addEventListener("click", () => {
      state.attachCurrentPage = !state.attachCurrentPage;
      renderComposer();
      composerInput.focus();
    });

    composerAddBtn = document.createElement("button");
    composerAddBtn.type = "button";
    composerAddBtn.className = "pt-add-btn";
    composerAddBtn.addEventListener("click", () => handleAddFromComposer());

    composerRow.appendChild(composerInput);
    composerRow.appendChild(composerFocusBtn);
    composerRow.appendChild(composerAttachBtn);
    composerRow.appendChild(composerAddBtn);

    attachedChipEl = document.createElement("div");
    attachedChipEl.className = "pt-attached-chip";
    attachedChipEl.style.display = "none";

    composerEl.appendChild(composerRow);
    composerEl.appendChild(attachedChipEl);
    drawerEl.appendChild(composerEl);

    // Compact Focus Timer Bar
    timerBarEl = document.createElement("div");
    timerBarEl.className = "pt-timer-bar";
    drawerEl.appendChild(timerBarEl);

    // Scrollable Body
    drawerBodyEl = document.createElement("div");
    drawerBodyEl.className = "pt-drawer-body";
    drawerEl.appendChild(drawerBodyEl);

    // Scratchpad (Notes) View
    notesViewEl = document.createElement("div");
    notesViewEl.className = "pt-notes-view";
    notesViewEl.style.display = "none";

    notesSlotsBarEl = document.createElement("div");
    notesSlotsBarEl.className = "pt-notes-slots";
    notesViewEl.appendChild(notesSlotsBarEl);

    const editorWrap = document.createElement("div");
    editorWrap.className = "pt-notes-editor-wrap";

    notesTextareaEl = document.createElement("textarea");
    notesTextareaEl.className = "pt-notes-textarea";
    notesTextareaEl.spellcheck = false;
    notesTextareaEl.addEventListener("input", () => {
      const activeSlot = getActiveScratchpadSlot();
      if (!activeSlot) return;
      clearUndoBackup();
      if (state.notesFeedback?.type === "error") {
        state.notesFeedback = null;
      }
      const nextVal = notesTextareaEl.value;
      const now = Date.now();
      state.scratchpad = {
        ...state.scratchpad,
        slots: state.scratchpad.slots.map((s) =>
          s.id === activeSlot.id ? { ...s, content: nextVal, updatedAt: now } : s
        )
      };
      renderHandleBadge();
      renderNotesFooter();
      scheduleScratchpadSave();
    });
    notesTextareaEl.addEventListener("blur", () => {
      flushScratchpadSave().catch(() => {});
    });

    editorWrap.appendChild(notesTextareaEl);
    notesViewEl.appendChild(editorWrap);

    const notesFooter = document.createElement("div");
    notesFooter.className = "pt-notes-footer";

    const notesActions = document.createElement("div");
    notesActions.className = "pt-notes-actions";

    notesCopyBtn = document.createElement("button");
    notesCopyBtn.type = "button";
    notesCopyBtn.className = "pt-notes-tool-btn pt-notes-copy-btn";
    notesCopyBtn.addEventListener("click", async () => {
      const text = notesTextareaEl ? notesTextareaEl.value : getActiveScratchpadSlot()?.content || "";
      try {
        await navigator.clipboard?.writeText?.(text);
      } catch {}
      setNotesFeedback("copied", getL().copiedBtn, 1500);
    });

    notesJsonBtn = document.createElement("button");
    notesJsonBtn.type = "button";
    notesJsonBtn.className = "pt-notes-tool-btn pt-notes-json-btn";
    notesJsonBtn.addEventListener("click", async () => {
      const activeSlot = getActiveScratchpadSlot();
      if (!activeSlot) return;
      const rawText = notesTextareaEl ? notesTextareaEl.value : activeSlot.content;
      const res = formatJsonText(rawText);
      if (!res.ok) {
        setNotesFeedback("error", getL().jsonError, 2200);
        return;
      }
      clearUndoBackup();
      state.notesFeedback = null;
      const nextSlots = state.scratchpad.slots.map((s) =>
        s.id === activeSlot.id ? { ...s, content: res.formatted, updatedAt: Date.now() } : s
      );
      await persistScratchpad({ ...state.scratchpad, slots: nextSlots });
      renderAll();
    });

    notesMonoBtn = document.createElement("button");
    notesMonoBtn.type = "button";
    notesMonoBtn.className = "pt-notes-tool-btn pt-notes-mono-btn";
    notesMonoBtn.addEventListener("click", async () => {
      await flushScratchpadSave();
      await persistScratchpad({ ...state.scratchpad, mono: !state.scratchpad.mono });
      renderNotesView({ syncTextareaValue: false });
    });

    notesClearBtn = document.createElement("button");
    notesClearBtn.type = "button";
    notesClearBtn.className = "pt-notes-tool-btn is-danger pt-notes-clear-btn";
    notesClearBtn.addEventListener("click", async () => {
      const activeSlot = getActiveScratchpadSlot();
      if (!activeSlot) return;
      const currentContent = notesTextareaEl ? notesTextareaEl.value : activeSlot.content;
      if (!currentContent) return;
      clearUndoBackup();
      state.lastClearedBackup = { slotId: activeSlot.id, content: currentContent };
      notesUndoTimer = setTimeout(() => {
        notesUndoTimer = null;
        state.lastClearedBackup = null;
        renderNotesFooter();
      }, 5000);
      const nextSlots = state.scratchpad.slots.map((s) =>
        s.id === activeSlot.id ? { ...s, content: "", updatedAt: Date.now() } : s
      );
      await persistScratchpad({ ...state.scratchpad, slots: nextSlots });
      renderAll();
    });

    notesUndoBtn = document.createElement("button");
    notesUndoBtn.type = "button";
    notesUndoBtn.className = "pt-notes-tool-btn is-undo pt-notes-undo-btn";
    notesUndoBtn.style.display = "none";
    notesUndoBtn.addEventListener("click", async () => {
      const backup = state.lastClearedBackup;
      if (!backup) return;
      clearUndoBackup();
      const nextSlots = state.scratchpad.slots.map((s) =>
        s.id === backup.slotId ? { ...s, content: backup.content, updatedAt: Date.now() } : s
      );
      await persistScratchpad({
        ...state.scratchpad,
        activeSlotId: backup.slotId,
        slots: nextSlots
      });
      renderAll();
    });

    notesActions.appendChild(notesCopyBtn);
    notesActions.appendChild(notesJsonBtn);
    notesActions.appendChild(notesMonoBtn);
    notesActions.appendChild(notesClearBtn);
    notesActions.appendChild(notesUndoBtn);

    const notesMeta = document.createElement("div");
    notesMeta.className = "pt-notes-meta";
    notesStatusEl = document.createElement("span");
    notesStatusEl.className = "pt-notes-status";
    notesStatusEl.style.display = "none";
    notesStatsEl = document.createElement("span");
    notesStatsEl.className = "pt-notes-stats";
    notesMeta.appendChild(notesStatusEl);
    notesMeta.appendChild(notesStatsEl);

    notesFooter.appendChild(notesActions);
    notesFooter.appendChild(notesMeta);
    notesViewEl.appendChild(notesFooter);
    drawerEl.appendChild(notesViewEl);

    shadowRoot.appendChild(drawerEl);

    // Stop all key events from leaking out of Shadow DOM to host-page hotkey listeners
    // (e.g. GitHub's `s`/`/` search shortcuts, YouTube, Gmail), and handle Escape.
    drawerEl.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        if (state.settingsPopoverOpen) {
          e.preventDefault();
          state.settingsPopoverOpen = false;
          renderHeader();
          renderSettingsPopover();
          return;
        }
        if (state.editingTodoId || state.editingSlotId) {
          return;
        }
        e.preventDefault();
        closeDrawer();
      }
    });

    drawerEl.addEventListener("keyup", (e) => {
      e.stopPropagation();
    });

    drawerEl.addEventListener("keypress", (e) => {
      e.stopPropagation();
    });
  }

  // Click-outside auto-hide (capture phase, bypassed when Pinned)
  document.addEventListener("pointerdown", (e) => {
    if (!state.isOpen) return;
    if (isEventInsideHost(e)) return;
    if (state.settingsPopoverOpen) {
      state.settingsPopoverOpen = false;
      renderHeader();
      renderSettingsPopover();
    }
    if (!state.settings.pinned) {
      closeDrawer();
    }
  }, true);

  // Global Escape fallback
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.isOpen && !state.editingTodoId && !state.editingSlotId) {
      if (state.settingsPopoverOpen) {
        state.settingsPopoverOpen = false;
        renderHeader();
        renderSettingsPopover();
      } else {
        closeDrawer();
      }
    }
  });

  window.addEventListener("resize", () => {
    applyHandlePosition();
  });

  // Cross-tab storage sync
  if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== "local" || !changes) return;
      let changed = false;
      let scratchpadSyncOnly = false;

      if (changes[TODO_ITEMS_KEY]) {
        const nextRaw = changes[TODO_ITEMS_KEY].newValue;
        state.todos = Array.isArray(nextRaw) ? nextRaw.map(sanitizeTodoItem).filter(Boolean) : [];
        changed = true;
      }
      if (changes[TODO_SETTINGS_KEY]) {
        state.settings = normalizeSettings(changes[TODO_SETTINGS_KEY].newValue);
        changed = true;
      }
      if (changes[TODO_TIMER_KEY]) {
        state.timer = normalizeTodoTimer(changes[TODO_TIMER_KEY].newValue);
        syncTimerInterval();
        changed = true;
      }
      if (changes[TODO_FOCUS_LOG_KEY]) {
        state.focusLogs = dedupeFocusLogs(changes[TODO_FOCUS_LOG_KEY].newValue);
        changed = true;
      }
      if (changes[SCRATCHPAD_KEY] && !scratchpadDirty) {
        const nextPad = normalizeScratchpad(changes[SCRATCHPAD_KEY].newValue);
        const prevSlot = getActiveScratchpadSlot();
        const nextSlot = nextPad.slots.find((s) => s.id === nextPad.activeSlotId) || nextPad.slots[0];
        const isTextareaFocused = Boolean(shadowRoot && notesTextareaEl && shadowRoot.activeElement === notesTextareaEl);
        const sameSlotContent = Boolean(prevSlot && nextSlot && prevSlot.id === nextSlot.id && prevSlot.content === nextSlot.content);
        state.scratchpad = nextPad;
        if (!changed) {
          scratchpadSyncOnly = true;
        }
        changed = true;
        if (isTextareaFocused && sameSlotContent) {
          renderAll({ syncTextareaValue: false });
          return;
        }
      }
      if (changes[LANG_KEY]) {
        const nextLang = changes[LANG_KEY].newValue;
        if (nextLang === "ja" || nextLang === "en") {
          state.lang = nextLang;
          changed = true;
        }
      }

      if (changed) {
        renderAll({ syncTextareaValue: !scratchpadSyncOnly || !shadowRoot?.activeElement || shadowRoot.activeElement !== notesTextareaEl });
      }
    });
  }

  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.timer.status === "running") {
      onTimerTick();
    }
  });

  // Background command / runtime messaging
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "OPEN_TODO_DRAWER") {
        openDrawer({ byHover: false, mode: "todo" });
        sendResponse({ success: true });
      } else if (message.type === "OPEN_NOTES_DRAWER") {
        openDrawer({ byHover: false, mode: "notes" });
        sendResponse({ success: true });
      } else if (message.type === "TOGGLE_TODO_DRAWER") {
        toggleDrawer("todo");
        sendResponse({ success: true });
      }
    });
  }

  // Expose imperative API for overlay.js & New Tab
  window.__POWERLESS_TOY_TODO_DRAWER__ = {
    open: () => openDrawer({ byHover: false, mode: "todo" }),
    openNotes: () => openDrawer({ byHover: false, mode: "notes" }),
    close: () => closeDrawer(),
    toggle: () => toggleDrawer(state.isOpen ? state.drawerMode : "todo"),
    isOpen: () => state.isOpen
  };

  async function init() {
    await loadInitialState();
    mountUi();
    syncTimerInterval();
    renderAll();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => {
      init().catch(() => {});
    }, { once: true });
  } else {
    init().catch(() => {});
  }
})();
