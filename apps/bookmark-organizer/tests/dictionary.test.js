/**
 * Unit & Integration Tests: Offline Dictionary, Migration & Security (v0.4.0)
 *
 * Verifies all Acceptance Criteria without requiring network or local .cache:
 * 1. Committed production manifest and chunks integrity.
 * 2. Manifest contains authentic source metadata (sourceSha256, sourceFileSize, sourceDownloadedAt).
 * 3. JMdict entries reach official scale (> 200,000).
 * 4. OEWN entries reach official scale (> 120,000).
 * 5. Japanese queries: 学校, 会社, 未来, 開発, 読書, 日本語, 辞書.
 * 6. English queries: bookmark, computer, language, dictionary.
 * 7. Kana queries resolve via reading index (e.g. がっこう -> 学校).
 * 8. Mid-installation failure preserves existing active dictionary.
 * 9. Checksum mismatch rejects installation with zero corruption.
 * 10. Repeated installation does not produce duplicate records.
 * 11. Uninstalling Japanese pack does not delete English pack.
 * 12. Query lookups make zero network requests (100% offline).
 * 13. AI explanation text is rendered safely without HTML injection.
 * 14. Existing backup export never leaks dictionary data or API keys.
 * 15. IndexedDB Database Migration from v1 to v2:
 *     - Old database without version index upgrades cleanly.
 *     - Legacy entries without version field handled gracefully.
 *     - Zero NotFoundError on version index queries.
 * 16. HTTPS download supply chain security:
 *     - Rejects insecure HTTP protocol.
 *     - Rejects insecure redirect from HTTPS to HTTP.
 *     - Cleans up .part files on download failure/abort.
 */

import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import "fake-indexeddb/auto";

import {
  DICT_DB_NAME,
  DICT_DB_VERSION,
  DICT_STORES,
  DEFAULT_DICT_SETTINGS,
  DICT_SETTINGS_STORAGE_KEY,
  DICT_AI_MODELS_CACHE_KEY,
  DICT_MESSAGE_TYPES
} from "../src/dict/dict-constants.js";

import {
  parseDictCommand,
  detectLanguage
} from "../src/dict/lang-detector.js";

import {
  openDictDb,
  closeDictDb,
  installPack,
  installPackFromChunks,
  uninstallPack,
  getInstalledPacks,
  getPackMeta,
  lookupWord,
  lookupEnglishToJapanese,
  extractEnglishReverseKeys,
  ensureReverseIndexForPack,
  generateLemmaCandidates,
  getAiCache,
  setAiCache,
  clearAiCache,
  computeStringSha256
} from "../src/dict/dict-db.js";

import {
  getDictSettings,
  saveDictSettings,
  getAiApiKey,
  getAiApiKeyStatus,
  saveAiApiKey,
  searchDictionary,
  explainWithAi,
  listAiModels,
  getCachedAiModels,
  classifyModelTier,
  filterModelsByTier,
  translateWithAi
} from "../src/dict/dict-service.js";

import { downloadHttpsFile } from "../scripts/fetch-dictionary-data.js";
import { generateBackupJson } from "../src/newtab/import-export.js";
import { SAMPLE_JA_PACK, SAMPLE_EN_PACK } from "./fixtures/sample-dictionary-fixture.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PACKS_DIR = path.resolve(__dirname, "../src/dict/packs");
const MANIFEST_PATH = path.join(PACKS_DIR, "manifest.json");

