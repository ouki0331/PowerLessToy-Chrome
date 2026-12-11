/**
 * IndexedDB Storage Engine for Offline Dictionary (DICT-LOOKUP-001 & DICT-PACK-001)
 *
 * Capabilities:
 * - Chunked / streaming batch import to avoid UI freeze and excessive memory footprint.
 * - Integrity validation (SHA-256 checksum) computed on raw serialized file bytes.
 * - Versioned staging architecture: old active pack remains 100% queryable if update fails.
 * - Instantaneous atomic activation (O(1) switch in packs store).
 * - Safe asynchronous garbage collection of retired versions.
 * - Indexed point lookups (O(1) memory per query).
 * - Complete data segregation: never mixed with bookmark tree or exported in bookmark JSON.
 */

import { DICT_DB_NAME, DICT_DB_VERSION, DICT_STORES } from "./dict-constants.js";

function getIndexedDB() {
  if (typeof indexedDB !== "undefined") return indexedDB;
  if (typeof globalThis !== "undefined" && globalThis.indexedDB) return globalThis.indexedDB;
  throw new Error("IndexedDB is not available in current environment");
}

export async function computeStringSha256(str) {
  if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
    const encoder = new TextEncoder();
    const data = encoder.encode(str);
    const hashBuffer = await crypto.subtle.digest("SHA-256", data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  try {
    const nodeCrypto = await import("node:crypto");
    return nodeCrypto.createHash("sha256").update(str, "utf8").digest("hex");
  } catch {
    return "";
  }
}

let cachedDb = null;
const reverseIndexInFlight = new Map();

export function closeDictDb() {
  reverseIndexInFlight.clear();
  if (cachedDb) {
    try {
      cachedDb.close();
    } catch {}
    cachedDb = null;
  }
}

export function openDictDb() {
  if (cachedDb) {
    return Promise.resolve(cachedDb);
  }
  const idb = getIndexedDB();
  return new Promise((resolve, reject) => {
    const req = idb.open(DICT_DB_NAME, DICT_DB_VERSION);

    req.onupgradeneeded = (e) => {
      const db = e.target.result;

      // 1. Packs store (metadata of installed packs: packId, activeVersion, etc.)
      if (!db.objectStoreNames.contains(DICT_STORES.PACKS)) {
        db.createObjectStore(DICT_STORES.PACKS, { keyPath: "packId" });
      }

      // 2. Entries store
      if (!db.objectStoreNames.contains(DICT_STORES.ENTRIES)) {
        const entryStore = db.createObjectStore(DICT_STORES.ENTRIES, { keyPath: "id" });
        entryStore.createIndex("packId", "packId", { unique: false });
        entryStore.createIndex("version", "version", { unique: false });
        entryStore.createIndex("word", "word", { unique: false });
        entryStore.createIndex("reading", "reading", { unique: false });
        entryStore.createIndex("lookupKeys", "lookupKeys", { unique: false, multiEntry: true });
      } else {
        const entryStore = req.transaction.objectStore(DICT_STORES.ENTRIES);
        if (!entryStore.indexNames.contains("version")) {
          entryStore.createIndex("version", "version", { unique: false });
        }
      }

      // 3. AI Cache store
      if (!db.objectStoreNames.contains(DICT_STORES.AI_CACHE)) {
        db.createObjectStore(DICT_STORES.AI_CACHE, { keyPath: "cacheKey" });
      }

      // 4. History store
      if (!db.objectStoreNames.contains(DICT_STORES.HISTORY)) {
        const histStore = db.createObjectStore(DICT_STORES.HISTORY, { keyPath: "id", autoIncrement: true });
        histStore.createIndex("timestamp", "timestamp", { unique: false });
      }
    };

    req.onsuccess = () => {
      cachedDb = req.result;
      cachedDb.onversionchange = () => {
        closeDictDb();
      };
      resolve(cachedDb);
    };
    req.onerror = () => reject(req.error || new Error("Failed to open dictionary database"));
  });
}

const MAX_REVERSE_KEYS_PER_ENTRY = 30;
const MAX_REVERSE_GLOSS_WORDS = 4;
const MAX_REVERSE_GLOSS_CHARS = 40;

function normalizeReverseGloss(rawGloss) {
  if (typeof rawGloss !== "string") return "";
  let cleaned = rawGloss;
  let prev;
  do {
    prev = cleaned;
    cleaned = cleaned.replace(/\([^()]*\)/g, " ");
  } while (cleaned !== prev);
  return cleaned
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[!?.,]+$/g, "")
    .trim()
    .toLowerCase();
}

/**
 * Extract normalized English reverse lookup keys ("en:<gloss>") from a JA->EN entry.
 */
