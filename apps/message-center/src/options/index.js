const ext = globalThis.browser ?? globalThis.chrome;
const i18n = globalThis.MessageCenterI18n;
const PAGE_SIZE = 50;

let currentPage = 1;
let totalMatched = 0;
let searchDebounceTimer = null;
let currentLang = i18n.detectDefaultLang();
let currentState = null;
let currentSources = [];

const statusDot = document.getElementById('status-dot');
const statusPill = document.getElementById('status-pill');
const pageTitle = document.getElementById('page-title');
const langBtn = document.getElementById('lang-btn');
const snoozeLabel = document.getElementById('snooze-label');
const snoozeSelect = document.getElementById('snooze-select');
const snoozeBanner = document.getElementById('snooze-banner');
const snoozeBannerText = document.getElementById('snooze-banner-text');
const unmuteBtn = document.getElementById('unmute-btn');
const retentionLabel = document.getElementById('retention-label');
const retentionSelect = document.getElementById('retention-select');
const refreshBtn = document.getElementById('refresh-btn');
const pruneBtn = document.getElementById('prune-btn');
const exportBtn = document.getElementById('export-btn');
const clearBtn = document.getElementById('clear-btn');
const errorBanner = document.getElementById('error-banner');

const statTotalLabel = document.getElementById('stat-total-label');
const statErrorLabel = document.getElementById('stat-error-label');
const statWarnLabel = document.getElementById('stat-warn-label');
const statInfoLabel = document.getElementById('stat-info-label');
const statSizeLabel = document.getElementById('stat-size-label');

const statTotal = document.getElementById('stat-total');
const statError = document.getElementById('stat-error');
const statWarn = document.getElementById('stat-warn');
const statInfo = document.getElementById('stat-info');
const statSize = document.getElementById('stat-size');

const searchInput = document.getElementById('search-input');
const levelSelect = document.getElementById('level-select');
const sourceSelect = document.getElementById('source-select');
const timeSelect = document.getElementById('time-select');
const resetFilterBtn = document.getElementById('reset-filter-btn');

const matchSummary = document.getElementById('match-summary');
const prevPageBtn = document.getElementById('prev-page-btn');
const nextPageBtn = document.getElementById('next-page-btn');
const pageIndicator = document.getElementById('page-indicator');
const logList = document.getElementById('log-list');

function t(key) {
  return i18n.t(currentLang, key);
}

function showError(msg) {
  if (!msg) {
    errorBanner.classList.add('hidden');
    return;
  }
  errorBanner.textContent = msg;
  errorBanner.classList.remove('hidden');
}

function applyTranslations() {
  document.documentElement.lang = currentLang;
  document.title = t('dashboardTitle');
  pageTitle.textContent = t('dashboardTitle');
  langBtn.textContent = currentLang.toUpperCase();
  snoozeLabel.textContent = t('snoozeLabel');
  unmuteBtn.textContent = t('snoozeUnmute');
  const snoozeLabels = {
    '0': t('snoozeOff'),
    '15': t('snooze15m'),
    '30': t('snooze30m'),
    '60': t('snooze1h'),
    '120': t('snooze2h'),
    '-1': t('snoozeForever')
  };
  for (const opt of snoozeSelect.options) {
    if (snoozeLabels[opt.value]) opt.textContent = snoozeLabels[opt.value];
  }
  retentionLabel.textContent = t('retentionLabel');

  for (const opt of retentionSelect.options) {
    opt.textContent = `${opt.value}${t('daysSuffix')}`;
  }

  refreshBtn.textContent = t('btnRefresh');
  pruneBtn.textContent = t('btnPrune');
  exportBtn.textContent = t('btnExport');
  clearBtn.textContent = t('btnClearAll');

  statTotalLabel.textContent = t('statTotal');
  statErrorLabel.textContent = t('statError');
  statWarnLabel.textContent = t('statWarn');
  statInfoLabel.textContent = t('statInfo');
  statSizeLabel.textContent = t('statSize');

  searchInput.placeholder = t('searchPlaceholder');
  resetFilterBtn.textContent = t('btnReset');
  prevPageBtn.textContent = t('btnPrev');
  nextPageBtn.textContent = t('btnNext');

  const levelLabels = {
    all: t('filterAllLevels'),
    error_group: t('filterErrorGroup'),
    critical: t('filterCriticalOnly'),
    error: t('filterErrorOnly'),
    warning: t('filterWarnOnly'),
    info: t('filterInfoOnly')
  };
  for (const opt of levelSelect.options) {
    if (levelLabels[opt.value]) opt.textContent = levelLabels[opt.value];
  }

  const timeLabels = {
    all: t('filterAllTime'),
    '1h': t('filter1h'),
    today: t('filterToday'),
    '3d': t('filter3d'),
    '7d': t('filter7d')
  };
  for (const opt of timeSelect.options) {
    if (timeLabels[opt.value]) opt.textContent = timeLabels[opt.value];
  }

  syncSourceDropdown(currentSources);
  renderStatus(currentState);
}