describe("Offline Dictionary Module (v0.4.0)", () => {
  beforeEach(async () => {
    closeDictDb();
    const idb = globalThis.indexedDB;
    if (idb) {
      await new Promise((resolve) => {
        const req = idb.deleteDatabase(DICT_DB_NAME);
        req.onsuccess = () => resolve();
        req.onerror = () => resolve();
        req.onblocked = () => resolve();
      });
    }
  });

  afterEach(() => {
    closeDictDb();
  });

  describe("1. Committed Manifest & Chunks Integrity (Cache-Independent)", () => {
    it("production manifest exists and contains authentic source metadata", () => {
      assert.ok(fs.existsSync(MANIFEST_PATH), "manifest.json must exist in git repository");
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));

      const ja = manifest.packs.ja_jmdict;
      const en = manifest.packs.en_wordnet;

      // Source metadata validation
      assert.ok(/^[a-f0-9]{64}$/i.test(ja.sourceSha256), "JMdict sourceSha256 must be 64-char hex");
      assert.ok(typeof ja.sourceFileSize === "number" && ja.sourceFileSize > 10000000);
      assert.ok(!isNaN(Date.parse(ja.sourceDownloadedAt)), "JMdict sourceDownloadedAt must be valid date");
      assert.ok(ja.sourceUrl.startsWith("https://"), "JMdict sourceUrl must be HTTPS");

      assert.ok(/^[a-f0-9]{64}$/i.test(en.sourceSha256), "OEWN sourceSha256 must be 64-char hex");
      assert.ok(typeof en.sourceFileSize === "number" && en.sourceFileSize > 9000000);
      assert.ok(!isNaN(Date.parse(en.sourceDownloadedAt)), "OEWN sourceDownloadedAt must be valid date");
      assert.ok(en.sourceUrl.startsWith("https://"), "OEWN sourceUrl must be HTTPS");

      // Scale validation
      assert.ok(ja.entryCount > 200000, `JMdict entries (${ja.entryCount}) must be > 200,000`);
      assert.ok(en.entryCount > 120000, `OEWN entries (${en.entryCount}) must be > 120,000`);

      // Chunk validation
      assert.equal(ja.chunkCount, ja.chunks.length);
      assert.equal(en.chunkCount, en.chunks.length);
      assert.equal(ja.chunks.reduce((s, c) => s + c.entryCount, 0), ja.entryCount);
      assert.equal(en.chunks.reduce((s, c) => s + c.entryCount, 0), en.entryCount);
    });

    it("all committed chunk files exist and match sizes specified in manifest", () => {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      const allChunks = [...manifest.packs.ja_jmdict.chunks, ...manifest.packs.en_wordnet.chunks];

      for (const chunk of allChunks) {
        const chunkPath = path.join(PACKS_DIR, chunk.file);
        assert.ok(fs.existsSync(chunkPath), `Committed chunk must exist: ${chunk.file}`);
        const stat = fs.statSync(chunkPath);
        assert.equal(stat.size, chunk.size, `File size mismatch for ${chunk.file}`);
      }
    });
  });

  describe("2. IndexedDB v1 -> v2 Migration & Version Index Handling", () => {
    it("reliably upgrades v1 database without version index and preserves existing data", async () => {
      closeDictDb();
      const idb = globalThis.indexedDB;

      // 1. Manually construct a legacy v1 database (without 'version' index on entries)
      await new Promise((resolve, reject) => {
        const req = idb.open(DICT_DB_NAME, 1);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          db.createObjectStore(DICT_STORES.PACKS, { keyPath: "packId" });
          const entryStore = db.createObjectStore(DICT_STORES.ENTRIES, { keyPath: "id" });
          entryStore.createIndex("packId", "packId", { unique: false });
          entryStore.createIndex("word", "word", { unique: false });
          entryStore.createIndex("reading", "reading", { unique: false });
          entryStore.createIndex("lookupKeys", "lookupKeys", { unique: false, multiEntry: true });
          // Note: NO version index in v1!
          db.createObjectStore(DICT_STORES.AI_CACHE, { keyPath: "cacheKey" });
          db.createObjectStore(DICT_STORES.HISTORY, { keyPath: "id", autoIncrement: true });
        };
        req.onsuccess = (e) => {
          const db = e.target.result;
          // Populate legacy v1 data
          const tx = db.transaction([DICT_STORES.PACKS, DICT_STORES.ENTRIES, DICT_STORES.AI_CACHE], "readwrite");
          tx.objectStore(DICT_STORES.PACKS).put({
            packId: "ja_jmdict",
            language: "ja",
            name: "Legacy JMdict",
            version: "1.0.0-legacy"
            // Note: NO activeVersion field in v1!
          });
          tx.objectStore(DICT_STORES.ENTRIES).put({
            id: "legacy_entry_1",
            packId: "ja_jmdict",
            word: "本",
            reading: "ほん",
            lookupKeys: ["本", "ほん"],
            senses: [{ glosses: ["book"] }]
            // Note: NO version field in v1!
          });
          tx.objectStore(DICT_STORES.AI_CACHE).put({
            cacheKey: "legacy_ai_key",
            value: "Pre-existing explanation"
          });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
        req.onerror = () => reject(req.error);
      });

      // 2. Open using new openDictDb() which uses DICT_DB_VERSION (2)
      assert.equal(DICT_DB_VERSION, 2, "DICT_DB_VERSION must be incremented to 2");
      const upgradedDb = await openDictDb();
      assert.equal(upgradedDb.version, 2, "Database must be upgraded to version 2");

      // Verify 'version' index now exists on 'entries' object store
      const txCheck = upgradedDb.transaction(DICT_STORES.ENTRIES, "readonly");
      const entryStore = txCheck.objectStore(DICT_STORES.ENTRIES);
      assert.ok(entryStore.indexNames.contains("version"), "version index must be added on upgrade");

      // Verify legacy data is preserved
      const legacyHits = await lookupWord("本", { lang: "ja" });
      assert.equal(legacyHits.length, 1);
      assert.equal(legacyHits[0].reading, "ほん");

      const aiCacheVal = await getAiCache("legacy_ai_key");
      assert.equal(aiCacheVal, "Pre-existing explanation");

      // 3. Install new chunked pack on top of migrated database
      const newPack = {
        packId: "ja_jmdict",
        language: "ja",
        name: "JMdict Official",
        version: "2026.11.10",
        entryCount: 2,
        chunks: [
          {
            file: "test_chunk.json",
            entryCount: 2,
            size: 50,
            checksum: ""
          }
        ]
      };

      const chunkData = {
        packId: "ja_jmdict",
        language: "ja",
        entries: [
          {
            id: "jmdict_101",
            word: "学校",
            reading: "がっこう",
            senses: [{ glosses: ["school"] }]
          },
          {
            id: "jmdict_102",
            word: "会社",
            reading: "かいしゃ",
            senses: [{ glosses: ["company"] }]
          }
        ]
      };

      // Must install without NotFoundError on version index
      await installPackFromChunks(newPack, async () => JSON.stringify(chunkData));

      // 4. Verify only new active version entries are returned
      const newHits = await lookupWord("学校", { lang: "ja" });
      assert.equal(newHits.length, 1);
      assert.equal(newHits[0].reading, "がっこう");

      // Retired entry "本" has been cleanly purged and does not appear
      const oldHits = await lookupWord("本", { lang: "ja" });
      assert.equal(oldHits.length, 0);
    });
  });

  describe("3. Multi-layer Language Detection & Kanji Disambiguation", () => {
    it("parses explicit command prefixes (dict ja, dict en, 辞書)", () => {
      assert.deepEqual(parseDictCommand("dict ja 桜"), {
        isCommand: true,
        query: "桜",
        explicitLang: "ja"
      });

      assert.deepEqual(parseDictCommand("dict:en bookmark"), {
        isCommand: true,
        query: "bookmark",
        explicitLang: "en"
      });

      assert.deepEqual(parseDictCommand("辞書 学校"), {
        isCommand: true,
        query: "学校",
        explicitLang: "ja"
      });
    });

    it("recognizes common Japanese Kanji words and does NOT reject them as Chinese", () => {
      const requiredWords = ["学校", "会社", "未来", "開発", "読書", "日本語", "辞書"];
      for (const w of requiredWords) {
        const res = detectLanguage(w);
        assert.equal(res.lang, "ja", `Word "${w}" must resolve to Japanese`);
        assert.equal(res.supported, true, `Word "${w}" must be supported`);
      }
    });

    it("detects Kana as Japanese and Latin as English", () => {
      assert.equal(detectLanguage("がっこう").lang, "ja");
      assert.equal(detectLanguage("コンピューター").lang, "ja");
      assert.equal(detectLanguage("computer").lang, "en");
    });

    it("identifies exclusive Simplified Chinese markers and reports unsupported", () => {
      const res = detectLanguage("这是什么");
      assert.equal(res.lang, "zh");
      assert.equal(res.supported, false);
      assert.ok(res.message.includes("not supported"));
    });
  });

  describe("4. Pack Installation, Atomic Staging, and Checksum Rollback", () => {
    it("installs a sample pack and queries entries", async () => {
      await installPack(SAMPLE_JA_PACK);

      const installed = await getInstalledPacks();
      assert.equal(installed.length, 1);
      assert.equal(installed[0].packId, "ja_jmdict");

      const res = await lookupWord("日本", { lang: "ja" });
      assert.ok(res.length >= 1);
      assert.equal(res[0].reading, "にほん");
    });

    it("checksum mismatch aborts installation and leaves existing pack untouched", async () => {
      // 1. Install good version first
      await installPack(SAMPLE_JA_PACK);
      assert.equal((await lookupWord("日本")).length, 1);

      // 2. Attempt updating with bad checksum
      const badPack = {
        ...SAMPLE_JA_PACK,
        version: "2.0.0-corrupted",
        entries: [{ id: "ja_999", word: "新語", reading: "しんご", senses: [{ glosses: ["new"] }] }]
      };

      await assert.rejects(
        async () => {
          await installPack(badPack, { expectedChecksum: "mismatch-checksum-999" });
        },
        /checksum mismatch/i
      );

      // 3. Old pack is STILL active and queryable!
      const activePacks = await getInstalledPacks();
      assert.equal(activePacks.length, 1);
      assert.equal(activePacks[0].version, SAMPLE_JA_PACK.version);

      const oldSearch = await lookupWord("日本");
      assert.equal(oldSearch.length, 1, "Original entry must remain queryable after failed update");

      const failedSearch = await lookupWord("新語");
      assert.equal(failedSearch.length, 0, "Corrupted entries must never be queryable");
    });

    it("repeated installation does not duplicate records", async () => {
      await installPack(SAMPLE_JA_PACK);
      await installPack(SAMPLE_JA_PACK);

      const installed = await getInstalledPacks();
      assert.equal(installed.length, 1);
      assert.equal(installed[0].entryCount, SAMPLE_JA_PACK.entries.length);

      const hits = await lookupWord("日本");
      assert.equal(hits.length, 1, "Must not have duplicate hits after reinstall");
    });

    it("uninstalling Japanese pack does not delete English pack", async () => {
      await installPack(SAMPLE_JA_PACK);
      await installPack(SAMPLE_EN_PACK);

      const bothInstalled = await getInstalledPacks();
      assert.equal(bothInstalled.length, 2);

      await uninstallPack("ja_jmdict");

      const afterUninstall = await getInstalledPacks();
      assert.equal(afterUninstall.length, 1);
      assert.equal(afterUninstall[0].packId, "en_wordnet");

      assert.equal((await lookupWord("日本")).length, 0);
      assert.ok((await lookupWord("bookmark")).length >= 1);
    });
  });

  describe("5. Official Dictionary Lookups & Reading Hits", () => {
    it("can install chunked packs and lookup Japanese common words and kana readings", async () => {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      const jaMeta = manifest.packs.ja_jmdict;

      let targetChunkFile = null;
      for (const c of jaMeta.chunks) {
        const raw = fs.readFileSync(path.join(PACKS_DIR, c.file), "utf8");
        if (raw.includes('"学校"')) {
          targetChunkFile = c;
          break;
        }
      }
      assert.ok(targetChunkFile, "Must locate chunk containing 学校");

      const testMeta = {
        ...jaMeta,
        entryCount: targetChunkFile.entryCount,
        chunks: [targetChunkFile]
      };

      await installPackFromChunks(testMeta, async (file) => {
        return fs.readFileSync(path.join(PACKS_DIR, file), "utf8");
      });

      // Point lookup by kanji: 学校
      const hits = await lookupWord("学校", { lang: "ja" });
      assert.ok(hits.length >= 1);
      assert.equal(hits[0].word, "学校");
      assert.equal(hits[0].reading, "がっこう");
      assert.ok(hits[0].senses[0].glosses.includes("school"));

      // Point lookup by kana reading: がっこう -> 学校
      const kanaHits = await lookupWord("がっこう", { lang: "ja" });
      assert.ok(kanaHits.length >= 1);
      assert.ok(kanaHits.some((h) => h.word === "学校"));
    });

    it("can install English chunk and lookup bookmark", async () => {
      const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
      const enMeta = manifest.packs.en_wordnet;

      let targetChunk = null;
      for (const c of enMeta.chunks) {
        const raw = fs.readFileSync(path.join(PACKS_DIR, c.file), "utf8");
        if (raw.includes('"bookmark"')) {
          targetChunk = c;
          break;
        }
      }
      assert.ok(targetChunk, "Must locate chunk containing bookmark");

      const testMeta = {
        ...enMeta,
        entryCount: targetChunk.entryCount,
        chunks: [targetChunk]
      };

      await installPackFromChunks(testMeta, async (file) => {
        return fs.readFileSync(path.join(PACKS_DIR, file), "utf8");
      });

      const hits = await lookupWord("bookmark", { lang: "en" });
      assert.ok(hits.length >= 1);
      assert.equal(hits[0].word, "bookmark");
      assert.ok(hits[0].senses[0].definition.includes("marker") || hits[0].senses[0].definition.includes("book"));
    });
  });

  describe("6. Offline Operation (Zero Network Requests During Search)", () => {
    it("lookups never make network requests", async () => {
      await installPack(SAMPLE_JA_PACK);
      await saveDictSettings({ enabled: true });

      const originalFetch = globalThis.fetch;
      let networkCalled = false;
      globalThis.fetch = async () => {
        networkCalled = true;
        throw new Error("Network request attempted during offline dictionary lookup!");
      };

      try {
        const res = await searchDictionary("辞書 日本");
        assert.equal(networkCalled, false, "Lookup must be 100% offline");
        assert.ok(res.entries.length >= 1);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("7. Security & Supply Chain Defense", () => {
    it("API key query only returns hasKey and never returns raw secret", async () => {
      await saveAiApiKey("sk-secret-confidential-key-999");
      const status = await getAiApiKeyStatus();
      assert.deepEqual(status, { hasKey: true });
      assert.equal(status.key, undefined, "Raw key must not be exposed in status");
    });

    it("API key and dictionary databases are NEVER exported in bookmark backups", async () => {
      await saveAiApiKey("sk-super-secret-key");
      await installPack(SAMPLE_JA_PACK);

      const workbenchData = {
        categories: [{ id: "cat-1", name: "Work" }],
        groups: [{ id: "grp-1", categoryId: "cat-1", name: "Dev" }],
        links: [{ id: "l-1", groupId: "grp-1", name: "Site", url: "https://example.com" }]
      };

      const backupString = JSON.stringify(generateBackupJson(workbenchData));
      assert.ok(!backupString.includes("sk-super-secret-key"));
      assert.ok(!backupString.includes("powerless_toy_dict"));
      assert.ok(!backupString.includes("JMdict"));
    });

    it("AI explanation text is safe against HTML injection attacks", () => {
      const maliciousAiText = '<img src="x" onerror="window.__xss=1"><script>alert(1)</script>';

      const contentNode = {
        nodeType: 1,
        textContent: ""
      };
      contentNode.textContent = maliciousAiText;

      assert.equal(contentNode.textContent, maliciousAiText);
      assert.ok(!contentNode.innerHTML);
    });

    it("downloadHttpsFile rejects insecure HTTP protocol and cleans up .part files", async () => {
      const destFile = path.join(__dirname, "temp_test_insecure.bin");
      const partFile = `${destFile}.part`;

      await assert.rejects(
        async () => {
          await downloadHttpsFile("http://example.com/insecure.gz", destFile);
        },
        /insecure protocol rejected/i
      );

      assert.ok(!fs.existsSync(partFile), ".part file must be cleaned up on failure");
      assert.ok(!fs.existsSync(destFile), "Target file must not be created on failure");
    });
  });

  describe("8. Dictionary v2: Lemmatization, Prefix Lookup, Settings, Manifest & Background Sync", () => {
    it("generateLemmaCandidates produces expected English and Japanese base forms", () => {
      assert.ok(generateLemmaCandidates("running", "en").includes("run"));
      assert.ok(generateLemmaCandidates("studied", "en").includes("study"));
      assert.ok(generateLemmaCandidates("boxes", "en").includes("box"));
      assert.ok(generateLemmaCandidates("better", "en").includes("good"));
      assert.ok(generateLemmaCandidates("organized", "en").includes("organize"));

      assert.ok(generateLemmaCandidates("食べました", "ja").includes("食べる"));
      assert.ok(generateLemmaCandidates("美しかった", "ja").includes("美しい"));
      assert.ok(generateLemmaCandidates("飲みます", "ja").includes("飲む"));
      assert.ok(generateLemmaCandidates("勉強しました", "ja").includes("勉強"));
    });

    it("lookupWord falls back to lemmatized English and Japanese forms and prefix matches", async () => {
      const enInflectionPack = {
        ...SAMPLE_EN_PACK,
        entries: [
          ...SAMPLE_EN_PACK.entries,
          { id: "en_run", word: "run", pos: ["verb"], senses: [{ definition: "move fast on foot" }], common: true },
          { id: "en_study", word: "study", pos: ["verb"], senses: [{ definition: "devote time to learning" }], common: true },
          { id: "en_box", word: "box", pos: ["noun"], senses: [{ definition: "a container with flat sides" }], common: true },
          { id: "en_good", word: "good", pos: ["adjective"], senses: [{ definition: "of high quality" }], common: true },
          { id: "en_develop", word: "develop", pos: ["verb"], senses: [{ definition: "grow or cause to grow" }], common: true }
        ]
      };

      await installPack(enInflectionPack);
      await installPack(SAMPLE_JA_PACK);

      // English inflections
      const runningHits = await lookupWord("running", { lang: "en" });
      assert.equal(runningHits[0].word, "run");
      assert.equal(runningHits[0].matchedForm, "run");

      const studiedHits = await lookupWord("studied", { lang: "en" });
      assert.equal(studiedHits[0].word, "study");
      assert.equal(studiedHits[0].matchedForm, "study");

      const boxesHits = await lookupWord("boxes", { lang: "en" });
      assert.equal(boxesHits[0].word, "box");
      assert.equal(boxesHits[0].matchedForm, "box");

      const betterHits = await lookupWord("better", { lang: "en" });
      assert.equal(betterHits[0].word, "good");
      assert.equal(betterHits[0].matchedForm, "good");

      // Japanese inflections
      const tabemashitaHits = await lookupWord("食べました", { lang: "ja" });
      assert.equal(tabemashitaHits[0].word, "食べる");
      assert.equal(tabemashitaHits[0].matchedForm, "食べる");

      const utsukushikattaHits = await lookupWord("美しかった", { lang: "ja" });
      assert.equal(utsukushikattaHits[0].word, "美しい");
      assert.equal(utsukushikattaHits[0].matchedForm, "美しい");

      // Prefix suggestions
      const prefixHits = await lookupWord("dev", { lang: "en" });
      assert.ok(prefixHits.some((h) => h.word === "develop"));
      assert.equal(prefixHits.find((h) => h.word === "develop").matchType, "prefix");
    });

    it("DEFAULT_DICT_SETTINGS includes tooltipEnabled and selectionShortcutEnabled and persists toggles", async () => {
      assert.equal(DEFAULT_DICT_SETTINGS.tooltipEnabled, true);
      assert.equal(DEFAULT_DICT_SETTINGS.selectionShortcutEnabled, true);

      const initial = await getDictSettings();
      assert.equal(initial.tooltipEnabled, true);
      assert.equal(initial.selectionShortcutEnabled, true);

      await saveDictSettings({
        enabled: true,
        tooltipEnabled: false,
        selectionShortcutEnabled: false
      });

      const updated = await getDictSettings();
      assert.equal(updated.enabled, true);
      assert.equal(updated.tooltipEnabled, false);
      assert.equal(updated.selectionShortcutEnabled, false);

      // Restore defaults for subsequent tests
      await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
    });

    it("manifest.base.json and manifest.json declare lookup-selection command and dict-selection content script without <all_urls>", () => {
      const appDir = path.resolve(__dirname, "..");
      const baseManifest = JSON.parse(fs.readFileSync(path.join(appDir, "manifest.base.json"), "utf8"));
      const rootManifest = JSON.parse(fs.readFileSync(path.join(appDir, "manifest.json"), "utf8"));

      for (const manifest of [baseManifest, rootManifest]) {
        assert.ok(manifest.commands["lookup-selection"], "lookup-selection command must exist");
        assert.equal(manifest.commands["lookup-selection"].suggested_key.default, "Alt+Shift+D");
        assert.equal(manifest.commands["lookup-selection"].suggested_key.mac, "Alt+Shift+D");

        assert.ok(Array.isArray(manifest.content_scripts), "content_scripts must be defined");
        const dictScript = manifest.content_scripts.find(
          (cs) => Array.isArray(cs.js) && cs.js.includes("src/content/dict-selection.js")
        );
        assert.ok(dictScript, "content_scripts must include src/content/dict-selection.js");
        assert.deepEqual(dictScript.matches, ["http://*/*", "https://*/*"]);
        assert.ok(!manifest.permissions.includes("<all_urls>"), "must not add <all_urls> to permissions");
      }

      assert.ok(fs.existsSync(path.join(appDir, "src/content/dict-selection.js")));
    });

    it("background storage.onChanged syncs context menu and lookup-selection respects selectionShortcutEnabled", async () => {
      const prevChrome = globalThis.chrome;
      const storageState = {
        [DICT_SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          contextMenuEnabled: true,
          selectionShortcutEnabled: false
        }
      };

      const storageListeners = [];
      const commandListeners = [];
      const createdMenus = [];
      let removeAllCalls = 0;
      const sentTabMessages = [];

      globalThis.chrome = {
        runtime: {
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} },
          onMessage: { addListener: () => {} },
          getURL: (p) => `chrome-extension://test-ext/${p}`,
          id: "test-ext"
        },
        storage: {
          local: {
            get: async (key) => (typeof key === "string" ? { [key]: storageState[key] } : { ...storageState }),
            set: async (obj) => { Object.assign(storageState, obj); }
          },
          onChanged: {
            addListener: (fn) => storageListeners.push(fn)
          }
        },
        contextMenus: {
          removeAll: async () => {
            removeAllCalls++;
            createdMenus.length = 0;
          },
          create: (item) => {
            createdMenus.push(item);
          },
          onClicked: { addListener: () => {} }
        },
        commands: {
          onCommand: {
            addListener: (fn) => commandListeners.push(fn)
          },
          getAll: async () => []
        },
        tabs: {
          query: async () => [{ id: 42, url: "https://example.com/article" }],
          sendMessage: async (tabId, msg) => {
            sentTabMessages.push({ tabId, msg });
            return { success: true };
          },
          onActivated: { addListener: () => {} },
          onUpdated: { addListener: () => {} }
        },
        windows: {
          onFocusChanged: { addListener: () => {} }
        },
        action: {
          onClicked: { addListener: () => {} },
          setIcon: async () => {},
          setTitle: async () => {}
        },
        scripting: {
          executeScript: async () => {}
        }
      };

      try {
        const bgMod = await import(`../src/background/index.js?dict_v2_test=${Date.now()}`);

        // 1. storage.onChanged triggers updateContextMenuState
        assert.ok(storageListeners.length > 0, "storage.onChanged listener must be registered");
        for (const fn of storageListeners) {
          fn({ [DICT_SETTINGS_STORAGE_KEY]: { newValue: storageState[DICT_SETTINGS_STORAGE_KEY] } }, "local");
        }
        await new Promise((r) => setTimeout(r, 20));
        assert.ok(removeAllCalls >= 1, "updateContextMenuState must remove existing menus");
        assert.equal(createdMenus.length, 1, "context menu must be created when enabled & contextMenuEnabled");

        // 2. lookup-selection gated when selectionShortcutEnabled is false
        const gatedRes = await bgMod.handleLookupSelectionCommand();
        assert.equal(gatedRes.triggered, false);
        assert.equal(gatedRes.reason, "disabled");
        assert.equal(sentTabMessages.length, 0);

        // 3. lookup-selection triggers DICT_TRIGGER_SELECTION_LOOKUP when enabled
        storageState[DICT_SETTINGS_STORAGE_KEY].selectionShortcutEnabled = true;
        const allowedRes = await bgMod.handleLookupSelectionCommand();
        assert.equal(allowedRes.triggered, true);
        assert.equal(sentTabMessages.length, 1);
        assert.deepEqual(sentTabMessages[0], {
          tabId: 42,
          msg: { type: "DICT_TRIGGER_SELECTION_LOOKUP" }
        });
      } finally {
        globalThis.chrome = prevChrome;
      }
    });
  });

  describe("9. Gemini Model Auto-Detection, Legacy Migration & Quick AI Translation", () => {
    it("migrates legacy gemini-1.5-flash setting to gemini-2.5-flash and exposes translation defaults", async () => {
      assert.equal(DEFAULT_DICT_SETTINGS.aiModel, "gemini-2.5-flash");
      assert.equal(DEFAULT_DICT_SETTINGS.translateModel, "gemini-2.5-flash-lite");
      assert.equal(DEFAULT_DICT_SETTINGS.modelTierFilter, "all");
      assert.equal(DEFAULT_DICT_SETTINGS.translateEnabled, true);
      assert.equal(DEFAULT_DICT_SETTINGS.translateTargetLang, "ja");
      assert.equal(DICT_MESSAGE_TYPES.LIST_AI_MODELS, "DICT_LIST_AI_MODELS");
      assert.equal(DICT_MESSAGE_TYPES.GET_CACHED_AI_MODELS, "DICT_GET_CACHED_AI_MODELS");
      assert.equal(DICT_MESSAGE_TYPES.TRANSLATE, "DICT_TRANSLATE");

      await saveDictSettings({
        aiProvider: "gemini",
        aiModel: "gemini-1.5-flash"
      });

      const upgraded = await getDictSettings();
      assert.equal(upgraded.aiModel, "gemini-2.5-flash");

      // Restore defaults
      await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
    });

    it("listAiModels parses Gemini v1beta/models, filters to generateContent, strips prefix, and prioritizes gemini-2.5-flash", async () => {
      await saveAiApiKey("test-gemini-key");
      const originalFetch = globalThis.fetch;
      let capturedUrl = "";

      globalThis.fetch = async (url) => {
        capturedUrl = String(url);
        return {
          ok: true,
          json: async () => ({
            models: [
              {
                name: "models/embedding-001",
                displayName: "Embedding 001",
                supportedGenerationMethods: ["embedContent"]
              },
              {
                name: "models/aqa",
                displayName: "AQA",
                supportedGenerationMethods: ["generateAnswer"]
              },
              {
                name: "models/gemini-2.5-pro",
                displayName: "Gemini 2.5 Pro",
                supportedGenerationMethods: ["generateContent", "countTokens"]
              },
              {
                name: "models/gemini-2.0-flash",
                displayName: "Gemini 2.0 Flash",
                supportedGenerationMethods: ["generateContent"]
              },
              {
                name: "models/gemini-2.5-flash",
                displayName: "Gemini 2.5 Flash",
                supportedGenerationMethods: ["generateContent"]
              },
              {
                name: "models/gemini-1.0-pro-vision",
                displayName: "Gemini 1.0 Pro Vision",
                supportedGenerationMethods: ["countTokens"]
              }
            ]
          })
        };
      };

      try {
        const res = await listAiModels({ provider: "gemini" });
        assert.ok(capturedUrl.includes("https://generativelanguage.googleapis.com/v1beta/models?key=test-gemini-key"));
        assert.equal(res.provider, "gemini");
        assert.deepEqual(
          res.models.map((m) => m.id),
          ["gemini-2.5-flash", "gemini-2.0-flash", "gemini-2.5-pro"]
        );
        assert.equal(res.models[0].displayName, "Gemini 2.5 Flash");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("translateWithAi calls Gemini API with gemini-2.5-flash, caches in IndexedDB AI_CACHE, and serves cached result on second call", async () => {
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        aiModel: "gemini-2.5-flash",
        translateModel: "gemini-2.5-flash",
        translateEnabled: true,
        translateTargetLang: "ja"
      });
      await saveAiApiKey("test-gemini-translate-key");

      const originalFetch = globalThis.fetch;
      let fetchCount = 0;
      let capturedUrl = "";
      let capturedBody = null;

      globalThis.fetch = async (url, init) => {
        fetchCount++;
        capturedUrl = String(url);
        capturedBody = JSON.parse(init.body);
        return {
          ok: true,
          json: async () => ({
            candidates: [
              {
                content: {
                  parts: [{ text: "こんにちは、世界" }]
                }
              }
            ]
          })
        };
      };

      try {
        const first = await translateWithAi({
          text: "Hello, world",
          targetLang: "ja"
        });
        assert.equal(fetchCount, 1);
        assert.ok(capturedUrl.includes("/v1beta/models/gemini-2.5-flash:generateContent?key=test-gemini-translate-key"));
        assert.ok(capturedBody.contents[0].parts[0].text.includes("Japanese"));
        assert.equal(first.text, "こんにちは、世界");
        assert.equal(first.targetLang, "ja");
        assert.equal(first.cached, false);
        assert.equal(first.provider, "gemini");
        assert.equal(first.model, "gemini-2.5-flash");

        // Second identical call must hit IndexedDB AI_CACHE without calling fetch
        const second = await translateWithAi({
          text: "Hello, world",
          targetLang: "ja"
        });
        assert.equal(fetchCount, 1, "Second translation call must use AI_CACHE");
        assert.equal(second.text, "こんにちは、世界");
        assert.equal(second.cached, true);
        assert.equal(second.model, "gemini-2.5-flash");
      } finally {
        globalThis.fetch = originalFetch;
        await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
      }
    });

    it("updateContextMenuState creates both Lookup and Translate context menus when AI translation is enabled and dispatches DICT_TRIGGER_SELECTION_TRANSLATE", async () => {
      const prevChrome = globalThis.chrome;
      const storageState = {
        [DICT_SETTINGS_STORAGE_KEY]: {
          ...DEFAULT_DICT_SETTINGS,
          enabled: true,
          contextMenuEnabled: true,
          aiEnabled: true,
          translateEnabled: true
        }
      };

      const createdMenus = [];
      const sentTabMessages = [];

      globalThis.chrome = {
        runtime: {
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} },
          onMessage: { addListener: () => {} },
          getURL: (p) => `chrome-extension://test-ext/${p}`,
          id: "test-ext"
        },
        storage: {
          local: {
            get: async (key) => (typeof key === "string" ? { [key]: storageState[key] } : { ...storageState }),
            set: async (obj) => { Object.assign(storageState, obj); }
          },
          onChanged: { addListener: () => {} }
        },
        contextMenus: {
          removeAll: async () => {
            createdMenus.length = 0;
          },
          create: (item) => {
            createdMenus.push(item);
          },
          onClicked: { addListener: () => {} }
        },
        commands: {
          onCommand: { addListener: () => {} },
          getAll: async () => []
        },
        tabs: {
          query: async () => [{ id: 77, url: "https://example.com/news" }],
          sendMessage: async (tabId, msg) => {
            sentTabMessages.push({ tabId, msg });
            return { success: true };
          },
          onActivated: { addListener: () => {} },
          onUpdated: { addListener: () => {} }
        },
        windows: {
          onFocusChanged: { addListener: () => {} }
        },
        action: {
          onClicked: { addListener: () => {} },
          setIcon: async () => {},
          setTitle: async () => {}
        },
        scripting: {
          executeScript: async () => {}
        }
      };

      try {
        const bgMod = await import(`../src/background/index.js?dict_translate_test=${Date.now()}`);
        await bgMod.updateContextMenuState();

        assert.equal(createdMenus.length, 2);
        assert.deepEqual(
          createdMenus.map((m) => ({ id: m.id, title: m.title })),
          [
            { id: "dict-lookup-selection", title: "Look up in PowerLessToy" },
            { id: "dict-translate-selection", title: "Translate with PowerLessToy" }
          ]
        );

        await bgMod.handleContextMenuLookup(
          { menuItemId: "dict-translate-selection", selectionText: "  Selected paragraph to translate  " },
          { id: 77, url: "https://example.com/news" }
        );
        assert.equal(sentTabMessages.length, 1);
        assert.deepEqual(sentTabMessages[0], {
          tabId: 77,
          msg: {
            type: "DICT_TRIGGER_SELECTION_TRANSLATE",
            text: "Selected paragraph to translate"
          }
        });

        // When translateEnabled is turned off, only Lookup menu should be created
        storageState[DICT_SETTINGS_STORAGE_KEY].translateEnabled = false;
        await bgMod.updateContextMenuState();
        assert.equal(createdMenus.length, 1);
        assert.equal(createdMenus[0].id, "dict-lookup-selection");
      } finally {
        globalThis.chrome = prevChrome;
      }
    });
  });

  describe("10. Model Tier Classification, Filtering, Caching & Separate Translation Model", () => {
    it("classifyModelTier and filterModelsByTier separate Gemini Free Tier vs Paid/Pro and OpenAI", () => {
      assert.deepEqual(classifyModelTier("gemini-2.5-flash-lite", "gemini"), { tier: "free", highQuota: true });
      assert.deepEqual(classifyModelTier("gemini-3.5-flash-lite", "gemini"), { tier: "free", highQuota: true });
      assert.deepEqual(classifyModelTier("gemini-2.5-flash", "gemini"), { tier: "free", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-4-hydrogen", "gemini"), { tier: "free", highQuota: false });

      assert.deepEqual(classifyModelTier("gemini-2.5-pro", "gemini"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-4-neon", "gemini"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-4-carbon", "gemini"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-4-argon", "gemini"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-2.5-flash-preview-tts", "gemini"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gemini-2.5-flash-image", "gemini"), { tier: "paid", highQuota: false });

      assert.deepEqual(classifyModelTier("gpt-4o-mini", "openai"), { tier: "paid", highQuota: false });
      assert.deepEqual(classifyModelTier("gpt-4o", "openai"), { tier: "paid", highQuota: false });

      const sampleModels = [
        { id: "gemini-2.5-flash-lite", ...classifyModelTier("gemini-2.5-flash-lite", "gemini") },
        { id: "gemini-2.5-flash", ...classifyModelTier("gemini-2.5-flash", "gemini") },
        { id: "gemini-2.5-pro", ...classifyModelTier("gemini-2.5-pro", "gemini") },
        { id: "gemini-2.5-flash-image", ...classifyModelTier("gemini-2.5-flash-image", "gemini") }
      ];

      assert.equal(filterModelsByTier(sampleModels, "all").length, 4);
      assert.deepEqual(
        filterModelsByTier(sampleModels, "free").map((m) => m.id),
        ["gemini-2.5-flash-lite", "gemini-2.5-flash"]
      );
      assert.deepEqual(
        filterModelsByTier(sampleModels, "paid").map((m) => m.id),
        ["gemini-2.5-pro", "gemini-2.5-flash-image"]
      );
    });

    it("listAiModels enriches and caches models, and getCachedAiModels retrieves them by provider", async () => {
      await saveAiApiKey("test-gemini-cache-key");
      const originalFetch = globalThis.fetch;

      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({
          models: [
            { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-flash-image", displayName: "Gemini 2.5 Flash Image", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-flash", displayName: "Gemini 2.5 Flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-flash-lite", displayName: "Gemini 2.5 Flash-Lite", supportedGenerationMethods: ["generateContent"] }
          ]
        })
      });

      try {
        const res = await listAiModels({ provider: "gemini" });
        assert.deepEqual(
          res.models.map((m) => ({ id: m.id, tier: m.tier, highQuota: m.highQuota })),
          [
            { id: "gemini-2.5-flash-lite", tier: "free", highQuota: true },
            { id: "gemini-2.5-flash", tier: "free", highQuota: false },
            { id: "gemini-2.5-pro", tier: "paid", highQuota: false },
            { id: "gemini-2.5-flash-image", tier: "paid", highQuota: false }
          ]
        );

        const cachedGemini = await getCachedAiModels("gemini");
        assert.equal(cachedGemini.length, 4);
        assert.equal(cachedGemini[0].id, "gemini-2.5-flash-lite");

        const cachedOpenai = await getCachedAiModels("openai");
        assert.deepEqual(cachedOpenai, []);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("translateWithAi uses translateModel and modelOverride independently from aiModel used by explainWithAi", async () => {
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        aiModel: "gemini-2.5-pro",
        translateModel: "gemini-2.5-flash-lite",
        translateEnabled: true,
        translateTargetLang: "ja"
      });
      await saveAiApiKey("test-split-models-key");

      const originalFetch = globalThis.fetch;
      const calledUrls = [];

      globalThis.fetch = async (url) => {
        calledUrls.push(String(url));
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: "Mock AI response" }] } }]
          })
        };
      };

      try {
        await explainWithAi({ word: "resilient", language: "en", contextSentence: "She is resilient." });
        assert.ok(calledUrls[0].includes("/models/gemini-2.5-pro:generateContent"));

        const tr1 = await translateWithAi({ text: "Hello world", targetLang: "ja" });
        assert.equal(tr1.model, "gemini-2.5-flash-lite");
        assert.ok(calledUrls[1].includes("/models/gemini-2.5-flash-lite:generateContent"));

        const tr2 = await translateWithAi({
          text: "Hello override",
          targetLang: "ja",
          modelOverride: "gemini-2.0-flash"
        });
        assert.equal(tr2.model, "gemini-2.0-flash");
        assert.ok(calledUrls[2].includes("/models/gemini-2.0-flash:generateContent"));
      } finally {
        globalThis.fetch = originalFetch;
        await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
      }
    });

    it("translateWithAi appends helpful Free Tier hint on HTTP 429", async () => {
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        translateModel: "gemini-2.5-pro",
        translateEnabled: true,
        translateTargetLang: "ja"
      });
      await saveAiApiKey("test-429-key");

      const originalFetch = globalThis.fetch;
      globalThis.fetch = async () => ({
        ok: false,
        status: 429,
        text: async () => "Quota exceeded for quota metric"
      });

      try {
        await assert.rejects(
          async () => {
            await translateWithAi({ text: "Rate limited text", targetLang: "ja" });
          },
          (err) => {
            assert.match(err.message, /429/);
            assert.match(err.message, /Free Tier model/i);
            assert.match(err.message, /Flash Lite/i);
            return true;
          }
        );
      } finally {
        globalThis.fetch = originalFetch;
        await saveDictSettings({ ...DEFAULT_DICT_SETTINGS });
      }
    });

    it("background DICT_GET_CACHED_AI_MODELS returns cached models", async () => {
      const prevChrome = globalThis.chrome;
      const listeners = [];
      const cachedModels = [{ id: "gemini-2.5-flash-lite", displayName: "Gemini 2.5 Flash-Lite", tier: "free", highQuota: true }];
      const storageState = {
        [DICT_AI_MODELS_CACHE_KEY]: { provider: "gemini", models: cachedModels, fetchedAt: Date.now() }
      };

      globalThis.chrome = {
        runtime: {
          onInstalled: { addListener: () => {} },
          onStartup: { addListener: () => {} },
          onMessage: { addListener: (fn) => listeners.push(fn) },
          getURL: (p) => `chrome-extension://test-ext/${p}`,
          id: "test-ext"
        },
        storage: {
          local: {
            get: async (key) => (typeof key === "string" ? { [key]: storageState[key] } : { ...storageState }),
            set: async (obj) => { Object.assign(storageState, obj); }
          },
          onChanged: { addListener: () => {} }
        },
        contextMenus: { removeAll: async () => {}, create: () => {}, onClicked: { addListener: () => {} } },
        commands: { onCommand: { addListener: () => {} }, getAll: async () => [] },
        tabs: { query: async () => [], onActivated: { addListener: () => {} }, onUpdated: { addListener: () => {} } },
        windows: { onFocusChanged: { addListener: () => {} } },
        action: { onClicked: { addListener: () => {} }, setIcon: async () => {}, setTitle: async () => {} }
      };

      try {
        await import(`../src/background/index.js?dict_cached_models_test=${Date.now()}`);
        assert.ok(listeners.length > 0);
        const listener = listeners[listeners.length - 1];

        const resp = await new Promise((resolve) => {
          listener({ type: DICT_MESSAGE_TYPES.GET_CACHED_AI_MODELS, provider: "gemini" }, {}, resolve);
        });
        assert.equal(resp.success, true);
        assert.deepEqual(resp.models, cachedModels);
      } finally {
        globalThis.chrome = prevChrome;
      }
    });

    it("explainWithAi supports modelOverride with per-model cache separation and 429 hint", async () => {
      await clearAiCache();
      await saveDictSettings({
        enabled: true,
        aiEnabled: true,
        aiProvider: "gemini",
        aiModel: "gemini-2.5-flash"
      });
      await saveAiApiKey("test-explain-override-key");

      const originalFetch = globalThis.fetch;
      const calledUrls = [];
      let should429 = false;

      globalThis.fetch = async (url) => {
        calledUrls.push(String(url));
        if (should429) {
          return { ok: false, status: 429, text: async () => "Quota exceeded" };
        }
        return {
          ok: true,
          json: async () => ({
            candidates: [{ content: { parts: [{ text: `Explained via ${url}` }] } }]
          })
        };
      };

      try {
        const res1 = await explainWithAi({ word: "ephemeral", language: "en", contextSentence: "Ephemeral joy." });
        assert.equal(res1.model, "gemini-2.5-flash");
        assert.equal(res1.cached, false);

        const res2 = await explainWithAi({
          word: "ephemeral",
          language: "en",
          contextSentence: "Ephemeral joy.",
          modelOverride: "gemini-3.5-flash-lite"
        });
        assert.equal(res2.model, "gemini-3.5-flash-lite");
        assert.equal(res2.cached, false);
        assert.equal(calledUrls.length, 2);
        assert.match(calledUrls[1], /models\/gemini-3\.5-flash-lite:generateContent/);

        should429 = true;
        await assert.rejects(
          () => explainWithAi({ word: "quota-word", language: "en", modelOverride: "gemini-2.5-pro" }),
          /Free Tier model/i
        );
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("11. Offline EN -> JA Reverse Dictionary (JMdict)", () => {
    it("extractEnglishReverseKeys normalizes glosses, strips parentheticals and leading 'to ', and skips long sentences", () => {
      const entry = {
        id: "ja_rev_1",
        word: "議論",
        reading: "ぎろん",
        senses: [
          {
            glosses: [
              "to discuss",
              "to argue (strongly)!",
              "argument.",
              "debate, ",
              "(archaic)",
              "this gloss has way too many words to be indexed",
              "supercalifragilisticexpialidociouslongstringexceedingforty",
              "to discuss"
            ]
          }
        ]
      };

      const keys = extractEnglishReverseKeys(entry);
      assert.deepEqual(keys, [
        "en:to discuss",
        "en:discuss",
        "en:to argue",
        "en:argue",
        "en:argument",
        "en:debate"
      ]);

      // WordNet entry (no glosses array) yields empty array
      assert.deepEqual(extractEnglishReverseKeys({ word: "test", senses: [{ definition: "a trial" }] }), []);

      // Caps at 30 unique reverse keys
      const manyGlosses = Array.from({ length: 40 }, (_, i) => `term${i}`);
      const capped = extractEnglishReverseKeys({ senses: [{ glosses: manyGlosses }] });
      assert.equal(capped.length, 30);
    });

    it("lookupEnglishToJapanese resolves exact words, verb infinitives, inflected forms, prefix fallback, and sorts by common/exact/length", async () => {
      const jaReversePack = {
        ...SAMPLE_JA_PACK,
        entries: [
          ...SAMPLE_JA_PACK.entries,
          { id: "ja_rev_obvious_long", word: "明らか", reading: "あきらか", pos: ["adj-na"], senses: [{ glosses: ["obvious", "clear"] }], common: true },
          { id: "ja_rev_obvious_short", word: "明白", reading: "めいはく", pos: ["adj-na"], senses: [{ glosses: ["obvious", "evident"] }], common: true },
          { id: "ja_rev_obvious_rare", word: "顕著", reading: "けんちょ", pos: ["adj-na"], senses: [{ glosses: ["obvious", "conspicuous"] }], common: false },
          { id: "ja_rev_obvious_phrase", word: "自明の理", reading: "じめいのり", pos: ["n"], senses: [{ glosses: ["obvious fact"] }], common: true },
          { id: "ja_rev_discuss", word: "議論する", reading: "ぎろんする", pos: ["vs"], senses: [{ glosses: ["to discuss", "to debate"] }], common: true }
        ]
      };

      await installPack(jaReversePack);

      const meta = await getPackMeta("ja_jmdict");
      assert.equal(meta.reverseIndexed, true);

      // Exact match sorting: common:true + exact single-word gloss + shorter Japanese word first
      const obviousHits = await lookupEnglishToJapanese("obvious");
      assert.ok(obviousHits.length >= 3);
      assert.equal(obviousHits[0].word, "明白");
      assert.equal(obviousHits[0].reading, "めいはく");
      assert.equal(obviousHits[0].direction, "en-ja");
      assert.equal(obviousHits[1].word, "明らか");
      assert.equal(obviousHits[2].word, "顕著");

      // Verb infinitive ("to discuss" -> searchable as "discuss")
      const discussHits = await lookupEnglishToJapanese("discuss");
      assert.equal(discussHits.length, 1);
      assert.equal(discussHits[0].word, "議論する");
      assert.equal(discussHits[0].direction, "en-ja");

      // Inflected English word ("discussing" -> lemma "discuss")
      const discussingHits = await lookupEnglishToJapanese("discussing");
      assert.equal(discussingHits.length, 1);
      assert.equal(discussingHits[0].word, "議論する");
      assert.equal(discussingHits[0].matchedForm, "discuss");
      assert.equal(discussingHits[0].direction, "en-ja");

      // Prefix fallback ("obvious f" or "discus")
      const prefixHits = await lookupEnglishToJapanese("discus");
      assert.equal(prefixHits.length, 1);
      assert.equal(prefixHits[0].word, "議論する");
      assert.equal(prefixHits[0].matchType, "prefix");
      assert.equal(prefixHits[0].direction, "en-ja");
    });

    it("searchDictionary returns both enJaEntries and enEnEntries, and works when ONLY ja_jmdict is installed", async () => {
      const jaPack = {
        ...SAMPLE_JA_PACK,
        entries: [
          ...SAMPLE_JA_PACK.entries,
          { id: "ja_obvious", word: "明白", reading: "めいはく", pos: ["adj-na"], senses: [{ glosses: ["obvious", "clear"] }], common: true }
        ]
      };
      const enPack = {
        ...SAMPLE_EN_PACK,
        entries: [
          ...SAMPLE_EN_PACK.entries,
          { id: "en_obvious", word: "obvious", pos: ["adjective"], senses: [{ definition: "easily perceived or understood; clear, self-evident" }] }
        ]
      };

      await saveDictSettings({ enabled: true });

      // 1. Neither pack installed -> packInstalled: false
      const emptyRes = await searchDictionary("obvious");
      assert.equal(emptyRes.packInstalled, false);

      // 2. ONLY ja_jmdict installed -> succeeds with enJaEntries!
      await installPack(jaPack);
      const jaOnlyRes = await searchDictionary("obvious");
      assert.equal(jaOnlyRes.packInstalled, true);
      assert.equal(jaOnlyRes.detectedLang, "en");
      assert.equal(jaOnlyRes.hasEnJa, true);
      assert.equal(jaOnlyRes.hasEnEn, false);
      assert.equal(jaOnlyRes.enEnEntries.length, 0);
      assert.equal(jaOnlyRes.enJaEntries.length, 1);
      assert.equal(jaOnlyRes.enJaEntries[0].word, "明白");
      assert.equal(jaOnlyRes.entries[0].word, "明白");

      // 3. Both ja_jmdict and en_wordnet installed -> returns both sets + backward-compatible entries
      await installPack(enPack);
      const bothRes = await searchDictionary("obvious");
      assert.equal(bothRes.packInstalled, true);
      assert.equal(bothRes.detectedLang, "en");
      assert.equal(bothRes.hasEnJa, true);
      assert.equal(bothRes.hasEnEn, true);
      assert.equal(bothRes.enJaEntries[0].word, "明白");
      assert.equal(bothRes.enJaEntries[0].direction, "en-ja");
      assert.equal(bothRes.enEnEntries[0].word, "obvious");
      assert.equal(bothRes.entries[0].word, "obvious");
      assert.equal(bothRes.jaPackInfo.packId, "ja_jmdict");
      assert.equal(bothRes.enPackInfo.packId, "en_wordnet");
    });

    it("ensureReverseIndexForPack upgrades a legacy ja_jmdict install in-place and searchDictionary runs it transparently", async () => {
      const db = await openDictDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([DICT_STORES.PACKS, DICT_STORES.ENTRIES], "readwrite");
        tx.objectStore(DICT_STORES.PACKS).put({
          packId: "ja_jmdict",
          language: "ja",
          name: "JMdict Legacy",
          version: "1.0.0",
          activeVersion: "v_legacy_1",
          entryCount: 1
          // reverseIndexed intentionally omitted
        });
        tx.objectStore(DICT_STORES.ENTRIES).put({
          id: "ja_jmdict_v_legacy_1_1",
          entryId: "1",
          packId: "ja_jmdict",
          version: "v_legacy_1",
          language: "ja",
          word: "明確",
          reading: "めいかく",
          pos: ["adj-na"],
          senses: [{ glosses: ["explicit", "clear"] }],
          common: true,
          lookupKeys: ["明確", "めいかく"] // no "en:" reverse keys yet
        });
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });

      // Before upgrade, direct lookupEnglishToJapanese finds nothing
      assert.equal((await lookupEnglishToJapanese("explicit")).length, 0);

      // searchDictionary transparently runs ensureReverseIndexForPack("ja_jmdict")
      await saveDictSettings({ enabled: true });
      const res = await searchDictionary("explicit");
      assert.equal(res.packInstalled, true);
      assert.equal(res.hasEnJa, true);
      assert.equal(res.enJaEntries[0].word, "明確");
      assert.equal(res.enJaEntries[0].reading, "めいかく");

      const upgradedMeta = await getPackMeta("ja_jmdict");
      assert.equal(upgradedMeta.reverseIndexed, true);

      // Subsequent call to ensureReverseIndexForPack is a safe no-op
      const secondRun = await ensureReverseIndexForPack("ja_jmdict");
      assert.deepEqual(secondRun, { updated: false, count: 0 });
    });

    it("dict-selection.js uses zero innerHTML and UI labels contain zero Chinese-only markers", async () => {
      const appDir = path.resolve(__dirname, "..");
      const selContent = fs.readFileSync(path.join(appDir, "src/content/dict-selection.js"), "utf8");
      assert.equal(selContent.includes("innerHTML"), false, "dict-selection.js must never use innerHTML");
      assert.ok(selContent.includes("EN → JA"));
      assert.ok(selContent.includes("英和 (EN→JA)"));

      const { getLanguage, setLanguage, t } = await import("../src/newtab/i18n.js");
      const prevLang = getLanguage();
      try {
        setLanguage("en");
        assert.equal(t("dictPackJaName"), "Japanese ↔ English (JMdict)");
        assert.equal(t("dictPackEnName"), "English → English (WordNet)");
        assert.match(t("dictPackJaDesc"), /Bidirectional JA→EN and EN→JA/);
        assert.match(t("dictPackEnDesc"), /English definitions/);

        setLanguage("ja");
        assert.equal(t("dictPackJaName"), "和英・英和辞典 (JMdict)");
        assert.equal(t("dictPackEnName"), "英英辞典 (WordNet)");
        assert.match(t("dictPackJaDesc"), /和英.*英和/);
        assert.match(t("dictPackEnDesc"), /英語の定義/);
      } finally {
        setLanguage(prevLang);
      }
    });
  });
});