export function extractEnglishReverseKeys(entry) {
  if (!entry || !Array.isArray(entry.senses)) return [];
  const keys = new Set();

  const addKey = (k) => {
    if (keys.size < MAX_REVERSE_KEYS_PER_ENTRY && k) {
      keys.add(k);
    }
  };

  for (const sense of entry.senses) {
    if (!sense || !Array.isArray(sense.glosses)) continue;
    for (const rawGloss of sense.glosses) {
      const cleaned = normalizeReverseGloss(rawGloss);
      if (!cleaned) continue;
      if (cleaned.length > MAX_REVERSE_GLOSS_CHARS) continue;
      if (cleaned.split(/\s+/).length > MAX_REVERSE_GLOSS_WORDS) continue;

      addKey(`en:${cleaned}`);
      if (cleaned.startsWith("to ")) {
        const bare = cleaned.slice(3).trim();
        if (bare) {
          addKey(`en:${bare}`);
        }
      }
      if (keys.size >= MAX_REVERSE_KEYS_PER_ENTRY) break;
    }
    if (keys.size >= MAX_REVERSE_KEYS_PER_ENTRY) break;
  }

  return Array.from(keys);
}

export function buildLookupKeys(entry, language = null) {
  const keys = new Set();
  if (entry.word) keys.add(entry.word.toLowerCase());
  if (entry.reading) keys.add(entry.reading.toLowerCase());
  if (Array.isArray(entry.altWords)) {
    for (const w of entry.altWords) {
      if (w) keys.add(w.toLowerCase());
    }
  }
  if (Array.isArray(entry.altReadings)) {
    for (const r of entry.altReadings) {
      if (r) keys.add(r.toLowerCase());
    }
  }
  const resolvedLang = language || entry.language;
  if (resolvedLang === "ja" || entry.packId === "ja_jmdict") {
    for (const revKey of extractEnglishReverseKeys(entry)) {
      keys.add(revKey);
    }
  }
  return Array.from(keys);
}

/**
 * Get all installed dictionary packs.
 */
export async function getInstalledPacks() {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.PACKS, "readonly");
    const store = tx.objectStore(DICT_STORES.PACKS);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Get pack metadata by packId.
 */
export async function getPackMeta(packId) {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.PACKS, "readonly");
    const store = tx.objectStore(DICT_STORES.PACKS);
    const req = store.get(packId);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Delete entries matching a specific packId.
 */
async function deleteEntriesForPack(db, packId) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
    const store = tx.objectStore(DICT_STORES.ENTRIES);
    const index = store.index("packId");
    const req = index.getAllKeys(IDBKeyRange.only(packId));

    req.onsuccess = () => {
      const keys = req.result || [];
      for (const k of keys) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function deleteEntriesForVersion(db, version) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
    const store = tx.objectStore(DICT_STORES.ENTRIES);
    const index = store.index("version");
    const req = index.getAllKeys(IDBKeyRange.only(version));

    req.onsuccess = () => {
      const keys = req.result || [];
      for (const k of keys) {
        store.delete(k);
      }
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/**
 * Safely purge retired entries for a given packId whose version does not match activeVersion.
 * Note: failure during cleanup is caught and logged, never blocking new pack queries.
 */
async function purgeRetiredEntries(db, packId, currentActiveVersion) {
  try {
    const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
    const store = tx.objectStore(DICT_STORES.ENTRIES);
    const index = store.index("packId");
    const req = index.openCursor(IDBKeyRange.only(packId));

    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor) {
        const record = cursor.value;
        if (record.version !== currentActiveVersion) {
          cursor.delete();
        }
        cursor.continue();
      }
    };

    await new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("Failed to purge retired dictionary entries for pack:", packId, err);
  }
}

/**
 * Count entries with a specific version.
 */
async function countEntriesForVersion(db, version) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.ENTRIES, "readonly");
    const store = tx.objectStore(DICT_STORES.ENTRIES);
    const index = store.index("version");
    const req = index.count(IDBKeyRange.only(version));
    req.onsuccess = () => resolve(req.result || 0);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Install a dictionary pack from raw chunks with staging, checksum verification, and atomic activation.
 *
 * Safety workflow:
 * 1. Download or read each chunk's raw bytes/text.
 * 2. Verify SHA-256 against chunk's expected checksum in manifest.
 * 3. Write entries into staging area with temporary stagingVersion.
 * 4. Verify total staged entry count.
 * 5. Atomically activate new version: update activeVersion in packs store (O(1)).
 * 6. Clean up old version entries in background.
 * 7. If any step fails before activation, rollback staging entries and preserve old active dictionary!
 */
