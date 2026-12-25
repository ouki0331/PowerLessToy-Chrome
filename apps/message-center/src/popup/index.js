const ext = globalThis.browser ?? globalThis.chrome;
const i18n = globalThis.MessageCenterI18n;

let currentSettings = null;
let currentState = null;
let currentHistory = [];
let activeFilter = 'all';
let currentLang = i18n.detectDefaultLang();

const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const langBtn = document.getElementById('lang-btn');
const openPanelBtn = document.getElementById('open-panel-btn');
const toggleBtn = document.getElementById('toggle-btn');
const reconnectBtn = document.getElementById('reconnect-btn');
const wsUrlInput = document.getElementById('ws-url');
const saveUrlBtn = document.getElementById('save-url-btn');
const errorBanner = document.getElementById('error-banner');
const antiFloodCheckbox = document.getElementById('anti-flood');
const osFallbackCheckbox = document.getElementById('os-fallback');
const labelAntiFlood = document.getElementById('label-anti-flood');
const labelOsFallback = document.getElementById('label-os-fallback');
const labelSnooze = document.getElementById('label-snooze');
const snoozeSelect = document.getElementById('snooze-select');
const snoozeBanner = document.getElementById('snooze-banner');
const snoozeBannerText = document.getElementById('snooze-banner-text');
const unmuteBtn = document.getElementById('unmute-btn');
const testBtn = document.getElementById('test-btn');
const tabAll = document.getElementById('tab-all');
const clearBtn = document.getElementById('clear-btn');
const historyList = document.getElementById('history-list');
const filterTabs = document.querySelectorAll('.filter-tab');

function t(key) {
  return i18n.t(currentLang, key);
}

function applyTranslations() {
  document.documentElement.lang = currentLang;
  langBtn.textContent = currentLang.toUpperCase();
  openPanelBtn.textContent = t('btnPanel');
  reconnectBtn.textContent = t('btnReconnect');
  saveUrlBtn.textContent = t('btnSave');
  labelAntiFlood.textContent = t('toggleAntiFlood');
  labelOsFallback.textContent = t('toggleOsFallback');
  labelSnooze.textContent = t('snoozeLabel');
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
  testBtn.textContent = t('btnTest');
  tabAll.textContent = t('filterAll');
  clearBtn.textContent = t('btnClear');
  if (currentSettings) {
    toggleBtn.textContent = currentSettings.enabled ? t('btnPause') : t('btnResume');
    renderSnooze(currentSettings.mutedUntil);
  }
  if (currentState) {
    renderState(currentState);
  }
  renderHistory();
}

async function loadDashboard() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_DASHBOARD' });
    if (!res?.ok) return;
    currentSettings = res.settings;
    currentState = res.state;
    currentHistory = res.history || [];
    currentLang = i18n.normalizeLang(res.settings?.lang || currentLang);
    renderSettings(res.settings);
    applyTranslations();
  } catch (err) {
    console.error('Failed to load dashboard:', err);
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
    const endTime = formatTime(val).slice(0, 5);
    snoozeBannerText.textContent = `${t('snoozeActiveUntilPrefix')}${endTime}${t('snoozeActiveUntilSuffix')}`;
    snoozeBanner.classList.remove('hidden');
    return;
  }
  snoozeSelect.value = '0';
  snoozeBanner.classList.add('hidden');
}

function renderSettings(settings) {
  if (!settings) return;
  if (document.activeElement !== wsUrlInput) {
    wsUrlInput.value = settings.wsUrl || 'ws://localhost:8080';
  }
  antiFloodCheckbox.checked = Boolean(settings.antiFloodEnabled);
  osFallbackCheckbox.checked = Boolean(settings.osFallbackEnabled);
  toggleBtn.textContent = settings.enabled ? t('btnPause') : t('btnResume');
  renderSnooze(settings.mutedUntil);
}

function renderState(state) {
  if (!state) return;
  const st = state.status || 'disconnected';
  statusDot.className = `dot ${st}`;
  const statusKeyMap = {
    connected: 'statusConnected',
    connecting: 'statusConnecting',
    disconnected: 'statusDisconnected',
    paused: 'statusPaused'
  };
  statusText.textContent = t(statusKeyMap[st] || 'statusDisconnected');

  if (state.lastError && st !== 'connected' && st !== 'paused') {
    errorBanner.textContent = state.lastError;
    errorBanner.classList.remove('hidden');
  } else {
    errorBanner.classList.add('hidden');
  }
}

