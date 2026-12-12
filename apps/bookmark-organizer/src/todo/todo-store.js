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
  TOGGLE_DRAWER: "TOGGLE_TODO_DRAWER"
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
 * Parse terminal-style quick-add commands:
 * - "todo" -> { isTodoCommand: true, action: "open", text: "", focus: false }
 * - "todo <task>" / "todo: <task>" -> { isTodoCommand: true, action: "add", text, focus }
 * - "t <task>" -> { isTodoCommand: true, action: "add", text, focus }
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

/**
 * Build chronological activity log entries (newest first) from todo items.
 */
export function buildTodoActivityLog(items) {
  if (!Array.isArray(items)) return [];
  const events = [];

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

  events.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    if (a.type === b.type) return 0;
    return a.type === "completed" ? -1 : 1;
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
      completedAt: nextDone ? now : null
    };
    return updated;
  });

  if (!updated) return null;
  await saveTodos(next);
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