export async function installPackFromChunks(packMeta, chunkLoader, { onProgress = null } = {}) {
  if (!packMeta || !packMeta.packId || !Array.isArray(packMeta.chunks)) {
    throw new Error("Invalid pack metadata for chunked installation");
  }

  const db = await openDictDb();
  const packId = packMeta.packId;
  const currentActiveMeta = await getPackMeta(packId);
  const oldActiveVersion = currentActiveMeta?.activeVersion || null;

  const stagingVersion = `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const totalExpected = packMeta.entryCount;
  let stagedCount = 0;

  try {
    // 1. Process each chunk
    for (let cIdx = 0; cIdx < packMeta.chunks.length; cIdx++) {
      const chunkInfo = packMeta.chunks[cIdx];
      const rawText = await chunkLoader(chunkInfo.file);

      // Verify SHA-256 on raw string before parsing
      if (chunkInfo.checksum) {
        const computed = await computeStringSha256(rawText);
        if (computed !== chunkInfo.checksum) {
          throw new Error(`Checksum mismatch for chunk ${chunkInfo.file}: expected ${chunkInfo.checksum}, got ${computed}`);
        }
      }

      const chunkData = JSON.parse(rawText);
      const entries = chunkData.entries || [];
      const batchSize = 1000;

      for (let i = 0; i < entries.length; i += batchSize) {
        const batch = entries.slice(i, i + batchSize);
        await new Promise((resolve, reject) => {
          const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
          const store = tx.objectStore(DICT_STORES.ENTRIES);

          for (const rawEntry of batch) {
            const stagedEntry = {
              ...rawEntry,
              id: `${packId}_${stagingVersion}_${rawEntry.id}`,
              entryId: rawEntry.id,
              packId,
              version: stagingVersion,
              language: packMeta.language,
              lookupKeys: buildLookupKeys(rawEntry, packMeta.language)
            };
            store.put(stagedEntry);
          }

          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error);
        });

        stagedCount += batch.length;
        if (typeof onProgress === "function") {
          onProgress(stagedCount, totalExpected);
        }
      }
    }

    // 2. Verify total staged entries
    const actualCount = await countEntriesForVersion(db, stagingVersion);
    if (actualCount !== totalExpected) {
      throw new Error(`Staged entry count mismatch: expected ${totalExpected}, got ${actualCount}`);
    }

    // 3. Atomically activate new version in packs store (O(1))
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DICT_STORES.PACKS, "readwrite");
      const store = tx.objectStore(DICT_STORES.PACKS);
      store.put({
        packId,
        language: packMeta.language,
        name: packMeta.name || packId,
        version: packMeta.version || "1.0.0",
        activeVersion: stagingVersion,
        source: packMeta.source || "Unknown",
        sourceUrl: packMeta.sourceUrl || "",
        license: packMeta.license || "",
        attribution: packMeta.attribution || "",
        entryCount: stagedCount,
        reverseIndexed: packMeta.language === "ja",
        installedAt: Date.now()
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // 4. Safely clean up retired entries (including unversioned entries from v1)
    purgeRetiredEntries(db, packId, stagingVersion);

    return { success: true, packId, entryCount: stagedCount };
  } catch (err) {
    // Rollback: delete all staged entries, leaving existing active version untouched!
    try {
      await deleteEntriesForVersion(db, stagingVersion);
    } catch {}
    throw err;
  }
}

/**
 * Install a single dictionary pack object (used for test fixtures & backward compatibility)
 * with staging, checksum verification, and rollback on failure.
 */
export async function installPack(packData, { rawText = "", expectedChecksum = "", onProgress = null } = {}) {
  if (!packData || !packData.packId || !Array.isArray(packData.entries)) {
    throw new Error("Invalid dictionary pack data structure");
  }

  // Checksum verification on raw text if expectedChecksum provided
  if (expectedChecksum) {
    const rawToVerify = rawText || JSON.stringify(packData);
    const computed = await computeStringSha256(rawToVerify);
    if (computed && computed !== expectedChecksum) {
      throw new Error(`Dictionary pack checksum mismatch: expected ${expectedChecksum}, got ${computed}`);
    }
  }

  const db = await openDictDb();
  const packId = packData.packId;
  const currentActiveMeta = await getPackMeta(packId);
  const oldActiveVersion = currentActiveMeta?.activeVersion || null;

  const entries = packData.entries;
  const total = entries.length;
  const stagingVersion = `v_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const chunkSize = 500;

  try {
    // 1. Chunked import into staging version
    for (let i = 0; i < total; i += chunkSize) {
      const chunk = entries.slice(i, i + chunkSize);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
        const store = tx.objectStore(DICT_STORES.ENTRIES);

        for (const rawEntry of chunk) {
          const entry = {
            ...rawEntry,
            id: `${packId}_${stagingVersion}_${rawEntry.id}`,
            entryId: rawEntry.id,
            packId,
            version: stagingVersion,
            language: packData.language,
            lookupKeys: buildLookupKeys(rawEntry, packData.language)
          };
          store.put(entry);
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Transaction aborted"));
      });

      if (typeof onProgress === "function") {
        onProgress(Math.min(i + chunkSize, total), total);
      }
    }

    // 2. Controlled atomic switch: update packs store to activate staging version
    await new Promise((resolve, reject) => {
      const tx = db.transaction(DICT_STORES.PACKS, "readwrite");
      const store = tx.objectStore(DICT_STORES.PACKS);
      const meta = {
        packId: packData.packId,
        language: packData.language,
        name: packData.name || packData.packId,
        version: packData.version || "1.0.0",
        activeVersion: stagingVersion,
        source: packData.source || "Unknown",
        sourceUrl: packData.sourceUrl || "",
        license: packData.license || "",
        attribution: packData.attribution || "",
        entryCount: total,
        reverseIndexed: packData.language === "ja",
        installedAt: Date.now()
      };
      store.put(meta);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });

    // 3. Safely clean up retired entries (including unversioned entries from v1)
    purgeRetiredEntries(db, packId, stagingVersion);

    return { success: true, packId, entryCount: total };
  } catch (err) {
    // Rollback: clear any staging entries on error, preserving existing active pack
    try {
      await deleteEntriesForVersion(db, stagingVersion);
    } catch {}
    throw err;
  }
}

