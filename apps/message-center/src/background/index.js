if (typeof globalThis.MessageCenterI18n === 'undefined' && typeof importScripts === 'function') {
  importScripts('../common/i18n.js');
}
if (typeof globalThis.LogDB === 'undefined' && typeof importScripts === 'function') {
  importScripts('../common/log-db.js');
}

const ext = globalThis.browser ?? globalThis.chrome;
const isFirefoxBrowserApi = typeof globalThis.browser !== 'undefined' && globalThis.browser?.runtime === ext.runtime;
const sessionStorageArea = ext.storage.session ?? ext.storage.local;
const i18n = globalThis.MessageCenterI18n;

const DEFAULT_SETTINGS = {
  wsUrl: 'ws://localhost:8080',
  enabled: true,
  antiFloodEnabled: true,
  dedupWindowMs: 3000,
  maxVisibleToasts: 5,
  osFallbackEnabled: true,
  osThrottleMs: 1500,
  retentionDays: 7,
  maxRecords: 20000,
  mutedUntil: 0,
  lang: i18n ? i18n.detectDefaultLang() : 'ja'
};

const ALARM_WATCHDOG = 'ws-watchdog';
const ALARM_RECONNECT = 'ws-reconnect';
const ALARM_PRUNE = 'log-prune';
const ALARM_MUTE_EXPIRE = 'mute-expire';
const HEARTBEAT_INTERVAL_MS = 20000;
const PONG_TIMEOUT_MS = 65000;

let socket = null;
let heartbeatTimer = null;
let reconnectTimer = null;
let lastPongAt = 0;
let legacyMigrationDone = false;

// Short-lived in-memory caches for active burst handling (persistent logs live in IndexedDB)
const recentDedupMap = new Map();
let osThrottleTimer = null;
let osLastSentAt = 0;
let osPendingBatch = [];

function t(lang, key) {
  return i18n ? i18n.t(lang, key) : key;
}

// ---------------------------------------------------------------------------
// Top-level synchronous listener registration (required for MV3 Service Worker)
// ---------------------------------------------------------------------------
ext.runtime.onInstalled.addListener(async () => {
  const settings = await getSettings();
  await ext.storage.local.set({ settings });
  await migrateLegacyHistory();
  await ensureWatchdogAlarm();
  await runLogPrune(settings);
  await connect();
});

ext.runtime.onStartup.addListener(async () => {
  const settings = await getSettings();
  await migrateLegacyHistory();
  await ensureWatchdogAlarm();
  await runLogPrune(settings);
  await connect();
});

ext.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_PRUNE) {
    const settings = await getSettings();
    await runLogPrune(settings);
    return;
  }
  if (alarm.name === ALARM_MUTE_EXPIRE) {
    const settings = await getSettings();
    if (settings.mutedUntil > 0 && Date.now() >= settings.mutedUntil) {
      await saveSettings({ mutedUntil: 0 });
      const state = await getState();
      await updateBadge(state.status);
    }
    return;
  }
  if (alarm.name === ALARM_WATCHDOG || alarm.name === ALARM_RECONNECT) {
    const settings = await getSettings();
    if (!settings.enabled) {
      await setStatus('paused');
      return;
    }
    if (!socket || socket.readyState === WebSocket.CLOSED) {
      await connect();
    } else if (socket.readyState === WebSocket.OPEN && lastPongAt > 0) {
      if (Date.now() - lastPongAt > PONG_TIMEOUT_MS) {
        console.warn('[WS] Heartbeat timeout, reconnecting...');
        forceReconnect();
      }
    }
  }
});

async function runMessageSafe(message) {
  try {
    const result = await handleRuntimeMessage(message);
    return { ok: true, ...result };
  } catch (err) {
    console.error('[Message Error]', err);
    return { ok: false, error: err?.message || String(err) };
  }
}

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (isFirefoxBrowserApi) {
    return runMessageSafe(message);
  }
  (async () => {
    const response = await runMessageSafe(message);
    sendResponse(response);
  })();
  return true;
});

