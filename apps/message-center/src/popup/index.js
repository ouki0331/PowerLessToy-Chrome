const ext = globalThis.browser ?? globalThis.chrome;

let currentSettings = null;
let currentHistory = [];
let activeFilter = 'all';

const statusDot = document.getElementById('status-dot');
const statusText = document.getElementById('status-text');
const openPanelBtn = document.getElementById('open-panel-btn');
const toggleBtn = document.getElementById('toggle-btn');
const reconnectBtn = document.getElementById('reconnect-btn');
const wsUrlInput = document.getElementById('ws-url');
const saveUrlBtn = document.getElementById('save-url-btn');
const errorBanner = document.getElementById('error-banner');
const antiFloodCheckbox = document.getElementById('anti-flood');
const osFallbackCheckbox = document.getElementById('os-fallback');
const testBtn = document.getElementById('test-btn');
const clearBtn = document.getElementById('clear-btn');
const historyList = document.getElementById('history-list');
const filterTabs = document.querySelectorAll('.filter-tab');

const STATUS_LABELS = {
  connected: '已连接',
  connecting: '连接中...',
  disconnected: '已断开',
  paused: '已暂停'
};

async function loadDashboard() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_DASHBOARD' });
    if (!res?.ok) return;
    currentSettings = res.settings;
    currentHistory = res.history || [];
    renderSettings(res.settings);
    renderState(res.state);
    renderHistory();
  } catch (err) {
    console.error('Failed to load dashboard:', err);
  }
}

function renderSettings(settings) {
  if (!settings) return;
  if (document.activeElement !== wsUrlInput) {
    wsUrlInput.value = settings.wsUrl || 'ws://localhost:8080';
  }
  antiFloodCheckbox.checked = Boolean(settings.antiFloodEnabled);
  osFallbackCheckbox.checked = Boolean(settings.osFallbackEnabled);
  toggleBtn.textContent = settings.enabled ? '暂停' : '启用';
}

function renderState(state) {
  if (!state) return;
  const st = state.status || 'disconnected';
  statusDot.className = `dot ${st}`;
  statusText.textContent = STATUS_LABELS[st] || st;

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
    empty.textContent = '暂无匹配的告警记录';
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
    title.textContent = item.title || '后端通知';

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
      copyBtn.textContent = '复制';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.path);
          copyBtn.textContent = '已复制';
          setTimeout(() => {
            copyBtn.textContent = '复制';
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
    renderSettings(res.settings);
  }
}

saveUrlBtn.addEventListener('click', async () => {
  const url = wsUrlInput.value.trim();
  if (!url) return;
  saveUrlBtn.textContent = '已保存';
  await updateSettings({ wsUrl: url });
  setTimeout(() => {
    saveUrlBtn.textContent = '保存';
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
    for (const t of filterTabs) t.classList.remove('active');
    tab.classList.add('active');
    activeFilter = tab.dataset.filter;
    renderHistory();
  });
}

// Keep popup live-synced when storage changes
ext.storage.onChanged.addListener((changes) => {
  if (changes.lastLogUpdatedAt) {
    loadDashboard();
  }
  if (changes.settings) {
    currentSettings = changes.settings.newValue;
    renderSettings(currentSettings);
  }
  if (changes.wsState) {
    renderState(changes.wsState.newValue);
  }
});

document.addEventListener('DOMContentLoaded', loadDashboard);