/**
 * Uninstall a dictionary pack and its entries.
 */
export async function uninstallPack(packId) {
  const db = await openDictDb();
  await deleteEntriesForPack(db, packId);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.PACKS, "readwrite");
    const store = tx.objectStore(DICT_STORES.PACKS);
    store.delete(packId);
    tx.oncomplete = () => resolve({ success: true, packId });
    tx.onerror = () => reject(tx.error);
  });
}

const EN_IRREGULAR_MAP = {
  went: ["go"], going: ["go"], goes: ["go"], gone: ["go"],
  better: ["good"], best: ["good"],
  worse: ["bad"], worst: ["bad"],
  was: ["be"], were: ["be"], been: ["be"], am: ["be"], is: ["be"], are: ["be"],
  had: ["have"], has: ["have"], having: ["have"],
  did: ["do"], done: ["do"], does: ["do"],
  said: ["say"],
  made: ["make"],
  took: ["take"], taken: ["take"],
  saw: ["see"], seen: ["see"],
  came: ["come"],
  knew: ["know"], known: ["know"],
  got: ["get"], gotten: ["get"],
  gave: ["give"], given: ["give"],
  found: ["find"],
  thought: ["think"],
  told: ["tell"],
  became: ["become"],
  left: ["leave"],
  felt: ["feel"],
  brought: ["bring"],
  began: ["begin"], begun: ["begin"],
  kept: ["keep"],
  held: ["hold"],
  wrote: ["write"], written: ["write"],
  stood: ["stand"],
  heard: ["hear"],
  meant: ["mean"],
  met: ["meet"],
  ran: ["run"],
  paid: ["pay"],
  sat: ["sit"],
  spoke: ["speak"], spoken: ["speak"],
  children: ["child"],
  men: ["man"],
  women: ["woman"],
  mice: ["mouse"],
  feet: ["foot"],
  teeth: ["tooth"]
};

const JA_GODAN_I_TO_U = {
  "い": "う",
  "き": "く",
  "ぎ": "ぐ",
  "し": "す",
  "ち": "つ",
  "に": "ぬ",
  "び": "ぶ",
  "み": "む",
  "り": "る"
};

const JA_GODAN_A_TO_U = {
  "か": "く",
  "が": "ぐ",
  "さ": "す",
  "た": "つ",
  "な": "ぬ",
  "ば": "ぶ",
  "ま": "む",
  "ら": "る",
  "わ": "う"
};

function addEnLemmaCandidates(w, add) {
  if (EN_IRREGULAR_MAP[w]) {
    for (const base of EN_IRREGULAR_MAP[w]) add(base);
  }

  // Plurals & 3rd-person singular
  if (w.endsWith("ies") && w.length > 4) {
    add(`${w.slice(0, -3)}y`);
  }
  if (w.endsWith("ves") && w.length > 4) {
    add(`${w.slice(0, -3)}f`);
    add(`${w.slice(0, -3)}fe`);
  }
  if (w.endsWith("es") && w.length > 3) {
    add(w.slice(0, -2));
  }
  if (w.endsWith("s") && !w.endsWith("ss") && w.length > 2) {
    add(w.slice(0, -1));
  }

  // Past & past participle
  if (w.endsWith("ied") && w.length > 4) {
    add(`${w.slice(0, -3)}y`);
  }
  if (w.endsWith("ed") && w.length > 3) {
    const stem = w.slice(0, -2);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(`${stem}e`);
  }

  // Progressive / gerund
  if (w.endsWith("ying") && w.length > 4) {
    add(`${w.slice(0, -4)}ie`);
  }
  if (w.endsWith("ing") && w.length > 4) {
    const stem = w.slice(0, -3);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(`${stem}e`);
  }

  // Comparatives & superlatives
  if (w.endsWith("ier") && w.length > 4) {
    add(`${w.slice(0, -3)}y`);
  }
  if (w.endsWith("iest") && w.length > 5) {
    add(`${w.slice(0, -4)}y`);
  }
  if (w.endsWith("er") && w.length > 3) {
    const stem = w.slice(0, -2);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(`${stem}e`);
  }
  if (w.endsWith("est") && w.length > 4) {
    const stem = w.slice(0, -3);
    if (stem.length >= 3 && stem[stem.length - 1] === stem[stem.length - 2]) {
      add(stem.slice(0, -1));
    }
    add(stem);
    add(`${stem}e`);
  }
}