function formatTime(ts) {
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function matchesFilter(item) {
  if (activeFilter === 'all') return true;
  if (activeFilter === 'error') return item.level === 'error' || item.level === 'critical';
  return item.level === activeFilter;
}

function renderHistory() {
  historyList.textContent = '';
  const items = currentHistory.filter(matchesFilter);

  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = t('emptyLogs');
    historyList.appendChild(empty);
    return;
  }

  for (const item of items) {
    const card = document.createElement('div');
    card.className = `log-card level-${item.level || 'info'}`;

    const meta = document.createElement('div');
    meta.className = 'log-meta';

    const badge = document.createElement('span');
    badge.className = `badge ${item.level || 'info'}`;
    badge.textContent = item.level || 'info';

    const source = document.createElement('span');
    source.className = 'log-source';
    source.textContent = item.source || 'backend';

    meta.append(badge, source);

    if (item.count > 1) {
      const count = document.createElement('span');
      count.className = 'log-count';
      count.textContent = `×${item.count}`;
      meta.appendChild(count);
    }

    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = formatTime(item.timestamp || Date.now());
    meta.appendChild(time);

    const title = document.createElement('div');
    title.className = 'log-title';
    title.textContent = item.title || t('defaultTitle');

    const msg = document.createElement('div');
    msg.className = 'log-message';
    msg.textContent = item.message || '';

    card.append(meta, title, msg);

    if (item.path) {
      const pathRow = document.createElement('div');
      pathRow.className = 'log-path-row';

      const pathEl = document.createElement('span');
      pathEl.className = 'log-path';
      pathEl.textContent = item.path;
      pathEl.title = item.path;

      const copyBtn = document.createElement('button');
      copyBtn.className = 'copy-btn';
      copyBtn.type = 'button';
      copyBtn.textContent = t('btnCopy');
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.path);
          copyBtn.textContent = t('btnCopied');
          setTimeout(() => {
            copyBtn.textContent = t('btnCopy');
          }, 1200);
        } catch (err) {
          console.error('Copy failed:', err);
        }
      });

      pathRow.append(pathEl, copyBtn);
      card.appendChild(pathRow);
    }

    historyList.appendChild(card);
  }
}

async function updateSettings(partial) {
  const res = await ext.runtime.sendMessage({
    type: 'UPDATE_SETTINGS',
    settings: partial
  });
  if (res?.ok && res.settings) {
    currentSettings = res.settings;
    currentLang = i18n.normalizeLang(res.settings.lang);
    renderSettings(res.settings);
    applyTranslations();
  }
}

langBtn.addEventListener('click', async () => {
  const nextLang = currentLang === 'ja' ? 'en' : 'ja';
  await updateSettings({ lang: nextLang });
});

saveUrlBtn.addEventListener('click', async () => {
  const url = wsUrlInput.value.trim();
  if (!url) return;
  saveUrlBtn.textContent = t('btnSaved');
  await updateSettings({ wsUrl: url });
  setTimeout(() => {
    saveUrlBtn.textContent = t('btnSave');
  }, 1000);
});

wsUrlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') saveUrlBtn.click();
});

openPanelBtn.addEventListener('click', async () => {
  if (ext.runtime.openOptionsPage) {
    await ext.runtime.openOptionsPage();
  } else {
    await ext.tabs.create({ url: ext.runtime.getURL('src/options/index.html') });
  }
});

toggleBtn.addEventListener('click', async () => {
  const nextEnabled = !(currentSettings?.enabled ?? true);
  await updateSettings({ enabled: nextEnabled });
});

reconnectBtn.addEventListener('click', async () => {
  await ext.runtime.sendMessage({ type: 'RECONNECT' });
});

antiFloodCheckbox.addEventListener('change', async () => {
  await updateSettings({ antiFloodEnabled: antiFloodCheckbox.checked });
});

osFallbackCheckbox.addEventListener('change', async () => {
  await updateSettings({ osFallbackEnabled: osFallbackCheckbox.checked });
});

snoozeSelect.addEventListener('change', async () => {
  const mins = Number(snoozeSelect.value);
  let mutedUntil = 0;
  if (mins === -1) {
    mutedUntil = -1;
  } else if (mins > 0) {
    mutedUntil = Date.now() + mins * 60 * 1000;
  }
  await updateSettings({ mutedUntil });
});

unmuteBtn.addEventListener('click', async () => {
  await updateSettings({ mutedUntil: 0 });
});

testBtn.addEventListener('click', async () => {
  await ext.runtime.sendMessage({ type: 'SEND_LOCAL_TEST', level: 'warning' });
});

clearBtn.addEventListener('click', async () => {
  await ext.runtime.sendMessage({ type: 'CLEAR_HISTORY' });
  currentHistory = [];
  renderHistory();
});

for (const tab of filterTabs) {
  tab.addEventListener('click', () => {
    for (const tabEl of filterTabs) tabEl.classList.remove('active');
    tab.classList.add('active');
    activeFilter = tab.dataset.filter;
    renderHistory();
  });
}

ext.storage.onChanged.addListener((changes) => {
  if (changes.lastLogUpdatedAt) {
    loadDashboard();
  }
  if (changes.settings) {
    currentSettings = changes.settings.newValue;
    currentLang = i18n.normalizeLang(currentSettings?.lang || currentLang);
    renderSettings(currentSettings);
    applyTranslations();
  }
  if (changes.wsState) {
    currentState = changes.wsState.newValue;
    renderState(currentState);
  }
});

document.addEventListener('DOMContentLoaded', loadDashboard);