function computeSinceTs(timeFilter) {
  const now = Date.now();
  if (timeFilter === '1h') return now - 60 * 60 * 1000;
  if (timeFilter === 'today') {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }
  if (timeFilter === '3d') return now - 3 * 24 * 60 * 60 * 1000;
  if (timeFilter === '7d') return now - 7 * 24 * 60 * 60 * 1000;
  return 0;
}

function formatDateTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function renderStatus(state) {
  if (!state) return;
  const st = state.status || 'disconnected';
  statusDot.className = `dot ${st}`;
  const statusKeyMap = {
    connected: 'statusConnected',
    connecting: 'statusConnecting',
    disconnected: 'statusDisconnected',
    paused: 'statusPaused'
  };
  statusPill.textContent = t(statusKeyMap[st] || 'statusDisconnected');
}

function syncSourceDropdown(sources) {
  currentSources = sources;
  const prev = sourceSelect.value;
  sourceSelect.textContent = '';

  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = t('filterAllSources');
  sourceSelect.appendChild(allOpt);

  for (const src of sources) {
    const opt = document.createElement('option');
    opt.value = src;
    opt.textContent = src;
    sourceSelect.appendChild(opt);
  }

  if (sources.includes(prev)) {
    sourceSelect.value = prev;
  } else {
    sourceSelect.value = 'all';
  }
}

async function refreshStats() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_STATS' });
    if (!res?.ok || !res.stats) {
      throw new Error(res?.error || 'Failed to load stats');
    }
    const { counts, sources, estimatedBytes } = res.stats;
    statTotal.textContent = String(counts.total);
    statError.textContent = String(counts.critical + counts.error);
    statWarn.textContent = String(counts.warning);
    statInfo.textContent = String(counts.info);
    statSize.textContent = formatBytes(estimatedBytes);
    syncSourceDropdown(sources || []);
    showError('');
  } catch (err) {
    console.error('Stats load failed:', err);
    showError(`Stats error: ${err.message}`);
  }
}

async function refreshLogs() {
  try {
    const offset = (currentPage - 1) * PAGE_SIZE;
    const res = await ext.runtime.sendMessage({
      type: 'QUERY_LOGS',
      query: {
        level: levelSelect.value,
        source: sourceSelect.value,
        keyword: searchInput.value,
        sinceTs: computeSinceTs(timeSelect.value),
        limit: PAGE_SIZE,
        offset
      }
    });

    if (!res?.ok) {
      throw new Error(res?.error || 'Failed to query logs');
    }

    totalMatched = res.totalMatched || 0;
    const totalPages = Math.max(1, Math.ceil(totalMatched / PAGE_SIZE));
    if (currentPage > totalPages) {
      currentPage = totalPages;
      return refreshLogs();
    }

    matchSummary.textContent = `${t('matchSummaryPrefix')}${totalMatched}${t('matchSummarySuffix')}`;
    pageIndicator.textContent = `${currentPage} / ${totalPages}`;
    prevPageBtn.disabled = currentPage <= 1;
    nextPageBtn.disabled = currentPage >= totalPages;

    renderLogItems(res.items || []);
    showError('');
  } catch (err) {
    console.error('Logs load failed:', err);
    showError(`Query error: ${err.message}`);
  }
}

function renderLogItems(items) {
  logList.textContent = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = t('emptyLogs');
    logList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const row = document.createElement('article');
    row.className = `log-row level-${item.level || 'info'}`;

    const head = document.createElement('div');
    head.className = 'log-head';

    const badge = document.createElement('span');
    badge.className = `badge ${item.level || 'info'}`;
    badge.textContent = item.level || 'info';

    const sourceTag = document.createElement('span');
    sourceTag.className = 'source-tag';
    sourceTag.textContent = item.source || 'backend';

    const title = document.createElement('span');
    title.className = 'log-title';
    title.textContent = item.title || t('defaultTitle');

    head.append(badge, sourceTag, title);

    if (item.count > 1) {
      const countPill = document.createElement('span');
      countPill.className = 'count-pill';
      countPill.textContent = `×${item.count}`;
      head.appendChild(countPill);
    }

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatDateTime(item.timestamp || Date.now());
    head.appendChild(time);

    const msg = document.createElement('div');
    msg.className = 'log-message';
    msg.textContent = item.message || '';

    row.append(head, msg);

    if (item.path) {
      const pathBar = document.createElement('div');
      pathBar.className = 'log-path-bar';

      const pathText = document.createElement('span');
      pathText.className = 'log-path';
      pathText.textContent = item.path;
      pathText.title = item.path;

      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-btn';
      copyBtn.type = 'button';
      copyBtn.textContent = t('btnCopyPath');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.path);
          copyBtn.textContent = t('btnCopied');
          setTimeout(() => {
            copyBtn.textContent = t('btnCopyPath');
          }, 1200);
        } catch (err) {
          console.error('Copy failed:', err);
        }
      });

      pathBar.append(pathText, copyBtn);
      row.appendChild(pathBar);
    }

    logList.appendChild(row);
  }
}