ext.notifications.onClicked.addListener(async (notificationId) => {
  try {
    await ext.notifications.clear(notificationId);
  } catch (err) {
    console.warn('[Notifications] clear failed:', err);
  }
});

// ---------------------------------------------------------------------------
// Storage, Legacy Migration & State Helpers
// ---------------------------------------------------------------------------
async function migrateLegacyHistory() {
  if (legacyMigrationDone) return;
  legacyMigrationDone = true;
  try {
    const { history } = await ext.storage.local.get('history');
    if (Array.isArray(history) && history.length > 0) {
      for (const item of history) {
        if (item && item.historyId) {
          await globalThis.LogDB.upsertLog(item);
        }
      }
      await ext.storage.local.remove('history');
      await ext.storage.local.set({ lastLogUpdatedAt: Date.now() });
    }
  } catch (err) {
    console.warn('[LogDB] legacy migration skipped:', err);
  }
}

async function getSettings() {
  const { settings } = await ext.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function saveSettings(partial) {
  const current = await getSettings();
  const next = { ...current, ...partial };
  await ext.storage.local.set({ settings: next });
  return next;
}

async function getState() {
  const { wsState } = await sessionStorageArea.get('wsState');
  return {
    status: 'disconnected',
    lastError: '',
    lastConnectedAt: null,
    reconnectAttempts: 0,
    ...(wsState || {})
  };
}

async function patchState(partial) {
  const current = await getState();
  const next = { ...current, ...partial };
  await sessionStorageArea.set({ wsState: next });
  await updateBadge(next.status);
  return next;
}

async function setStatus(status, extra = {}) {
  return patchState({ status, ...extra });
}

function isAlertsMuted(settings) {
  const mutedUntil = Number(settings?.mutedUntil) || 0;
  if (mutedUntil === -1) return true;
  if (mutedUntil > 0 && Date.now() < mutedUntil) return true;
  return false;
}

async function syncMuteAlarm(mutedUntil) {
  try {
    await ext.alarms.clear(ALARM_MUTE_EXPIRE);
    if (mutedUntil > Date.now()) {
      await ext.alarms.create(ALARM_MUTE_EXPIRE, { when: mutedUntil });
    }
  } catch (err) {
    console.warn('[Alarms] mute-expire sync failed:', err);
  }
}

async function updateBadge(status) {
  if (!ext.action) return;
  const settings = await getSettings();
  const muted = isAlertsMuted(settings);
  const badgeMap = {
    connected: { text: 'ON', color: '#16a34a' },
    connecting: { text: '...', color: '#d97706' },
    disconnected: { text: 'OFF', color: '#dc2626' },
    paused: { text: '||', color: '#64748b' }
  };
  const cfg = muted && status !== 'paused'
    ? { text: 'Zzz', color: '#7c3aed' }
    : (badgeMap[status] || badgeMap.disconnected);
  try {
    await ext.action.setBadgeText({ text: cfg.text });
    await ext.action.setBadgeBackgroundColor({ color: cfg.color });
  } catch (err) {
    console.warn('[Badge] update failed:', err);
  }
}

async function ensureWatchdogAlarm() {
  try {
    const existing = await ext.alarms.get(ALARM_WATCHDOG);
    if (!existing) {
      await ext.alarms.create(ALARM_WATCHDOG, { periodInMinutes: 1 });
    }
    const existingPrune = await ext.alarms.get(ALARM_PRUNE);
    if (!existingPrune) {
      await ext.alarms.create(ALARM_PRUNE, { periodInMinutes: 360 });
    }
  } catch (err) {
    console.warn('[Alarms] create failed:', err);
  }
}

async function runLogPrune(settings) {
  try {
    const res = await globalThis.LogDB.pruneLogs({
      retentionDays: settings.retentionDays,
      maxRecords: settings.maxRecords
    });
    if (res.deleted > 0) {
      await ext.storage.local.set({ lastLogUpdatedAt: Date.now() });
    }
    return res;
  } catch (err) {
    console.warn('[LogDB] prune failed:', err);
    return { deleted: 0 };
  }
}

// ---------------------------------------------------------------------------
// WebSocket Connection, Heartbeat & Exponential Backoff Reconnect
// ---------------------------------------------------------------------------
async function connect() {
  const settings = await getSettings();
  if (!settings.enabled) {
    disconnectInternal();
    await setStatus('paused', { lastError: '' });
    return;
  }

  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }

  clearReconnectTimers();
  await setStatus('connecting', { lastError: '' });

  let ws;
  try {
    ws = new WebSocket(settings.wsUrl);
  } catch (err) {
    await setStatus('disconnected', { lastError: `${t(settings.lang, 'errInvalidUrl')}: ${err.message}` });
    await scheduleReconnect();
    return;
  }

  socket = ws;

  ws.onopen = async () => {
    if (socket !== ws) return;
    lastPongAt = Date.now();
    await setStatus('connected', {
      lastConnectedAt: Date.now(),
      lastError: '',
      reconnectAttempts: 0
    });
    startHeartbeat(ws);
  };

  ws.onmessage = async (event) => {
    if (socket !== ws) return;
    lastPongAt = Date.now();
    await handleSocketPayload(event.data);
  };

  ws.onerror = async () => {
    if (socket !== ws) return;
    const latestSettings = await getSettings();
    await patchState({ lastError: t(latestSettings.lang, 'errConnectFailed') });
  };

  ws.onclose = async () => {
    if (socket !== ws) return;
    stopHeartbeat();
    socket = null;
    const currentSettings = await getSettings();
    if (!currentSettings.enabled) {
      await setStatus('paused');
      return;
    }
    await setStatus('disconnected');
    await scheduleReconnect();
  };
}

