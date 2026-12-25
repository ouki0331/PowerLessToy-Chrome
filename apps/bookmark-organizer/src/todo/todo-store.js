/**
 * Local-Only To-Do Store & Pure Helpers
 *
 * Isolation Guarantees:
 * - Stored exclusively in chrome.storage.local under TODO_ITEMS_KEY and TODO_SETTINGS_KEY.
 * - Completely isolated from bookmark IndexedDB/storage and backup exports.
 * - Strictly English (en) and Japanese (ja) labels only.
 */

export const TODO_ITEMS_KEY = "powerless_toy_todos_v1";
export const TODO_SETTINGS_KEY = "powerless_toy_todo_settings_v1";
export const TODO_TIMER_KEY = "powerless_toy_todo_timer_v1";
export const TODO_FOCUS_LOG_KEY = "powerless_toy_todo_focus_log_v1";
export const SCRATCHPAD_KEY = "powerless_toy_scratchpad_v1";
export const MAX_SCRATCHPAD_SLOTS = 8;

export const TODO_MESSAGE_TYPES = {
  LOAD: "TODO_LOAD",
  ADD: "TODO_ADD",
  TOGGLE: "TODO_TOGGLE",
  TOGGLE_FOCUS: "TODO_TOGGLE_FOCUS",
  UPDATE_TEXT: "TODO_UPDATE_TEXT",
  DELETE: "TODO_DELETE",
  CLEAR_COMPLETED: "TODO_CLEAR_COMPLETED",
  GET_SETTINGS: "TODO_GET_SETTINGS",
  SAVE_SETTINGS: "TODO_SAVE_SETTINGS",
  OPEN_DRAWER: "OPEN_TODO_DRAWER",
  TOGGLE_DRAWER: "TOGGLE_TODO_DRAWER",
  START_TIMER: "TODO_TIMER_START",
  OPEN_NOTES: "OPEN_NOTES_DRAWER",
  NOTE_APPEND: "NOTE_APPEND"
};

export const DEFAULT_SCRATCHPAD = {
  activeSlotId: "slot_1",
  mono: false,
  slots: [
    { id: "slot_1", title: "#1", content: "", updatedAt: 0 },
    { id: "slot_2", title: "#2", content: "", updatedAt: 0 },
    { id: "slot_3", title: "#3", content: "", updatedAt: 0 }
  ]
};

export const DEFAULT_TODO_TIMER = {
  status: "idle",
  durationMin: 25,
  remainingMs: 25 * 60 * 1000,
  endAt: null,
  taskId: null,
  taskText: "",
  soundEnabled: true,
  sessionId: null
};

export const VALID_DOCK_EDGES = ["top", "bottom", "left", "right"];

export const DEFAULT_TODO_SETTINGS = {
  edge: "right",
  offsetRatio: 0.35,
  hoverOpen: true,
  hoverDelayMs: 220,
  pinned: false,
  disabledHosts: []
};

const memoryStore = new Map();

export function _resetMemoryTodoStore() {
  memoryStore.clear();
}

async function readStorageKey(key) {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.get) {
    try {
      const res = await chrome.storage.local.get(key);
      return res?.[key];
    } catch {}
  }
  return memoryStore.get(key);
}

async function writeStorageKey(key, value) {
  if (typeof chrome !== "undefined" && chrome.storage?.local?.set) {
    try {
      await chrome.storage.local.set({ [key]: value });
      return;
    } catch {}
  }
  memoryStore.set(key, value);
}

