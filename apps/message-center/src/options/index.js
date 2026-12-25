const ext = globalThis.browser ?? globalThis.chrome;
const PAGE_SIZE = 50;

const STATUS_LABELS = {
  connected: '已连接',
  connecting: '连接中...',
  disconnected: '已断开',
  paused: '已暂停'
};

let currentPage = 1;
let totalMatched = 0;
let searchDebounceTimer = null;

const statusDot = document.getElementById('status-dot');
const statusPill = document.getElementById('status-pill');
const retentionSelect = document.getElementById('retention-select');
const pruneBtn = document.getElementById('prune-btn');
const exportBtn = document.getElementById('export-btn');
const clearBtn = document.getElementById('clear-btn');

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
  statusPill.textContent = STATUS_LABELS[st] || st;
}

function syncSourceDropdown(sources) {
  const prev = sourceSelect.value;
  sourceSelect.textContent = '';

  const allOpt = document.createElement('option');
  allOpt.value = 'all';
  allOpt.textContent = '全部来源';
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
  const stats = await globalThis.LogDB.getStats();
  statTotal.textContent = String(stats.counts.total);
  statError.textContent = String(stats.counts.critical + stats.counts.error);
  statWarn.textContent = String(stats.counts.warning);
  statInfo.textContent = String(stats.counts.info);
  statSize.textContent = formatBytes(stats.estimatedBytes);
  syncSourceDropdown(stats.sources);
}

async function refreshLogs() {
  const offset = (currentPage - 1) * PAGE_SIZE;
  const result = await globalThis.LogDB.queryLogs({
    level: levelSelect.value,
    source: sourceSelect.value,
    keyword: searchInput.value,
    sinceTs: computeSinceTs(timeSelect.value),
    limit: PAGE_SIZE,
    offset
  });

  totalMatched = result.totalMatched;
  const totalPages = Math.max(1, Math.ceil(totalMatched / PAGE_SIZE));
  if (currentPage > totalPages) {
    currentPage = totalPages;
    return refreshLogs();
  }

  matchSummary.textContent = `共 ${totalMatched} 条匹配记录`;
  pageIndicator.textContent = `${currentPage} / ${totalPages}`;
  prevPageBtn.disabled = currentPage <= 1;
  nextPageBtn.disabled = currentPage >= totalPages;

  renderLogItems(result.items);
}

function renderLogItems(items) {
  logList.textContent = '';
  if (items.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = '暂无匹配的日志记录';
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
    title.textContent = item.title || '后端日志告警';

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
      copyBtn.textContent = '复制路径';
      copyBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.path);
          copyBtn.textContent = '已复制 ✓';
          setTimeout(() => {
            copyBtn.textContent = '复制路径';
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

async function init() {
  try {
    const res = await ext.runtime.sendMessage({ type: 'GET_DASHBOARD' });
    if (res?.ok) {
      renderStatus(res.state);
      if (res.settings?.retentionDays) {
        retentionSelect.value = String(res.settings.retentionDays);
      }
    }
  } catch (err) {
    console.error('Init failed:', err);
  }

  await refreshStats();
  await refreshLogs();
}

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
  pruneBtn.textContent = res?.deleted ? `已清理 ${res.deleted} 条` : '无过期日志';
  await refreshStats();
  await refreshLogs();
  setTimeout(() => {
    pruneBtn.textContent = '清理过期';
  }, 1500);
});

exportBtn.addEventListener('click', async () => {
  const result = await globalThis.LogDB.queryLogs({
    level: levelSelect.value,
    source: sourceSelect.value,
    keyword: searchInput.value,
    sinceTs: computeSinceTs(timeSelect.value),
    limit: 20000,
    offset: 0
  });
  const blob = new Blob([JSON.stringify(result.items, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `message-center-logs-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

clearBtn.addEventListener('click', async () => {
  if (!confirm('确定要清空所有已保存的历史日志吗？')) return;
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
    renderStatus(changes.wsState.newValue);
  }
  if (changes.lastLogUpdatedAt) {
    await refreshStats();
    await refreshLogs();
  }
});

document.addEventListener('DOMContentLoaded', init);