function renderSnooze(mutedUntil) {
  const val = Number(mutedUntil) || 0;
  if (val === -1) {
    snoozeSelect.value = '-1';
    snoozeBannerText.textContent = t('snoozeActiveForever');
    snoozeBanner.classList.remove('hidden');
    return;
  }
  if (val > Date.now()) {
    const d = new Date(val);
    const pad = (n) => String(n).padStart(2, '0');
    const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    snoozeBannerText.textContent = `${t('snoozeActiveUntilPrefix')}${hhmm}${t('snoozeActiveUntilSuffix')}`;
    snoozeBanner.classList.remove('hidden');
    return;
  }
  snoozeSelect.value = '0';
  snoozeBanner.classList.add('hidden');
}

async function init() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_DASHBOARD' });
    if (res?.ok) {
      currentState = res.state;
      currentLang = i18n.normalizeLang(res.settings?.lang || currentLang);
      if (res.settings?.retentionDays) {
        retentionSelect.value = String(res.settings.retentionDays);
      }
      renderSnooze(res.settings?.mutedUntil);
    }
  } catch (err) {
    console.error('Init failed:', err);
  }

  applyTranslations();
  await refreshStats();
  await refreshLogs();
}

snoozeSelect.addEventListener('change', async () => {
  const mins = Number(snoozeSelect.value);
  let mutedUntil = 0;
  if (mins === -1) mutedUntil = -1;
  else if (mins > 0) mutedUntil = Date.now() + mins * 60 * 1000;
  await ext.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { mutedUntil }
  });
  renderSnooze(mutedUntil);
});

unmuteBtn.addEventListener('click', async () => {
  await ext.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { mutedUntil: 0 }
  });
  renderSnooze(0);
});

refreshBtn.addEventListener('click', async () => {
  await refreshStats();
  await refreshLogs();
});

langBtn.addEventListener('click', async () => {
  const nextLang = currentLang === 'ja' ? 'en' : 'ja';
  currentLang = nextLang;
  await ext.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { lang: nextLang }
  });
  applyTranslations();
  await refreshLogs();
});

retentionSelect.addEventListener('change', async () => {
  const days = Number(retentionSelect.value) || 7;
  await ext.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: { retentionDays: days }
  });
  await refreshStats();
  await refreshLogs();
});

pruneBtn.addEventListener('click', async () => {
  const res = await ext.runtime.sendMessage({ type: 'PRUNE_LOGS' });
  pruneBtn.textContent = res?.deleted ? `${t('btnPruned')} (${res.deleted})` : t('btnNoExpired');
  await refreshStats();
  await refreshLogs();
  setTimeout(() => {
    pruneBtn.textContent = t('btnPrune');
  }, 1500);
});

exportBtn.addEventListener('click', async () => {
  const res = await ext.runtime.sendMessage({
    type: 'QUERY_LOGS',
    query: {
      level: levelSelect.value,
      source: sourceSelect.value,
      keyword: searchInput.value,
      sinceTs: computeSinceTs(timeSelect.value),
      limit: 20000,
      offset: 0
    }
  });
  if (!res?.ok) return;
  const blob = new Blob([JSON.stringify(res.items || [], null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `message-center-logs-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

clearBtn.addEventListener('click', async () => {
  if (!confirm(t('confirmClearAll'))) return;
  await ext.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  currentPage = 1;
  await refreshStats();
  await refreshLogs();
});

searchInput.addEventListener('input', () => {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    currentPage = 1;
    refreshLogs();
  }, 180);
});

for (const el of [levelSelect, sourceSelect, timeSelect]) {
  el.addEventListener('change', () => {
    currentPage = 1;
    refreshLogs();
  });
}

resetFilterBtn.addEventListener('click', () => {
  searchInput.value = '';
  levelSelect.value = 'all';
  sourceSelect.value = 'all';
  timeSelect.value = '7d';
  currentPage = 1;
  refreshLogs();
});

prevPageBtn.addEventListener('click', () => {
  if (currentPage > 1) {
    currentPage--;
    refreshLogs();
  }
});

nextPageBtn.addEventListener('click', () => {
  const totalPages = Math.max(1, Math.ceil(totalMatched / PAGE_SIZE));
  if (currentPage < totalPages) {
    currentPage++;
    refreshLogs();
  }
});

ext.storage.onChanged.addListener(async (changes) => {
  if (changes.wsState) {
    currentState = changes.wsState.newValue;
    renderStatus(currentState);
  }
  if (changes.settings?.newValue) {
    if (changes.settings.newValue.lang) {
      currentLang = i18n.normalizeLang(changes.settings.newValue.lang);
      applyTranslations();
    }
    renderSnooze(changes.settings.newValue.mutedUntil);
  }
  if (changes.lastLogUpdatedAt) {
    await refreshStats();
    await refreshLogs();
  }
});

document.addEventListener('DOMContentLoaded', init);