function disconnectInternal() {
  clearReconnectTimers();
  stopHeartbeat();
  if (socket) {
    const oldSocket = socket;
    socket = null;
    try {
      oldSocket.close();
    } catch {
      // ignore close errors
    }
  }
}

function forceReconnect() {
  disconnectInternal();
  connect();
}

function startHeartbeat(ws) {
  stopHeartbeat();
  heartbeatTimer = setInterval(() => {
    if (socket !== ws || ws.readyState !== WebSocket.OPEN) {
      stopHeartbeat();
      return;
    }
    if (lastPongAt > 0 && Date.now() - lastPongAt > PONG_TIMEOUT_MS) {
      console.warn('[WS] Pong timeout, forcing reconnect');
      forceReconnect();
      return;
    }
    try {
      ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
    } catch (err) {
      console.warn('[WS] Ping send failed:', err);
    }
  }, HEARTBEAT_INTERVAL_MS);
}

function stopHeartbeat() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

function clearReconnectTimers() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  ext.alarms.clear(ALARM_RECONNECT).catch(() => {});
}

async function scheduleReconnect() {
  const state = await getState();
  const attempts = (state.reconnectAttempts || 0) + 1;
  await patchState({ reconnectAttempts: attempts });

  // Exponential backoff: 2s, 4s, 8s, 16s, capped at 30s
  const delayMs = Math.min(30000, 2000 * Math.pow(2, attempts - 1));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delayMs);

  // Backup alarm in case the MV3 Service Worker is suspended before setTimeout fires
  try {
    await ext.alarms.create(ALARM_RECONNECT, { delayInMinutes: 0.5 });
  } catch {
    // Watchdog alarm still wakes every 1 min
  }
}

// ---------------------------------------------------------------------------
// Message Parsing, Normalization & Anti-Flood Deduplication
// ---------------------------------------------------------------------------
function normalizeLevel(raw) {
  const val = String(raw || 'info').toLowerCase();
  if (val === 'critical' || val === 'fatal' || val === 'emerg' || val === 'alert') return 'critical';
  if (val === 'error' || val === 'err') return 'error';
  if (val === 'warning' || val === 'warn') return 'warning';
  return 'info';
}