function generateTodoId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `todo_${crypto.randomUUID()}`;
  }
  return `todo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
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
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : generateTodoId(),
    text,
    done,
    focus: Boolean(raw.focus),
    sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl.trim() : "",
    sourceTitle: typeof raw.sourceTitle === "string" ? raw.sourceTitle.trim() : "",
    createdAt,
    completedAt
  };
}

function clampOffsetRatio(ratio) {
  const num = Number(ratio);
  if (!Number.isFinite(num)) return DEFAULT_TODO_SETTINGS.offsetRatio;
  const clamped = Math.min(Math.max(num, 0.06), 0.94);
  return Math.round(clamped * 10000) / 10000;
}

export function normalizeTodoSettings(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_TODO_SETTINGS, disabledHosts: [] };
  }

  const edge = VALID_DOCK_EDGES.includes(raw.edge) ? raw.edge : DEFAULT_TODO_SETTINGS.edge;
  const offsetRatio = clampOffsetRatio(raw.offsetRatio);
  const hoverOpen = raw.hoverOpen !== false;
  const rawDelay = Number(raw.hoverDelayMs);
  const hoverDelayMs =
    Number.isFinite(rawDelay) && rawDelay >= 0 && rawDelay <= 2000
      ? Math.round(rawDelay)
      : DEFAULT_TODO_SETTINGS.hoverDelayMs;
  const pinned = Boolean(raw.pinned);

  const hostSet = new Set();
  if (Array.isArray(raw.disabledHosts)) {
    for (const entry of raw.disabledHosts) {
      const normalized = String(entry || "").trim().toLowerCase();
      if (normalized) hostSet.add(normalized);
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

/**
 * Parse terminal-style quick-add, focus timer, and scratchpad commands:
 * - "todo" -> { isTodoCommand: true, action: "open", text: "", focus: false }
 * - "todo <task>" / "todo: <task>" -> { isTodoCommand: true, action: "add", text, focus }
 * - "t <task>" -> { isTodoCommand: true, action: "add", text, focus }
 * - "focus" / "focus <minutes>" / "focus <minutes> <task>" -> { isTodoCommand: true, action: "focus", durationMin, text }
 * - "note" / "notes" -> { isTodoCommand: true, action: "openNotes", text: "" }
 * - "note <text>" / "n <text>" -> { isTodoCommand: true, action: "appendNote", text }
 * Prefixing task with "!" marks it as Focus (e.g. "t !fix build").
 */
export function parseTodoCommand(rawInput) {
  const emptyResult = {
    isTodoCommand: false,
    action: null,
    text: "",
    focus: false
  };

  if (typeof rawInput !== "string") return emptyResult;
  const trimmed = rawInput.trim();
  if (!trimmed) return emptyResult;

  if (/^notes?$/i.test(trimmed)) {
    return {
      isTodoCommand: true,
      action: "openNotes",
      text: ""
    };
  }

  const noteMatch = trimmed.match(/^notes?(?::|\s+)(.*)$/i);
  if (noteMatch) {
    const rest = (noteMatch[1] || "").trim();
    if (!rest) {
      return {
        isTodoCommand: true,
        action: "openNotes",
        text: ""
      };
    }
    return {
      isTodoCommand: true,
      action: "appendNote",
      text: rest
    };
  }

  const shortNoteMatch = trimmed.match(/^n\s+(.+)$/i);
  if (shortNoteMatch) {
    const rest = (shortNoteMatch[1] || "").trim();
    if (!rest) {
      return {
        isTodoCommand: true,
        action: "openNotes",
        text: ""
      };
    }
    return {
      isTodoCommand: true,
      action: "appendNote",
      text: rest
    };
  }

  if (/^focus$/i.test(trimmed)) {
    return {
      isTodoCommand: true,
      action: "focus",
      durationMin: DEFAULT_TODO_TIMER.durationMin,
      text: ""
    };
  }

  const focusMatch = trimmed.match(/^focus(?::|\s+)(.*)$/i);
  if (focusMatch) {
    const rest = (focusMatch[1] || "").trim();
    if (!rest) {
      return {
        isTodoCommand: true,
        action: "focus",
        durationMin: DEFAULT_TODO_TIMER.durationMin,
        text: ""
      };
    }
    const numPrefix = rest.match(/^(\d+)(?:\s+(.*))?$/);
    if (numPrefix) {
      const parsedMin = Number(numPrefix[1]);
      const durationMin = parsedMin >= 1 ? Math.min(parsedMin, 180) : DEFAULT_TODO_TIMER.durationMin;
      const text = (numPrefix[2] || "").trim();
      return {
        isTodoCommand: true,
        action: "focus",
        durationMin,
        text
      };
    }
    return {
      isTodoCommand: true,
      action: "focus",
      durationMin: DEFAULT_TODO_TIMER.durationMin,
      text: rest
    };
  }

  if (/^todo$/i.test(trimmed)) {
    return {
      isTodoCommand: true,
      action: "open",
      text: "",
      focus: false
    };
  }

  const todoMatch = trimmed.match(/^todo(?::|\s+)(.*)$/i);
  if (todoMatch) {
    const rest = (todoMatch[1] || "").trim();
    if (!rest) {
      return {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      };
    }
    const focus = rest.startsWith("!");
    const text = (focus ? rest.slice(1) : rest).trim();
    if (!text) {
      return {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      };
    }
    return {
      isTodoCommand: true,
      action: "add",
      text,
      focus
    };
  }

  const shortMatch = trimmed.match(/^t\s+(.+)$/i);
  if (shortMatch) {
    const rest = (shortMatch[1] || "").trim();
    const focus = rest.startsWith("!");
    const text = (focus ? rest.slice(1) : rest).trim();
    if (!text) {
      return {
        isTodoCommand: true,
        action: "open",
        text: "",
        focus: false
      };
    }
    return {
      isTodoCommand: true,
      action: "add",
      text,
      focus
    };
  }

  return emptyResult;
}

/**
 * Compute nearest viewport edge and normalized offset ratio (0.06..0.94)
 * from pointer/handle center coordinates (x, y) inside viewport (w, h).
 */
export function computeSnapPosition(x, y, w, h) {
  const width = Number(w);
  const height = Number(h);
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { edge: DEFAULT_TODO_SETTINGS.edge, offsetRatio: DEFAULT_TODO_SETTINGS.offsetRatio };
  }

  const cx = Math.min(Math.max(Number(x) || 0, 0), width);
  const cy = Math.min(Math.max(Number(y) || 0, 0), height);

  const distances = [
    { edge: "right", dist: width - cx, ratio: cy / height },
    { edge: "left", dist: cx, ratio: cy / height },
    { edge: "top", dist: cy, ratio: cx / width },
    { edge: "bottom", dist: height - cy, ratio: cx / width }
  ];

  distances.sort((a, b) => a.dist - b.dist);
  const best = distances[0];

  return {
    edge: best.edge,
    offsetRatio: clampOffsetRatio(best.ratio)
  };
}

/**
 * Check if the floating handle should be hidden on the given hostname.
 */
export function isHostDisabled(settings, hostname) {
  const host = String(hostname || "").trim().toLowerCase();
  if (!host || !settings || !Array.isArray(settings.disabledHosts)) {
    return false;
  }
  return settings.disabledHosts.some((entry) => String(entry || "").trim().toLowerCase() === host);
}

/**
 * Format timestamp for activity log & completed items (EN / JA only).
 */
export function formatTodoLogTime(ts, lang = "en", nowMs = Date.now()) {
  if (typeof ts !== "number" || !Number.isFinite(ts) || ts <= 0) {
    return "";
  }

  const d = new Date(ts);
  const now = new Date(nowMs);
  const pad = (n) => String(n).padStart(2, "0");
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const startOfDay = (dt) => new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  const isJa = lang === "ja";

  if (diffDays === 0) {
    return isJa ? `今日 ${hhmm}` : `Today ${hhmm}`;
  }
  if (diffDays === 1) {
    return isJa ? `昨日 ${hhmm}` : `Yesterday ${hhmm}`;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${hhmm}`;
  }
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