function addJaVerbStemCandidates(stem, add) {
  if (!stem) return;
  add(`${stem}る`);
  const last = stem[stem.length - 1];
  if (JA_GODAN_I_TO_U[last]) {
    add(stem.slice(0, -1) + JA_GODAN_I_TO_U[last]);
  }
  for (const u of ["う", "く", "す", "つ", "ぬ", "ぶ", "む"]) {
    add(`${stem}${u}`);
  }
}

function addJaLemmaCandidates(w, add) {
  // Suru-verb irregulars & compound nouns (e.g. 勉強しました -> 勉強する, 勉強)
  const suruSuffixes = [
    "しませんでした", "しません", "しました", "しています", "していた",
    "している", "します", "しなかった", "しない", "した", "して", "する"
  ];
  for (const suffix of suruSuffixes) {
    if (w === suffix) {
      add("する");
      break;
    }
    if (w.endsWith(suffix) && w.length > suffix.length) {
      const prefix = w.slice(0, -suffix.length);
      add(`${prefix}する`);
      add(prefix);
    }
  }

  // Kuru irregulars
  const kuruMap = {
    "きました": ["来る", "くる"],
    "きません": ["来る", "くる"],
    "きませんでした": ["来る", "くる"],
    "きます": ["来る", "くる"],
    "きて": ["来る", "くる"],
    "きた": ["来る", "くる"],
    "こない": ["来る", "くる"],
    "こなかった": ["来る", "くる"],
    "来ました": ["来る"],
    "来ません": ["来る"],
    "来ませんでした": ["来る"],
    "来ます": ["来る"],
    "来て": ["来る"],
    "来た": ["来る"],
    "来ない": ["来る"],
    "来なかった": ["来る"]
  };
  if (kuruMap[w]) {
    for (const base of kuruMap[w]) add(base);
  }

  // Polite masu forms
  for (const suffix of ["ませんでした", "ました", "ません", "ます"]) {
    if (w.endsWith(suffix) && w.length > suffix.length) {
      addJaVerbStemCandidates(w.slice(0, -suffix.length), add);
      break;
    }
  }

  // Te / Ta forms (ordered longest first)
  for (const suffix of ["ていました", "ていません", "ています", "ていた", "ている", "ていない", "て", "た"]) {
    if (w.endsWith(suffix) && w.length > suffix.length) {
      const stem = w.slice(0, -suffix.length);
      if (stem === "いっ") add("いく");
      if (stem === "行っ") add("行く");
      add(`${stem}る`);
      if (stem.endsWith("っ") && stem.length > 1) {
        const root = stem.slice(0, -1);
        for (const u of ["う", "つ", "る"]) add(`${root}${u}`);
      } else if (stem.endsWith("い") && stem.length > 1) {
        add(`${stem.slice(0, -1)}く`);
      } else if (stem.endsWith("し") && stem.length > 1) {
        add(`${stem.slice(0, -1)}す`);
      }
      break;
    }
  }

  for (const suffix of ["でいます", "でいた", "でいる", "で", "だ"]) {
    if (w.endsWith(suffix) && w.length > suffix.length) {
      const stem = w.slice(0, -suffix.length);
      if (stem.endsWith("ん") && stem.length > 1) {
        const root = stem.slice(0, -1);
        for (const u of ["む", "ぶ", "ぬ"]) add(`${root}${u}`);
      } else if (stem.endsWith("い") && stem.length > 1) {
        add(`${stem.slice(0, -1)}ぐ`);
      }
      break;
    }
  }

  // Plain negative (ない / なかった)
  for (const suffix of ["なかった", "ない"]) {
    if (w.endsWith(suffix) && w.length > suffix.length) {
      const stem = w.slice(0, -suffix.length);
      add(`${stem}る`);
      const last = stem[stem.length - 1];
      if (JA_GODAN_A_TO_U[last]) {
        add(stem.slice(0, -1) + JA_GODAN_A_TO_U[last]);
      }
      break;
    }
  }

  // I-adjective de-inflections
  if (w === "よかった" || w === "よくない" || w === "よくなかった" || w === "よくて") {
    add("よい");
    add("いい");
  }
  for (const suffix of ["くなかった", "かった", "くない", "くて"]) {
    if (w.endsWith(suffix) && w.length > suffix.length) {
      add(`${w.slice(0, -suffix.length)}い`);
      break;
    }
  }
}