async function handleSocketPayload(rawData) {
  const settings = await getSettings();
  const text = typeof rawData === 'string' ? rawData : String(rawData ?? '');
  let parsed = null;

  try {
    parsed = JSON.parse(text);
  } catch {
    await processNotification({
      id: null,
      level: 'info',
      source: 'backend',
      title: t(settings.lang, 'defaultPlainTitle'),
      message: text,
      path: '',
      timestamp: Date.now()
    });
    return;
  }

  if (!parsed || typeof parsed !== 'object') return;

  if (parsed.type === 'pong') {
    lastPongAt = Date.now();
    return;
  }
  if (parsed.type === 'ping') {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: 'pong', ts: Date.now() }));
    }
    return;
  }

  await processNotification({
    id: parsed.id ? String(parsed.id) : null,
    level: normalizeLevel(parsed.level),
    source: parsed.source ? String(parsed.source) : 'backend',
    title: parsed.title ? String(parsed.title) : t(settings.lang, 'defaultTitle'),
    message: parsed.message != null ? String(parsed.message) : text,
    path: parsed.path ? String(parsed.path) : '',
    timestamp: typeof parsed.timestamp === 'number' ? parsed.timestamp : Date.now()
  });
}

async function processNotification(item) {
  const settings = await getSettings();
  const now = Date.now();
  const dedupKey = item.id || `${item.source}|${item.level}|${item.title}`;

  for (const [key, entry] of recentDedupMap.entries()) {
    if (now - entry.lastSeenAt > Math.max(settings.dedupWindowMs * 4, 15000)) {
      recentDedupMap.delete(key);
    }
  }

  let historyId = `${now}-${Math.random().toString(36).slice(2, 8)}`;
  let count = 1;
  let isMerged = false;

  if (settings.antiFloodEnabled) {
    const existing = recentDedupMap.get(dedupKey);
    if (existing && now - existing.lastSeenAt <= settings.dedupWindowMs) {
      existing.count += 1;
      existing.lastSeenAt = now;
      historyId = existing.historyId;
      count = existing.count;
      isMerged = true;
    } else {
      recentDedupMap.set(dedupKey, { historyId, count: 1, lastSeenAt: now });
    }
  }

  const record = {
    ...item,
    historyId,
    dedupKey,
    count,
    isMerged
  };

  await recordHistory(record);
  if (!isAlertsMuted(settings)) {
    await routeNotification(record, settings);
  } else if (settings.mutedUntil > 0 && Date.now() >= settings.mutedUntil) {
    await saveSettings({ mutedUntil: 0 });
    const state = await getState();
    await updateBadge(state.status);
    await routeNotification(record, { ...settings, mutedUntil: 0 });
  }
}