function clampTimerDurationMin(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return DEFAULT_TODO_TIMER.durationMin;
  return Math.min(Math.max(Math.round(num), 1), 180);
}

function generateFocusSessionId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `focus_${crypto.randomUUID()}`;
  }
  return `focus_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export function normalizeTodoTimer(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_TODO_TIMER };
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

  const taskId = typeof raw.taskId === "string" && raw.taskId.trim() ? raw.taskId.trim() : null;
  const taskText = typeof raw.taskText === "string" ? raw.taskText.trim() : "";
  const soundEnabled = raw.soundEnabled !== false;
  const sessionId =
    typeof raw.sessionId === "string" && raw.sessionId.trim() ? raw.sessionId.trim() : null;

  return {
    status,
    durationMin,
    remainingMs,
    endAt,
    taskId,
    taskText,
    soundEnabled,
    sessionId
  };
}

export function getTimerRemainingMs(timer, now = Date.now()) {
  if (!timer || typeof timer !== "object") {
    return DEFAULT_TODO_TIMER.remainingMs;
  }
  if (timer.status === "completed") {
    return 0;
  }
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

export function formatTimerBadge(remainingMs) {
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

export function formatTimerClock(remainingMs) {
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

/**
 * Build chronological activity log entries (newest first) from todo items and focus logs.
 */
export function buildTodoActivityLog(items, focusLogs = []) {
  const events = [];

  if (Array.isArray(items)) {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      if (typeof item.createdAt === "number" && Number.isFinite(item.createdAt)) {
        events.push({
          id: `${item.id}:created`,
          todoId: item.id,
          type: "created",
          text: item.text,
          ts: item.createdAt,
          done: Boolean(item.done),
          focus: Boolean(item.focus)
        });
      }
      if (item.done && typeof item.completedAt === "number" && Number.isFinite(item.completedAt)) {
        events.push({
          id: `${item.id}:completed`,
          todoId: item.id,
          type: "completed",
          text: item.text,
          ts: item.completedAt,
          done: true,
          focus: Boolean(item.focus)
        });
      }
    }
  }

  if (Array.isArray(focusLogs)) {
    const seenSessions = new Set();
    for (const entry of focusLogs) {
      const sanitized = sanitizeFocusLogEntry(entry);
      if (!sanitized || seenSessions.has(sanitized.sessionId)) continue;
      seenSessions.add(sanitized.sessionId);
      events.push({
        id: sanitized.id,
        sessionId: sanitized.sessionId,
        todoId: sanitized.taskId,
        type: "focused",
        text: sanitized.text,
        durationMin: sanitized.durationMin,
        ts: sanitized.timestamp,
        timestamp: sanitized.timestamp
      });
    }
  }

  events.sort((a, b) => {
    const aTs = a.ts ?? a.timestamp ?? 0;
    const bTs = b.ts ?? b.timestamp ?? 0;
    if (bTs !== aTs) return bTs - aTs;
    if (a.type === b.type) return 0;
    if (a.type === "completed") return -1;
    if (b.type === "completed") return 1;
    if (a.type === "focused") return -1;
    return 1;
  });

  return events;
}

export async function loadTodos() {
  const raw = await readStorageKey(TODO_ITEMS_KEY);
  if (!Array.isArray(raw)) return [];
  const clean = [];
  for (const entry of raw) {
    const sanitized = sanitizeTodoItem(entry);
    if (sanitized) clean.push(sanitized);
  }
  return clean;
}

export async function saveTodos(items) {
  const clean = [];
  if (Array.isArray(items)) {
    for (const entry of items) {
      const sanitized = sanitizeTodoItem(entry);
      if (sanitized) clean.push(sanitized);
    }
  }
  await writeStorageKey(TODO_ITEMS_KEY, clean);
  return clean;
}

export async function addTodo(input) {
  const payload = typeof input === "string" ? { text: input } : (input || {});
  const text = typeof payload.text === "string" ? payload.text.trim() : "";
  if (!text) return null;

  const now = typeof payload.createdAt === "number" && Number.isFinite(payload.createdAt)
    ? payload.createdAt
    : Date.now();

  const item = sanitizeTodoItem({
    id: payload.id || generateTodoId(),
    text,
    done: false,
    focus: Boolean(payload.focus),
    sourceUrl: typeof payload.sourceUrl === "string" ? payload.sourceUrl.trim() : "",
    sourceTitle: typeof payload.sourceTitle === "string" ? payload.sourceTitle.trim() : "",
    createdAt: now,
    completedAt: null
  });

  const existing = await loadTodos();
  const next = [item, ...existing];
  await saveTodos(next);
  return item;
}

export async function toggleTodo(id) {
  if (!id) return null;
  const items = await loadTodos();
  let updated = null;
  const now = Date.now();

  const next = items.map((item) => {
    if (item.id !== id) return item;
    const nextDone = !item.done;
    updated = {
      ...item,
      done: nextDone,
      focus: nextDone ? false : item.focus,
      completedAt: nextDone ? now : null
    };
    return updated;
  });

  if (!updated) return null;
  await saveTodos(next);

  if (updated.done) {
    const timer = await loadTodoTimer();
    if (timer && timer.taskId === id) {
      await saveTodoTimer({ taskId: null, taskText: "" });
    }
  }
  return updated;
}

export async function toggleFocusTodo(id) {
  if (!id) return null;
  const items = await loadTodos();
  let updated = null;

  const next = items.map((item) => {
    if (item.id !== id) return item;
    updated = {
      ...item,
      focus: !item.focus
    };
    return updated;
  });

  if (!updated) return null;
  await saveTodos(next);
  return updated;
}

export async function updateTodoText(id, newText) {
  const trimmed = typeof newText === "string" ? newText.trim() : "";
  if (!id || !trimmed) return null;

  const items = await loadTodos();
  let updated = null;

  const next = items.map((item) => {
    if (item.id !== id) return item;
    updated = {
      ...item,
      text: trimmed
    };
    return updated;
  });

  if (!updated) return null;
  await saveTodos(next);
  return updated;
}

export async function deleteTodo(id) {
  if (!id) return false;
  const items = await loadTodos();
  const next = items.filter((item) => item.id !== id);
  if (next.length === items.length) return false;
  await saveTodos(next);
  return true;
}

export async function clearCompletedTodos() {
  const items = await loadTodos();
  const next = items.filter((item) => !item.done);
  const removedCount = items.length - next.length;
  if (removedCount > 0) {
    await saveTodos(next);
  }
  return { removedCount, items: next };
}

export async function loadTodoSettings() {
  const raw = await readStorageKey(TODO_SETTINGS_KEY);
  return normalizeTodoSettings(raw);
}

export async function saveTodoSettings(patch) {
  const current = await loadTodoSettings();
  const merged = normalizeTodoSettings({
    ...current,
    ...(patch && typeof patch === "object" ? patch : {})
  });
  await writeStorageKey(TODO_SETTINGS_KEY, merged);
  return merged;
}

export async function loadTodoTimer() {
  const raw = await readStorageKey(TODO_TIMER_KEY);
  return normalizeTodoTimer(raw);
}

export async function saveTodoTimer(nextOrPatch) {
  const current = await loadTodoTimer();
  const merged = normalizeTodoTimer({
    ...current,
    ...(nextOrPatch && typeof nextOrPatch === "object" ? nextOrPatch : {})
  });
  await writeStorageKey(TODO_TIMER_KEY, merged);
  return merged;
}

export async function startTodoTimer(options = {}, now = Date.now()) {
  const current = await loadTodoTimer();
  const durationMin =
    options && options.durationMin !== undefined
      ? clampTimerDurationMin(options.durationMin)
      : current.durationMin;
  const remainingMs = durationMin * 60 * 1000;
  const next = normalizeTodoTimer({
    status: "running",
    durationMin,
    remainingMs,
    endAt: now + remainingMs,
    taskId: options && typeof options.taskId === "string" && options.taskId.trim() ? options.taskId.trim() : null,
    taskText: options && typeof options.taskText === "string" ? options.taskText.trim() : "",
    soundEnabled:
      options && options.soundEnabled !== undefined ? Boolean(options.soundEnabled) : current.soundEnabled,
    sessionId: generateFocusSessionId()
  });
  await writeStorageKey(TODO_TIMER_KEY, next);
  return next;
}

export async function pauseTodoTimer(now = Date.now()) {
  const current = await loadTodoTimer();
  if (current.status !== "running") return current;
  const remainingMs = getTimerRemainingMs(current, now);
  if (remainingMs <= 0) {
    return await completeTodoTimer(now);
  }
  return await saveTodoTimer({
    status: "paused",
    remainingMs,
    endAt: null
  });
}

export async function resumeTodoTimer(now = Date.now()) {
  const current = await loadTodoTimer();
  if (current.status !== "paused") return current;
  const remainingMs = getTimerRemainingMs(current, now);
  if (remainingMs <= 0) {
    return await completeTodoTimer(now);
  }
  return await saveTodoTimer({
    status: "running",
    remainingMs,
    endAt: now + remainingMs
  });
}

export async function resetTodoTimer(durationMin) {
  const current = await loadTodoTimer();
  const nextDuration =
    durationMin !== undefined ? clampTimerDurationMin(durationMin) : current.durationMin;
  return await saveTodoTimer({
    status: "idle",
    durationMin: nextDuration,
    remainingMs: nextDuration * 60 * 1000,
    endAt: null,
    sessionId: null
  });
}

export async function loadFocusLogs() {
  const raw = await readStorageKey(TODO_FOCUS_LOG_KEY);
  if (!Array.isArray(raw)) return [];
  const clean = [];
  const seenSessions = new Set();
  for (const entry of raw) {
    const sanitized = sanitizeFocusLogEntry(entry);
    if (!sanitized || seenSessions.has(sanitized.sessionId)) continue;
    seenSessions.add(sanitized.sessionId);
    clean.push(sanitized);
  }
  return clean;
}

export async function appendFocusLog(entry) {
  const sanitized = sanitizeFocusLogEntry(entry);
  if (!sanitized) return null;
  const existing = await loadFocusLogs();
  const duplicate = existing.find((item) => item.sessionId === sanitized.sessionId);
  if (duplicate) {
    return duplicate;
  }
  const next = [sanitized, ...existing].slice(0, 200);
  await writeStorageKey(TODO_FOCUS_LOG_KEY, next);
  return sanitized;
}

export async function clearFocusLogs() {
  await writeStorageKey(TODO_FOCUS_LOG_KEY, []);
  return [];
}

export async function completeTodoTimer(now = Date.now()) {
  const current = await loadTodoTimer();
  if (current.status === "completed") {
    return current;
  }
  const completedTimer = normalizeTodoTimer({
    ...current,
    status: "completed",
    remainingMs: 0,
    endAt: null
  });
  await writeStorageKey(TODO_TIMER_KEY, completedTimer);
  if (current.sessionId) {
    await appendFocusLog({
      sessionId: current.sessionId,
      taskId: current.taskId,
      text: current.taskText || "",
      durationMin: current.durationMin,
      timestamp: now
    });
  }
  return completedTimer;
}

function cloneDefaultScratchpadSlots() {
  return DEFAULT_SCRATCHPAD.slots.map((slot) => ({ ...slot }));
}

export function normalizeScratchpad(raw) {
  if (!raw || typeof raw !== "object") {
    return {
      activeSlotId: DEFAULT_SCRATCHPAD.activeSlotId,
      mono: DEFAULT_SCRATCHPAD.mono,
      slots: cloneDefaultScratchpadSlots()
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

  const finalSlots = slots.length > 0 ? slots : cloneDefaultScratchpadSlots();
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

export function formatJsonText(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) {
    return { ok: false, error: "Empty JSON input" };
  }
  try {
    const parsed = JSON.parse(rawText);
    return { ok: true, formatted: JSON.stringify(parsed, null, 2) };
  } catch (err) {
    return { ok: false, error: err?.message || "Invalid JSON" };
  }
}

export async function loadScratchpad() {
  const raw = await readStorageKey(SCRATCHPAD_KEY);
  return normalizeScratchpad(raw);
}

export async function saveScratchpad(next) {
  const normalized = normalizeScratchpad(next);
  await writeStorageKey(SCRATCHPAD_KEY, normalized);
  return normalized;
}

export async function appendScratchpadNote(text, now = Date.now()) {
  const clean = typeof text === "string" ? text.trim() : "";
  if (!clean) return null;

  const current = await loadScratchpad();
  const targetId = current.activeSlotId || current.slots[0].id;
  const nextSlots = current.slots.map((slot) => {
    if (slot.id !== targetId) return slot;
    const prefix = slot.content
      ? slot.content.endsWith("\n")
        ? slot.content
        : `${slot.content}\n`
      : "";
    return {
      ...slot,
      content: `${prefix}${clean}`,
      updatedAt: now
    };
  });

  return await saveScratchpad({
    ...current,
    activeSlotId: targetId,
    slots: nextSlots
  });
}