/**
 * Generate ordered base-form (lemma) candidates for an inflected English or Japanese word.
 */
export function generateLemmaCandidates(rawWord, lang = null) {
  const w = (rawWord || "").trim().toLowerCase();
  if (!w || w.length < 2) return [];

  const candidates = new Set();
  const add = (c) => {
    if (c && c !== w && c.length >= 1) {
      candidates.add(c);
    }
  };

  const resolvedLang = lang || (/[\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(w) ? "ja" : "en");

  if (resolvedLang === "en") {
    addEnLemmaCandidates(w, add);
  } else if (resolvedLang === "ja") {
    addJaLemmaCandidates(w, add);
  }

  return Array.from(candidates);
}

function filterAndSortEntries(results, activeVersionMap, packLangMap, lang) {
  let filtered = (results || []).filter((r) => {
    const activeVer = activeVersionMap.get(r.packId);
    return !activeVer || r.version === activeVer;
  });

  if (lang) {
    filtered = filtered.filter((r) => (r.language || packLangMap.get(r.packId)) === lang);
  }

  filtered.sort((a, b) => (b.common ? 1 : 0) - (a.common ? 1 : 0));
  return filtered;
}

function queryLookupKeysExact(index, key) {
  return new Promise((resolve, reject) => {
    const req = index.getAll(IDBKeyRange.only(key));
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

function queryLookupKeysPrefix(index, prefix, activeVersionMap, packLangMap, lang, limit) {
  return new Promise((resolve, reject) => {
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const req = index.openCursor(range);
    const seenIds = new Set();
    const collected = [];
    let scanned = 0;
    const maxScan = Math.max(200, limit * 25);

    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor || scanned >= maxScan) {
        collected.sort((a, b) => {
          const commonDiff = (b.common ? 1 : 0) - (a.common ? 1 : 0);
          if (commonDiff !== 0) return commonDiff;
          return (a.word || "").length - (b.word || "").length;
        });
        resolve(collected.slice(0, limit));
        return;
      }

      scanned++;
      const r = cursor.value;
      const activeVer = activeVersionMap.get(r.packId);
      const isActive = !activeVer || r.version === activeVer;
      const matchesLang = !lang || (r.language || packLangMap.get(r.packId)) === lang;

      if (isActive && matchesLang && !seenIds.has(r.id)) {
        seenIds.add(r.id);
        collected.push({ ...r, matchType: "prefix" });
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Point lookup for words using IndexedDB multi-entry index (O(1) memory per query),
 * with automatic lemma de-inflection and prefix-suggestion fallbacks.
 * Only returns entries belonging to currently active pack versions!
 */
export async function lookupWord(rawWord, { lang = null, limit = 10, allowPrefix = true } = {}) {
  const word = (rawWord || "").trim().toLowerCase();
  if (!word) return [];

  const db = await openDictDb();
  const installedPacks = await getInstalledPacks();
  if (installedPacks.length === 0) return [];

  const activeVersionMap = new Map();
  const packLangMap = new Map();
  for (const p of installedPacks) {
    if (p.activeVersion) {
      activeVersionMap.set(p.packId, p.activeVersion);
    }
    if (p.language) {
      packLangMap.set(p.packId, p.language);
    }
  }

  const tx = db.transaction(DICT_STORES.ENTRIES, "readonly");
  const store = tx.objectStore(DICT_STORES.ENTRIES);
  const index = store.index("lookupKeys");

  // 1. Exact lookup
  const exactRaw = await queryLookupKeysExact(index, word);
  const exactHits = filterAndSortEntries(exactRaw, activeVersionMap, packLangMap, lang);
  if (exactHits.length > 0) {
    return exactHits.slice(0, limit);
  }

  // 2. Lemma / de-inflection fallback
  const candidates = generateLemmaCandidates(word, lang);
  for (const candidate of candidates) {
    const candidateRaw = await queryLookupKeysExact(index, candidate);
    const candidateHits = filterAndSortEntries(candidateRaw, activeVersionMap, packLangMap, lang);
    if (candidateHits.length > 0) {
      return candidateHits.slice(0, limit).map((entry) => ({
        ...entry,
        matchedForm: candidate
      }));
    }
  }

  // 3. Prefix suggestion fallback
  if (allowPrefix && word.length >= 2) {
    return await queryLookupKeysPrefix(index, word, activeVersionMap, packLangMap, lang, limit);
  }

  return [];
}

/**
 * Upgrade a legacy JA->EN pack installation in-place to populate "en:" reverse lookupKeys.
 */
export async function ensureReverseIndexForPack(packId = "ja_jmdict") {
  if (!packId) return { updated: false, count: 0 };
  if (reverseIndexInFlight.has(packId)) {
    return reverseIndexInFlight.get(packId);
  }

  const task = (async () => {
    const db = await openDictDb();
    const packMeta = await getPackMeta(packId);
    if (!packMeta || packMeta.reverseIndexed === true) {
      return { updated: false, count: 0 };
    }

    const lang = packMeta.language || (packId === "ja_jmdict" ? "ja" : null);
    if (lang !== "ja") {
      return { updated: false, count: 0 };
    }

    const allKeys = await new Promise((resolve, reject) => {
      const tx = db.transaction(DICT_STORES.ENTRIES, "readonly");
      const store = tx.objectStore(DICT_STORES.ENTRIES);
      const index = store.index("packId");
      const req = index.getAllKeys(IDBKeyRange.only(packId));
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });

    const activeVersion = packMeta.activeVersion || null;
    const batchSize = 1000;
    let updatedCount = 0;

    for (let i = 0; i < allKeys.length; i += batchSize) {
      const batchKeys = allKeys.slice(i, i + batchSize);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(DICT_STORES.ENTRIES, "readwrite");
        const store = tx.objectStore(DICT_STORES.ENTRIES);

        for (const key of batchKeys) {
          const getReq = store.get(key);
          getReq.onsuccess = () => {
            const entry = getReq.result;
            if (!entry) return;
            if (activeVersion && entry.version !== activeVersion) return;
            const nextLookupKeys = buildLookupKeys(entry, lang);
            store.put({
              ...entry,
              language: entry.language || lang,
              lookupKeys: nextLookupKeys
            });
            updatedCount++;
          };
        }

        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error("Reverse index batch transaction aborted"));
      });
    }

    await new Promise((resolve, reject) => {
      const tx = db.transaction(DICT_STORES.PACKS, "readwrite");
      const store = tx.objectStore(DICT_STORES.PACKS);
      const getReq = store.get(packId);
      getReq.onsuccess = () => {
        const latestMeta = getReq.result;
        if (latestMeta) {
          store.put({
            ...latestMeta,
            reverseIndexed: true
          });
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });

    return { updated: true, count: updatedCount };
  })();

  reverseIndexInFlight.set(packId, task);
  try {
    return await task;
  } finally {
    reverseIndexInFlight.delete(packId);
  }
}

function getReverseGlossScore(entry, targetLower) {
  if (!entry || !Array.isArray(entry.senses)) return 2;
  let best = 2;
  for (const sense of entry.senses) {
    if (!sense || !Array.isArray(sense.glosses)) continue;
    for (const rawGloss of sense.glosses) {
      const cleaned = normalizeReverseGloss(rawGloss);
      if (!cleaned) continue;
      if (cleaned === targetLower) return 0;
      if (cleaned === `to ${targetLower}` && best > 1) best = 1;
    }
  }
  return best;
}

function sortReverseEntries(entries, targetLower) {
  return entries.sort((a, b) => {
    const commonDiff = (b.common ? 1 : 0) - (a.common ? 1 : 0);
    if (commonDiff !== 0) return commonDiff;
    const exactDiff = getReverseGlossScore(a, targetLower) - getReverseGlossScore(b, targetLower);
    if (exactDiff !== 0) return exactDiff;
    return (a.word || "").length - (b.word || "").length;
  });
}

function filterActiveJaEntries(results, activeVersionMap, packLangMap) {
  const seenIds = new Set();
  const deduped = [];
  for (const r of results || []) {
    if (!r || seenIds.has(r.id)) continue;
    const activeVer = activeVersionMap.get(r.packId);
    if (activeVer && r.version !== activeVer) continue;
    const entryLang = r.language || packLangMap.get(r.packId);
    if (entryLang !== "ja" && r.packId !== "ja_jmdict") continue;
    seenIds.add(r.id);
    deduped.push(r);
  }
  return deduped;
}

function queryReversePrefix(index, prefix, targetLower, activeVersionMap, packLangMap, limit) {
  return new Promise((resolve, reject) => {
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`);
    const req = index.openCursor(range);
    const seenIds = new Set();
    const collected = [];
    let scanned = 0;
    const maxScan = Math.max(200, limit * 25);

    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (!cursor || scanned >= maxScan) {
        sortReverseEntries(collected, targetLower);
        resolve(collected.slice(0, limit));
        return;
      }

      scanned++;
      const r = cursor.value;
      const activeVer = activeVersionMap.get(r.packId);
      const isActive = !activeVer || r.version === activeVer;
      const entryLang = r.language || packLangMap.get(r.packId);
      const isJa = entryLang === "ja" || r.packId === "ja_jmdict";

      if (isActive && isJa && !seenIds.has(r.id)) {
        seenIds.add(r.id);
        collected.push({ ...r, matchType: "prefix", direction: "en-ja" });
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
}

/**
 * Reverse lookup: search English words/phrases against active Japanese JMdict packs ("en:" keys).
 */
export async function lookupEnglishToJapanese(rawWord, { limit = 10, allowPrefix = true } = {}) {
  const word = (rawWord || "").trim().toLowerCase();
  if (!word) return [];

  const db = await openDictDb();
  const installedPacks = await getInstalledPacks();
  if (installedPacks.length === 0) return [];

  const activeVersionMap = new Map();
  const packLangMap = new Map();
  let hasJaPack = false;
  for (const p of installedPacks) {
    if (p.activeVersion) {
      activeVersionMap.set(p.packId, p.activeVersion);
    }
    if (p.language) {
      packLangMap.set(p.packId, p.language);
    }
    if (p.language === "ja" || p.packId === "ja_jmdict") {
      hasJaPack = true;
    }
  }
  if (!hasJaPack) return [];

  const tx = db.transaction(DICT_STORES.ENTRIES, "readonly");
  const store = tx.objectStore(DICT_STORES.ENTRIES);
  const index = store.index("lookupKeys");

  // 1. Exact match on "en:" + word (and "en:to " + word)
  const [bareRaw, toRaw] = await Promise.all([
    queryLookupKeysExact(index, `en:${word}`),
    queryLookupKeysExact(index, `en:to ${word}`)
  ]);
  const exactHits = filterActiveJaEntries([...bareRaw, ...toRaw], activeVersionMap, packLangMap);
  if (exactHits.length > 0) {
    sortReverseEntries(exactHits, word);
    return exactHits.slice(0, limit).map((entry) => ({
      ...entry,
      direction: "en-ja"
    }));
  }

  // 2. English lemmatization fallback
  const candidates = generateLemmaCandidates(word, "en");
  for (const candidate of candidates) {
    const [candBareRaw, candToRaw] = await Promise.all([
      queryLookupKeysExact(index, `en:${candidate}`),
      queryLookupKeysExact(index, `en:to ${candidate}`)
    ]);
    const candHits = filterActiveJaEntries([...candBareRaw, ...candToRaw], activeVersionMap, packLangMap);
    if (candHits.length > 0) {
      sortReverseEntries(candHits, candidate);
      return candHits.slice(0, limit).map((entry) => ({
        ...entry,
        matchedForm: candidate,
        direction: "en-ja"
      }));
    }
  }

  // 3. Prefix fallback
  if (allowPrefix && word.length >= 3) {
    return await queryReversePrefix(index, `en:${word}`, word, activeVersionMap, packLangMap, limit);
  }

  return [];
}

/**
 * AI Cache Accessors
 */
export async function getAiCache(cacheKey) {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.AI_CACHE, "readonly");
    const store = tx.objectStore(DICT_STORES.AI_CACHE);
    const req = store.get(cacheKey);
    req.onsuccess = () => resolve(req.result?.value || null);
    req.onerror = () => reject(req.error);
  });
}

export async function setAiCache(cacheKey, value) {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.AI_CACHE, "readwrite");
    const store = tx.objectStore(DICT_STORES.AI_CACHE);
    store.put({ cacheKey, value, timestamp: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearAiCacheDb() {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.AI_CACHE, "readwrite");
    const store = tx.objectStore(DICT_STORES.AI_CACHE);
    store.clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/**
 * Search History Accessors
 */
export async function addHistoryEntry(word, lang) {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.HISTORY, "readwrite");
    const store = tx.objectStore(DICT_STORES.HISTORY);
    store.add({ word, lang, timestamp: Date.now() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function getHistoryEntries(limit = 50) {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.HISTORY, "readonly");
    const store = tx.objectStore(DICT_STORES.HISTORY);
    const index = store.index("timestamp");
    const req = index.openCursor(null, "prev");
    const items = [];

    req.onsuccess = (e) => {
      const cursor = e.target.result;
      if (cursor && items.length < limit) {
        items.push(cursor.value);
        cursor.continue();
      } else {
        resolve(items);
      }
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearHistoryDb() {
  const db = await openDictDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(DICT_STORES.HISTORY, "readwrite");
    const store = tx.objectStore(DICT_STORES.HISTORY);
    store.clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export {
  clearAiCacheDb as clearAiCache,
  addHistoryEntry as addHistory,
  clearHistoryDb as clearHistory
};