async function recordHistory(record) {
  try {
    await globalThis.LogDB.upsertLog(record);
    await ext.storage.local.set({ lastLogUpdatedAt: Date.now() });
  } catch (err) {
    console.error('[LogDB] upsert failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Focus-Aware Routing: Focused Active Tab Toast vs OS Notification Fallback
// ---------------------------------------------------------------------------
function isInjectableUrl(url) {
  if (!url) return false;
  if (!url.startsWith('http://') && !url.startsWith('https://')) return false;
  if (url.startsWith('https://chrome.google.com/webstore')) return false;
  if (url.startsWith('https://chromewebstore.google.com')) return false;
  if (url.startsWith('https://addons.mozilla.org')) return false;
  return true;
}

async function routeNotification(record, settings) {
  let activeTab = null;

  try {
    const win = await ext.windows.getLastFocused({ populate: true });
    if (win && win.focused && Array.isArray(win.tabs)) {
      const tab = win.tabs.find((tabItem) => tabItem.active);
      if (tab && tab.id && isInjectableUrl(tab.url)) {
        activeTab = tab;
      }
    }
  } catch (err) {
    console.warn('[Routing] getLastFocused failed:', err);
  }

  if (activeTab) {
    try {
      await ext.scripting.executeScript({
        target: { tabId: activeTab.id },
        func: renderInPageToast,
        args: [
          {
            dedupKey: record.dedupKey,
            level: record.level,
            source: record.source,
            title: record.title,
            message: record.message,
            path: record.path,
            count: record.count,
            maxVisible: settings.maxVisibleToasts,
            labels: {
              copyPath: t(settings.lang, 'btnCopyPath'),
              copied: t(settings.lang, 'btnCopied'),
              overflowPrefix: t(settings.lang, 'toastOverflowPrefix'),
              overflowSuffix: t(settings.lang, 'toastOverflowSuffix')
            }
          }
        ]
      });
      return;
    } catch (err) {
      console.warn('[Routing] Toast injection failed, falling back to OS notification:', err);
    }
  }

  if (settings.osFallbackEnabled) {
    enqueueOsNotification(record, settings);
  }
}

// ---------------------------------------------------------------------------
// Throttled / Batched OS Notification Delivery
// ---------------------------------------------------------------------------
function enqueueOsNotification(record, settings) {
  const now = Date.now();
  const throttleMs = settings.antiFloodEnabled ? settings.osThrottleMs : 0;

  if (throttleMs <= 0 || (osPendingBatch.length === 0 && now - osLastSentAt >= throttleMs)) {
    osLastSentAt = now;
    sendSingleOsNotification(record, settings.lang);
    return;
  }

  osPendingBatch.push(record);

  if (!osThrottleTimer) {
    const waitMs = Math.max(200, throttleMs - (now - osLastSentAt));
    osThrottleTimer = setTimeout(() => {
      osThrottleTimer = null;
      flushOsBatch();
    }, waitMs);
  }
}

async function flushOsBatch() {
  if (osPendingBatch.length === 0) return;
  const settings = await getSettings();
  const batch = osPendingBatch;
  osPendingBatch = [];
  osLastSentAt = Date.now();

  const uniqueKeys = new Set(batch.map((b) => b.dedupKey));
  if (uniqueKeys.size === 1) {
    await sendSingleOsNotification(batch[batch.length - 1], settings.lang);
    return;
  }

  const counts = { critical: 0, error: 0, warning: 0, info: 0 };
  for (const item of batch) {
    counts[item.level] = (counts[item.level] || 0) + 1;
  }
  const latest = batch[batch.length - 1];
  const parts = [];
  if (counts.critical) parts.push(`Critical: ${counts.critical}`);
  if (counts.error) parts.push(`Error: ${counts.error}`);
  if (counts.warning) parts.push(`Warn: ${counts.warning}`);
  if (counts.info) parts.push(`Info: ${counts.info}`);

  const lines = [
    parts.join(' · '),
    `${t(settings.lang, 'osLatestLabel')} [${latest.source}]: ${latest.title} - ${latest.message}`
  ];
  if (latest.path) {
    lines.push(`${t(settings.lang, 'osPathLabel')}: ${latest.path}`);
  }

  await createOsNotification(`ws-batch-${Date.now()}`, {
    title: `${t(settings.lang, 'osBatchTitlePrefix')}${batch.length}${t(settings.lang, 'osBatchTitleSuffix')}`,
    message: lines.join('\n'),
    priority: counts.critical || counts.error ? 2 : 1,
    requireInteraction: Boolean(counts.critical)
  });
}

async function sendSingleOsNotification(record, lang) {
  const prefixMap = {
    critical: '[CRITICAL]',
    error: '[ERROR]',
    warning: '[WARN]',
    info: '[INFO]'
  };
  const prefix = prefixMap[record.level] || '[INFO]';
  const countSuffix = record.count > 1 ? ` (×${record.count})` : '';
  const title = `${prefix} [${record.source}] ${record.title}${countSuffix}`;
  const body = record.path
    ? `${record.message}\n${t(lang, 'osPathLabel')}: ${record.path}`
    : record.message;

  const notifId = `ws-${record.historyId}`;
  await createOsNotification(notifId, {
    title,
    message: body,
    priority: record.level === 'critical' || record.level === 'error' ? 2 : 1,
    requireInteraction: record.level === 'critical'
  });
}

async function createOsNotification(notifId, { title, message, priority, requireInteraction }) {
  const options = {
    type: 'basic',
    iconUrl: ext.runtime.getURL('assets/icons/icon-128.png'),
    title,
    message,
    priority
  };

  const isFirefox = typeof globalThis.browser !== 'undefined' && navigator.userAgent.includes('Firefox');
  if (!isFirefox && requireInteraction) {
    options.requireInteraction = true;
  }

  try {
    await ext.notifications.create(notifId, options);
  } catch (err) {
    console.error('[Notifications] create failed:', err);
  }
}

// ---------------------------------------------------------------------------
// Popup & Dashboard <-> Background Message Handlers (Single DB Owner)
// ---------------------------------------------------------------------------
async function handleRuntimeMessage(msg) {
  await migrateLegacyHistory();

  switch (msg?.type) {
    case 'GET_DASHBOARD': {
      const [settings, state, recent] = await Promise.all([
        getSettings(),
        getState(),
        globalThis.LogDB.queryLogs({ limit: 50, offset: 0 })
      ]);
      return { settings, state, history: recent.items, totalLogs: recent.totalMatched };
    }

    case 'QUERY_LOGS': {
      const result = await globalThis.LogDB.queryLogs(msg.query || {});
      return result;
    }

    case 'GET_STATS': {
      const stats = await globalThis.LogDB.getStats();
      return { stats };
    }

    case 'UPDATE_SETTINGS': {
      const prev = await getSettings();
      const next = await saveSettings(msg.settings || {});
      if (prev.wsUrl !== next.wsUrl || prev.enabled !== next.enabled) {
        if (next.enabled) {
          forceReconnect();
        } else {
          disconnectInternal();
          await setStatus('paused', { lastError: '' });
        }
      }
      if (prev.retentionDays !== next.retentionDays) {
        await runLogPrune(next);
      }
      if (prev.mutedUntil !== next.mutedUntil) {
        await syncMuteAlarm(next.mutedUntil);
        const state = await getState();
        await updateBadge(state.status);
      }
      return { settings: next };
    }

    case 'PRUNE_LOGS': {
      const settings = await getSettings();
      const res = await runLogPrune(settings);
      return res;
    }

    case 'RECONNECT': {
      await saveSettings({ enabled: true });
      forceReconnect();
      return { reconnecting: true };
    }

    case 'CLEAR_HISTORY': {
      recentDedupMap.clear();
      await globalThis.LogDB.clearLogs();
      await ext.storage.local.set({ lastLogUpdatedAt: Date.now() });
      return { cleared: true };
    }

    case 'SEND_LOCAL_TEST': {
      const settings = await getSettings();
      await processNotification({
        id: null,
        level: msg.level || 'warning',
        source: 'local-test',
        title: t(settings.lang, 'localTestTitle'),
        message: t(settings.lang, 'localTestMessage'),
        path: '/var/log/nginx/error.log:204',
        timestamp: Date.now()
      });
      return { sent: true };
    }

    default:
      return { ignored: true };
  }
}

// ---------------------------------------------------------------------------
// In-Page Toast Renderer (Executed in the single focused active tab)
// Uses Shadow DOM + inline styles for complete CSS & CSP isolation
// ---------------------------------------------------------------------------
function renderInPageToast(payload) {
  const HOST_ID = 'ws-log-notifier-shadow-host';
  const LEVEL_THEMES = {
    critical: { accent: '#f43f5e', badgeBg: 'rgba(244,63,94,0.18)', badgeText: '#fda4af', label: 'CRITICAL', duration: 15000 },
    error: { accent: '#ef4444', badgeBg: 'rgba(239,68,68,0.18)', badgeText: '#fca5a5', label: 'ERROR', duration: 10000 },
    warning: { accent: '#f59e0b', badgeBg: 'rgba(245,158,11,0.18)', badgeText: '#fcd34d', label: 'WARN', duration: 7000 },
    info: { accent: '#38bdf8', badgeBg: 'rgba(56,189,248,0.18)', badgeText: '#7dd3fc', label: 'INFO', duration: 5000 }
  };
  const labels = payload.labels || {
    copyPath: 'Copy Path',
    copied: 'Copied ✓',
    overflowPrefix: '+ ',
    overflowSuffix: ' more alerts collapsed'
  };

  let host = document.getElementById(HOST_ID);
  let shadow;
  let listEl;
  let overflowEl;

  if (!host) {
    host = document.createElement('div');
    host.id = HOST_ID;
    Object.assign(host.style, {
      position: 'fixed',
      top: '16px',
      right: '16px',
      zIndex: '2147483647',
      pointerEvents: 'none'
    });
    shadow = host.attachShadow({ mode: 'open' });

    listEl = document.createElement('div');
    listEl.id = 'toast-list';
    Object.assign(listEl.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '10px',
      width: '360px',
      maxWidth: 'calc(100vw - 32px)',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
    });

    overflowEl = document.createElement('div');
    overflowEl.id = 'toast-overflow';
    Object.assign(overflowEl.style, {
      display: 'none',
      pointerEvents: 'auto',
      background: 'rgba(15, 23, 42, 0.94)',
      color: '#cbd5e1',
      border: '1px solid rgba(148, 163, 184, 0.25)',
      borderRadius: '8px',
      padding: '8px 12px',
      fontSize: '12px',
      textAlign: 'center',
      boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
      backdropFilter: 'blur(8px)'
    });
    overflowEl.dataset.hiddenCount = '0';

    shadow.appendChild(listEl);
    shadow.appendChild(overflowEl);
    (document.body || document.documentElement).appendChild(host);
  } else {
    shadow = host.shadowRoot;
    listEl = shadow.getElementById('toast-list');
    overflowEl = shadow.getElementById('toast-overflow');
  }

  const theme = LEVEL_THEMES[payload.level] || LEVEL_THEMES.info;
  const maxVisible = Math.max(1, Number(payload.maxVisible) || 5);

  function copyText(text, btn) {
    const done = () => {
      const prev = btn.textContent;
      btn.textContent = labels.copied;
      btn.style.color = '#4ade80';
      setTimeout(() => {
        btn.textContent = prev;
        btn.style.color = '#94a3b8';
      }, 1500);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
    } else {
      fallbackCopy(text, done);
    }
  }

  function fallbackCopy(text, done) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      done();
    } catch {
      // ignore
    }
    ta.remove();
  }

  function scheduleRemove(card, duration) {
    if (card._wsTimer) clearTimeout(card._wsTimer);
    card._wsTimer = setTimeout(() => dismissCard(card), duration);
  }

  function dismissCard(card) {
    if (!card.isConnected) return;
    if (card._wsTimer) clearTimeout(card._wsTimer);
    card.style.opacity = '0';
    card.style.transform = 'translateX(24px)';
    setTimeout(() => {
      card.remove();
      if (listEl.children.length === 0) {
        overflowEl.dataset.hiddenCount = '0';
        overflowEl.style.display = 'none';
      }
    }, 220);
  }

  const existing = Array.from(listEl.children).find((el) => el.dataset.dedupKey === payload.dedupKey);
  if (existing) {
    const countBadge = existing.querySelector('[data-role="count"]');
    if (countBadge && payload.count > 1) {
      countBadge.textContent = `×${payload.count}`;
      countBadge.style.display = 'inline-block';
    }
    const msgEl = existing.querySelector('[data-role="message"]');
    if (msgEl) msgEl.textContent = payload.message;
    const pathText = existing.querySelector('[data-role="path-text"]');
    if (pathText && payload.path) pathText.textContent = payload.path;
    scheduleRemove(existing, theme.duration);
    return;
  }

  if (listEl.children.length >= maxVisible) {
    const hidden = Number(overflowEl.dataset.hiddenCount || '0') + 1;
    overflowEl.dataset.hiddenCount = String(hidden);
    overflowEl.textContent = `${labels.overflowPrefix}${hidden}${labels.overflowSuffix}`;
    overflowEl.style.display = 'block';
    return;
  }

  const card = document.createElement('div');
  card.dataset.dedupKey = payload.dedupKey;
  Object.assign(card.style, {
    pointerEvents: 'auto',
    background: 'rgba(15, 23, 42, 0.96)',
    color: '#e2e8f0',
    borderRadius: '10px',
    border: '1px solid rgba(148, 163, 184, 0.2)',
    borderLeft: `4px solid ${theme.accent}`,
    boxShadow: '0 10px 28px rgba(0, 0, 0, 0.4)',
    padding: '12px 14px',
    opacity: '0',
    transform: 'translateX(24px)',
    transition: 'opacity 0.22s ease, transform 0.22s ease',
    backdropFilter: 'blur(8px)'
  });

  const header = document.createElement('div');
  Object.assign(header.style, {
    display: 'flex',
    alignItems: 'center',
    gap: '6px',
    marginBottom: '6px',
    fontSize: '12px'
  });

  const levelBadge = document.createElement('span');
  levelBadge.textContent = theme.label;
  Object.assign(levelBadge.style, {
    background: theme.badgeBg,
    color: theme.badgeText,
    fontWeight: '700',
    fontSize: '10px',
    padding: '2px 6px',
    borderRadius: '4px',
    letterSpacing: '0.4px'
  });

  const sourceEl = document.createElement('span');
  sourceEl.textContent = payload.source;
  Object.assign(sourceEl.style, {
    color: '#94a3b8',
    fontSize: '11px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flex: '1'
  });

  const countBadge = document.createElement('span');
  countBadge.dataset.role = 'count';
  countBadge.textContent = payload.count > 1 ? `×${payload.count}` : '';
  Object.assign(countBadge.style, {
    display: payload.count > 1 ? 'inline-block' : 'none',
    background: theme.accent,
    color: '#ffffff',
    fontWeight: '700',
    fontSize: '10px',
    padding: '1px 6px',
    borderRadius: '999px'
  });

  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.textContent = '×';
  Object.assign(closeBtn.style, {
    background: 'transparent',
    border: 'none',
    color: '#94a3b8',
    fontSize: '16px',
    lineHeight: '1',
    cursor: 'pointer',
    padding: '0 2px'
  });
  closeBtn.addEventListener('click', () => dismissCard(card));

  header.append(levelBadge, sourceEl, countBadge, closeBtn);

  const titleEl = document.createElement('div');
  titleEl.textContent = payload.title;
  Object.assign(titleEl.style, {
    fontWeight: '600',
    fontSize: '13.5px',
    color: '#f8fafc',
    marginBottom: '4px',
    lineHeight: '1.35'
  });

  const msgEl = document.createElement('div');
  msgEl.dataset.role = 'message';
  msgEl.textContent = payload.message;
  Object.assign(msgEl.style, {
    fontSize: '12.5px',
    color: '#cbd5e1',
    lineHeight: '1.45',
    wordBreak: 'break-word',
    display: '-webkit-box',
    webkitLineClamp: '3',
    webkitBoxOrient: 'vertical',
    overflow: 'hidden'
  });

  card.append(header, titleEl, msgEl);

  if (payload.path) {
    const pathRow = document.createElement('div');
    Object.assign(pathRow.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      marginTop: '8px',
      padding: '5px 8px',
      borderRadius: '6px',
      background: 'rgba(30, 41, 59, 0.9)',
      border: '1px solid rgba(148, 163, 184, 0.16)'
    });

    const pathText = document.createElement('span');
    pathText.dataset.role = 'path-text';
    pathText.textContent = payload.path;
    pathText.title = payload.path;
    Object.assign(pathText.style, {
      flex: '1',
      fontSize: '11px',
      color: '#93c5fd',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'nowrap'
    });

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.textContent = labels.copyPath;
    Object.assign(copyBtn.style, {
      background: 'rgba(51, 65, 85, 0.9)',
      border: '1px solid rgba(148, 163, 184, 0.25)',
      color: '#94a3b8',
      fontSize: '11px',
      padding: '2px 7px',
      borderRadius: '4px',
      cursor: 'pointer',
      flexShrink: '0'
    });
    copyBtn.addEventListener('click', () => copyText(pathText.textContent, copyBtn));

    pathRow.append(pathText, copyBtn);
    card.appendChild(pathRow);
  }

  card.addEventListener('mouseenter', () => {
    if (card._wsTimer) clearTimeout(card._wsTimer);
  });
  card.addEventListener('mouseleave', () => {
    scheduleRemove(card, 3000);
  });

  listEl.prepend(card);
  requestAnimationFrame(() => {
    card.style.opacity = '1';
    card.style.transform = 'translateX(0)';
  });

  scheduleRemove(card, theme.duration);
}

migrateLegacyHistory();
ensureWatchdogAlarm();
connect();
