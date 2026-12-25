(function initLogDB(globalScope) {
  const DB_NAME = 'powerless_toy_message_center';
  const DB_VERSION = 1;
  const STORE_NAME = 'logs';

  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'historyId' });
          store.createIndex('by_timestamp', 'timestamp', { unique: false });
          store.createIndex('by_level', 'level', { unique: false });
          store.createIndex('by_source', 'source', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error);
      };
    });
    return dbPromise;
  }

  async function upsertLog(record) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function clearLogs() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).clear();
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function pruneLogs({ retentionDays = 7, maxRecords = 20000 } = {}) {
    const db = await openDb();
    const cutoff = Date.now() - Math.max(1, Number(retentionDays) || 7) * 24 * 60 * 60 * 1000;
    const cap = Math.max(100, Number(maxRecords) || 20000);

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('by_timestamp');
      let deleted = 0;

      // 1. Delete everything older than cutoff
      const oldRange = IDBKeyRange.upperBound(cutoff, true);
      const oldReq = index.openCursor(oldRange);
      oldReq.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          cursor.delete();
          deleted++;
          cursor.continue();
        } else {
          // 2. Enforce maxRecords safety cap (delete oldest excess)
          const countReq = store.count();
          countReq.onsuccess = () => {
            let excess = countReq.result - cap;
            if (excess <= 0) return;
            const trimReq = index.openCursor();
            trimReq.onsuccess = (e2) => {
              const c2 = e2.target.result;
              if (c2 && excess > 0) {
                c2.delete();
                deleted++;
                excess--;
                c2.continue();
              }
            };
          };
        }
      };

      tx.oncomplete = () => resolve({ deleted });
      tx.onerror = () => reject(tx.error);
    });
  }

  async function queryLogs({
    level = 'all',
    source = 'all',
    keyword = '',
    sinceTs = 0,
    limit = 50,
    offset = 0
  } = {}) {
    const db = await openDb();
    const kw = String(keyword || '').trim().toLowerCase();
    const range = sinceTs > 0 ? IDBKeyRange.lowerBound(sinceTs) : null;

    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const index = tx.objectStore(STORE_NAME).index('by_timestamp');
      const req = index.openCursor(range, 'prev');

      const items = [];
      let totalMatched = 0;

      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) {
          resolve({ items, totalMatched });
          return;
        }
        const val = cursor.value;
        if (matchesQuery(val, level, source, kw)) {
          if (totalMatched >= offset && items.length < limit) {
            items.push(val);
          }
          totalMatched++;
        }
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  function matchesQuery(val, level, source, kw) {
    if (level && level !== 'all') {
      if (level === 'error_group') {
        if (val.level !== 'error' && val.level !== 'critical') return false;
      } else if (val.level !== level) {
        return false;
      }
    }
    if (source && source !== 'all' && val.source !== source) {
      return false;
    }
    if (kw) {
      const hay = `${val.title || ''} ${val.message || ''} ${val.path || ''} ${val.source || ''}`.toLowerCase();
      if (!hay.includes(kw)) return false;
    }
    return true;
  }

  async function getStats() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.openCursor();

      const counts = { total: 0, critical: 0, error: 0, warning: 0, info: 0 };
      const sourceSet = new Set();
      let estimatedBytes = 0;

      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (!cursor) {
          resolve({
            counts,
            sources: Array.from(sourceSet).sort(),
            estimatedBytes
          });
          return;
        }
        const val = cursor.value;
        counts.total++;
        if (counts[val.level] !== undefined) counts[val.level]++;
        if (val.source) sourceSet.add(val.source);
        estimatedBytes +=
          (val.title?.length || 0) +
          (val.message?.length || 0) +
          (val.path?.length || 0) +
          (val.source?.length || 0) +
          160;
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  globalScope.LogDB = {
    upsertLog,
    clearLogs,
    pruneLogs,
    queryLogs,
    getStats
  };
})(globalThis);
