import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  isNetscapeBookmarkHtml,
  parseNetscapeBookmarkHtml,
  convertBookmarkTreeNodes,
  detectCurrentBrowser,
  stripBrowserRootFolders,
  detectEnvironmentBadge,
  flattenHtmlBookmarks,
  buildImportJsonFromFlattened
} from "../src/newtab/html-import.js";

import {
  validateImportJson,
  generateImportPreview,
  executeImport,
  undoImport
} from "../src/newtab/import-export.js";

import {
  loadWorkbenchData,
  _resetMemoryStore
} from "../src/newtab/storage.js";

import { setLanguage, t } from "../src/newtab/i18n.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

const FIVE_LEVEL_CHROME_HTML = `<!DOCTYPE NETSCAPE-Bookmark-file-1>
<!-- Exported with nested <DL><A HREF="https://comment.example">Comment</A></DL> -->
<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><H3 ADD_DATE="1700000000" PERSONAL_TOOLBAR_FOLDER="true">Bookmarks Bar</H3>
    <DL><p>
        <DT><H3 ADD_DATE="1700000001">Engineering</H3>
        <DL><p>
            <DT><H3 ADD_DATE="1700000002">Backend</H3>
            <DL><p>
                <DT><H3 ADD_DATE="1700000003">Services</H3>
                <DL><p>
                    <DT><H3 ADD_DATE="1700000004">Payments</H3>
                    <DL><p>
                        <DT><A HREF="https://www.github.com/org/pay-api?a=1&amp;b=2" ADD_DATE="1700000010">Pay &amp; Billing &lt;API&gt;</A>
                        <DT><A HREF="https://staging.pay.example.com/health" ADD_DATE="1700000011">Payments Staging &#39;Check&#39;</A>
                        <DT><A HREF="https://staging.pay.example.com/health/" ADD_DATE="1700000012">Payments Staging Duplicate</A>
                        <DT><A HREF="javascript:void(0)">Bookmarklet</A>
                        <DT><A HREF="place:sort=8&amp;maxResults=10">Firefox Smart Folder</A>
                        <DT><A HREF="">Empty Link</A>
                    </DL><p>
                </DL><p>
                <DT><A HREF="http://localhost:8080/docs" ADD_DATE="1700000020">Local API Explorer</A>
            </DL><p>
            <DT><A HREF="https://developer.mozilla.org/en-US/docs/Web" ADD_DATE="1700000030">MDN Web Docs | Reference</A>
        </DL><p>
    </DL><p>
    <DT><H3 ADD_DATE="1700000040">Other Bookmarks</H3>
    <DL><p>
        <DT><H3 ADD_DATE="1700000041">Ops</H3>
        <DD>Operations folder description
        <DL><p>
            <DT><A HREF="https://prod.metrics.example.com/dash" ADD_DATE="1700000042">PROD | Grafana Overview</A>
            <DT><A HREF="https://dev.metrics.example.com/dash" ADD_DATE="1700000043">DOCS | Dev Metrics</A>
        </DL><p>
    </DL><p>
    <DT><A HREF="https://news.ycombinator.com/" ADD_DATE="1700000050">Hacker News</A>
</DL><p>
`;

describe("Local Browser HTML Bookmark Importer (Zero AI, Zero Network)", () => {
  beforeEach(() => {
    _resetMemoryStore();
  });

  describe("isNetscapeBookmarkHtml", () => {
    it("identifies HTML files and Netscape HTML snippets while rejecting JSON", () => {
      assert.equal(isNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML, "bookmarks_2026.html"), true);
      assert.equal(isNetscapeBookmarkHtml("<DL><DT><A HREF='https://a.com'>A</A></DL>", ""), true);
      assert.equal(isNetscapeBookmarkHtml("", "Safari Bookmarks.HTM"), true);
      assert.equal(
        isNetscapeBookmarkHtml("<!DOCTYPE NETSCAPE-Bookmark-file-1><DL></DL>", "unknown.txt"),
        true
      );

      // Valid JSON must return false even if a JSON string field mentions <dl><a href=
      const jsonWithHtmlInTitle = JSON.stringify({
        formatVersion: 1,
        categories: [{ id: "c1", name: "Test" }],
        groups: [{ id: "g1", categoryId: "c1", name: "Grp" }],
        links: [{ id: "l1", groupId: "g1", name: "<dl><a href='https://x.com'>", url: "https://x.com" }]
      });
      assert.equal(isNetscapeBookmarkHtml(jsonWithHtmlInTitle, "backup.json"), false);
      assert.equal(isNetscapeBookmarkHtml(jsonWithHtmlInTitle, ""), false);
      assert.equal(isNetscapeBookmarkHtml("{invalid json", "bad.json"), false);
    });
  });

  describe("parseNetscapeBookmarkHtml", () => {
    it("parses 5-level nested Netscape HTML, decodes entities, extracts TAG | Title, and skips invalid URLs", () => {
      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);

      assert.equal(parsed.maxDepth, 5);
      assert.equal(parsed.totalFolders, 7);
      assert.equal(parsed.skippedInvalidCount, 3); // javascript:, place:, and empty href
      assert.equal(parsed.items.length, 8);

      const first = parsed.items[0];
      assert.equal(first.title, "Pay & Billing <API>");
      assert.equal(first.url, "https://www.github.com/org/pay-api?a=1&b=2");
      assert.deepEqual(first.folderPath, [
        "Bookmarks Bar",
        "Engineering",
        "Backend",
        "Services",
        "Payments"
      ]);
      assert.equal(first.addDate, 1700000010);
      assert.equal(first.badge, "");

      const staging = parsed.items[1];
      assert.equal(staging.title, "Payments Staging 'Check'");

      // Normal webpage title with '|' should NOT be falsely split into a badge
      const mdn = parsed.items[4];
      assert.equal(mdn.title, "MDN Web Docs | Reference");
      assert.equal(mdn.badge, "");

      // Explicit TAG | Title format from export
      const grafana = parsed.items[5];
      assert.equal(grafana.badge, "Prod");
      assert.equal(grafana.title, "Grafana Overview");
      assert.deepEqual(grafana.folderPath, ["Other Bookmarks", "Ops"]);

      const docsTag = parsed.items[6];
      assert.equal(docsTag.badge, "DOCS");
      assert.equal(docsTag.title, "Dev Metrics");

      // Root bookmark directly inside top-level <DL> (after stripping Bookmarks Bar it has 0 folders)
      const hn = parsed.items[7];
      assert.equal(hn.title, "Hacker News");
      assert.deepEqual(hn.folderPath, []);
    });
  });

  describe("stripBrowserRootFolders", () => {
    it("strips leading browser wrapper folders across EN/JA/ZH while keeping nested user folders", () => {
      assert.deepEqual(stripBrowserRootFolders(["Bookmarks Bar", "Work", "Bookmarks"]), [
        "Work",
        "Bookmarks"
      ]);
      assert.deepEqual(stripBrowserRootFolders(["ブックマーク バー", "開発", "API"]), [
        "開発",
        "API"
      ]);
      assert.deepEqual(stripBrowserRootFolders(["Bookmarks", "Bookmarks Toolbar", "Tools"]), [
        "Tools"
      ]);
      assert.deepEqual(stripBrowserRootFolders(["Other Bookmarks"]), []);
      assert.deepEqual(stripBrowserRootFolders(["书签栏", "Frontend"]), ["Frontend"]);
    });
  });

  describe("detectEnvironmentBadge", () => {
    it("detects Local, Dev, Test, and Prod conservatively without false positives", () => {
      assert.equal(detectEnvironmentBadge("App", "http://localhost:3000/login"), "Local");
      assert.equal(detectEnvironmentBadge("API", "http://127.0.0.1:8080"), "Local");
      assert.equal(detectEnvironmentBadge("IPv6", "http://[::1]:5173/"), "Local");
      assert.equal(detectEnvironmentBadge("NAS", "http://nas.local:5000"), "Local");
      assert.equal(detectEnvironmentBadge("Dev Portal", "https://dev.company.com"), "Dev");
      assert.equal(detectEnvironmentBadge("Staging", "https://api-stg.company.com"), "Test");
      assert.equal(detectEnvironmentBadge("QA", "https://qa.internal/app"), "Test");
      assert.equal(detectEnvironmentBadge("Console", "https://prod.company.com"), "Prod");

      // Must NOT guess or false-match substrings
      assert.equal(detectEnvironmentBadge("MDN", "https://developer.mozilla.org/en-US/"), "");
      assert.equal(detectEnvironmentBadge("Catalog", "https://example.com/products"), "");
      assert.equal(detectEnvironmentBadge("Contest", "https://example.com/contest"), "");
      assert.equal(detectEnvironmentBadge("Docs", "https://github.com/org/repo"), "");
    });
  });

  describe("flattenHtmlBookmarks (All 4 Strategies)", () => {
    it("breadcrumb: preserves all nested levels as 'B / C / D / ...' and deduplicates per group", () => {
      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);
      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "breadcrumb",
        stripWrapperFolders: true,
        autoDetectBadge: true
      });

      assert.equal(flat.stats.duplicateCount, 1); // staging/health vs staging/health/
      assert.equal(flat.stats.skippedInvalidCount, 3);
      assert.equal(flat.stats.maxDepth, 5);
      assert.equal(flat.stats.linkCount, 7);

      const eng = flat.categories.find((c) => c.name === "Engineering");
      assert.ok(eng);
      assert.ok(eng.groups.some((g) => g.name === "Backend / Services / Payments"));
      assert.ok(eng.groups.some((g) => g.name === "Backend"));
      assert.ok(eng.groups.some((g) => g.name === "General"));

      const paymentsGrp = eng.groups.find((g) => g.name === "Backend / Services / Payments");
      assert.equal(paymentsGrp.links.length, 2);
      assert.equal(paymentsGrp.links[1].badge, "Test");

      const backendGrp = eng.groups.find((g) => g.name === "Backend");
      assert.equal(backendGrp.links[0].badge, "Local");

      const mdnGrp = eng.groups.find((g) => g.name === "General");
      assert.equal(mdnGrp.links[0].badge, "");

      const importedCat = flat.categories.find((c) => c.name === "Imported");
      assert.ok(importedCat);
      assert.equal(importedCat.groups[0].name, "General");
      assert.equal(importedCat.groups[0].links[0].name, "Hacker News");
    });

    it("flatten2: collapses deep subfolders into 2 levels and optionally uses deepest folder as badge", () => {
      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);
      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "flatten2",
        stripWrapperFolders: true,
        autoDetectBadge: true,
        useLeafAsBadgeInFlatten2: true
      });

      const eng = flat.categories.find((c) => c.name === "Engineering");
      assert.ok(eng);
      // Backend / Services / Payments collapses into Backend
      assert.equal(
        eng.groups.some((g) => g.name === "Backend / Services / Payments"),
        false
      );
      const backend = eng.groups.find((g) => g.name === "Backend");
      assert.ok(backend);
      // Links from Payments (depth >= 3 after stripping Bookmarks Bar) get leaf badge "Payments" when no env/explicit badge
      const payApi = backend.links.find((l) => l.name === "Pay & Billing <API>");
      assert.equal(payApi.badge, "Payments");
      // Explicit/detected env badge still takes precedence
      const staging = backend.links.find((l) => l.name.includes("Staging"));
      assert.equal(staging.badge, "Test");
    });

    it("single-leaf: places all bookmarks in targetCategoryName grouped by innermost folder", () => {
      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);
      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "single-leaf",
        targetCategoryName: "Chrome Dump"
      });

      assert.equal(flat.categories.length, 1);
      assert.equal(flat.categories[0].name, "Chrome Dump");
      const groupNames = flat.categories[0].groups.map((g) => g.name);
      assert.ok(groupNames.includes("Payments"));
      assert.ok(groupNames.includes("Backend"));
      assert.ok(groupNames.includes("Engineering"));
      assert.ok(groupNames.includes("Ops"));
      assert.ok(groupNames.includes("General"));
    });

    it("single-domain: groups bookmarks by clean hostname (stripping www.)", () => {
      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);
      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "single-domain",
        targetCategoryName: "By Domain"
      });

      assert.equal(flat.categories.length, 1);
      assert.equal(flat.categories[0].name, "By Domain");
      const groupNames = flat.categories[0].groups.map((g) => g.name);
      assert.ok(groupNames.includes("github.com")); // www. stripped
      assert.ok(groupNames.includes("staging.pay.example.com"));
      assert.ok(groupNames.includes("localhost"));
      assert.ok(groupNames.includes("developer.mozilla.org"));
      assert.ok(groupNames.includes("news.ycombinator.com"));
    });
  });

  describe("buildImportJsonFromFlattened & End-to-End executeImport + undoImport", () => {
    it("builds valid formatVersion 1 JSON for partial group selection and round-trips through executeImport & undoImport", async () => {
      const baseline = await loadWorkbenchData();
      const baselineCatCount = baseline.categories.length;
      const baselineLinkCount = baseline.links.length;

      const parsed = parseNetscapeBookmarkHtml(FIVE_LEVEL_CHROME_HTML);
      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "breadcrumb",
        stripWrapperFolders: true,
        autoDetectBadge: true
      });

      // Select only Engineering -> "Backend / Services / Payments" and Ops -> "General"
      const selectedKeys = new Set([
        "engineering::backend / services / payments",
        "ops::general"
      ]);

      const importJson = buildImportJsonFromFlattened(flat, selectedKeys);
      const validation = validateImportJson(importJson);
      assert.equal(validation.valid, true, `Validation failed: ${validation.errors.join("; ")}`);
      assert.equal(importJson.categories.length, 2);
      assert.equal(importJson.groups.length, 2);
      assert.equal(importJson.links.length, 4);

      const jsonStr = JSON.stringify(importJson);
      const preview = await generateImportPreview({
        fileContent: jsonStr,
        fileName: "chrome_bookmarks.html"
      });
      assert.equal(preview.valid, true);
      assert.equal(preview.willAdd.categories, 2);
      assert.equal(preview.willAdd.groups, 2);
      assert.equal(preview.willAdd.links, 4);

      const result = await executeImport({
        importData: jsonStr,
        fileName: "chrome_bookmarks.html",
        expectedPlanSignature: preview.planSignature
      });
      assert.equal(result.success, true);
      assert.equal(result.importJob.addedLinkIds.length, 4);

      const afterImport = await loadWorkbenchData();
      assert.equal(afterImport.categories.length, baselineCatCount + 2);
      assert.equal(afterImport.links.length, baselineLinkCount + 4);
      assert.ok(afterImport.categories.some((c) => c.name === "Engineering"));
      assert.ok(afterImport.categories.some((c) => c.name === "Ops"));
      assert.ok(!afterImport.categories.some((c) => c.name === "Imported"));

      // Undo the HTML import completely
      const undoRes = await undoImport(result.importJob.id);
      assert.equal(undoRes.success, true);

      const afterUndo = await loadWorkbenchData();
      assert.equal(afterUndo.categories.length, baselineCatCount);
      assert.equal(afterUndo.links.length, baselineLinkCount);
    });
  });

  describe("Direct Browser Bookmark Tree Import (convertBookmarkTreeNodes & detectCurrentBrowser)", () => {
    it("converts a 5-level nested Chrome bookmark tree and round-trips through flatten, executeImport, and undoImport", async () => {
      const fiveLevelChromeTree = [
        {
          id: "0",
          title: "",
          children: [
            {
              id: "1",
              title: "Bookmarks Bar",
              children: [
                {
                  id: "10",
                  title: "Engineering",
                  children: [
                    {
                      id: "11",
                      title: "Backend",
                      children: [
                        {
                          id: "12",
                          title: "Services",
                          children: [
                            {
                              id: "13",
                              title: "Payments",
                              children: [
                                {
                                  id: "101",
                                  title: "Pay & Billing API",
                                  url: "https://www.github.com/org/pay-api?a=1&b=2",
                                  dateAdded: 1700000010000
                                },
                                {
                                  id: "102",
                                  title: "Payments Staging Check",
                                  url: "https://staging.pay.example.com/health",
                                  dateAdded: 1700000011000
                                },
                                {
                                  id: "103",
                                  title: "Bookmarklet",
                                  url: "javascript:void(0)"
                                }
                              ]
                            }
                          ]
                        }
                      ]
                    }
                  ]
                }
              ]
            },
            {
              id: "2",
              title: "Other Bookmarks",
              children: [
                {
                  id: "20",
                  title: "Ops",
                  children: [
                    {
                      id: "201",
                      title: "PROD | Grafana Overview",
                      url: "https://prod.metrics.example.com/dash",
                      dateAdded: 1700000042000
                    },
                    {
                      id: "202",
                      title: "DOCS | Dev Metrics",
                      url: "https://dev.metrics.example.com/dash",
                      dateAdded: 1700000043000
                    }
                  ]
                }
              ]
            }
          ]
        }
      ];

      const baseline = await loadWorkbenchData();
      const baselineCatCount = baseline.categories.length;
      const baselineLinkCount = baseline.links.length;

      const parsed = convertBookmarkTreeNodes(fiveLevelChromeTree);
      assert.equal(parsed.maxDepth, 5);
      assert.equal(parsed.totalFolders, 7);
      assert.equal(parsed.skippedInvalidCount, 1);
      assert.equal(parsed.items.length, 4);

      assert.deepEqual(parsed.items[0].folderPath, [
        "Bookmarks Bar",
        "Engineering",
        "Backend",
        "Services",
        "Payments"
      ]);
      assert.equal(parsed.items[0].addDate, 1700000010);
      assert.equal(parsed.items[2].badge, "Prod");
      assert.equal(parsed.items[2].title, "Grafana Overview");
      assert.equal(parsed.items[3].badge, "DOCS");
      assert.equal(parsed.items[3].title, "Dev Metrics");

      const flat = flattenHtmlBookmarks(parsed, {
        strategy: "breadcrumb",
        stripWrapperFolders: true,
        autoDetectBadge: true
      });
      assert.equal(flat.stats.categoryCount, 2);
      assert.equal(flat.stats.groupCount, 2);
      assert.equal(flat.stats.linkCount, 4);

      const importJson = buildImportJsonFromFlattened(flat);
      const validation = validateImportJson(importJson);
      assert.equal(validation.valid, true, `Validation failed: ${validation.errors.join("; ")}`);

      const jsonStr = JSON.stringify(importJson);
      const preview = await generateImportPreview({
        fileContent: jsonStr,
        fileName: "Google Chrome Bookmarks"
      });
      assert.equal(preview.valid, true);
      assert.equal(preview.willAdd.categories, 2);
      assert.equal(preview.willAdd.groups, 2);
      assert.equal(preview.willAdd.links, 4);

      const result = await executeImport({
        importData: jsonStr,
        fileName: "Google Chrome Bookmarks",
        expectedPlanSignature: preview.planSignature
      });
      assert.equal(result.success, true);

      const afterImport = await loadWorkbenchData();
      assert.equal(afterImport.categories.length, baselineCatCount + 2);
      assert.equal(afterImport.links.length, baselineLinkCount + 4);

      const undoRes = await undoImport(result.importJob.id);
      assert.equal(undoRes.success, true);

      const afterUndo = await loadWorkbenchData();
      assert.equal(afterUndo.categories.length, baselineCatCount);
      assert.equal(afterUndo.links.length, baselineLinkCount);
    });

    it("detectCurrentBrowser identifies Chrome, Edge, Firefox, Safari, and falls back to Chrome", () => {
      assert.deepEqual(
        detectCurrentBrowser(
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        ),
        { id: "chrome", name: "Google Chrome" }
      );
      assert.deepEqual(
        detectCurrentBrowser(
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"
        ),
        { id: "edge", name: "Microsoft Edge" }
      );
      assert.deepEqual(
        detectCurrentBrowser(
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0"
        ),
        { id: "firefox", name: "Mozilla Firefox" }
      );
      assert.deepEqual(
        detectCurrentBrowser(
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15"
        ),
        { id: "safari", name: "Safari" }
      );
      assert.deepEqual(detectCurrentBrowser(""), { id: "chrome", name: "Google Chrome" });
    });

    it("manifest.base.json and manifest.json include bookmarks permission without <all_urls>", () => {
      for (const file of ["manifest.base.json", "manifest.json"]) {
        const manifest = JSON.parse(fs.readFileSync(path.join(appDir, file), "utf-8"));
        assert.ok(Array.isArray(manifest.permissions), `${file} must declare permissions`);
        assert.ok(manifest.permissions.includes("bookmarks"), `${file} must include bookmarks permission`);
        assert.ok(!manifest.permissions.includes("<all_urls>"), `${file} must NOT include <all_urls>`);
      }
    });
  });

  describe("Zero Network, Zero AI, Zero innerHTML & EN/JA i18n Guarantees", () => {
    it("html-import.js performs zero network or AI calls and app.js modal uses zero innerHTML", () => {
      const htmlImportSrc = fs.readFileSync(
        path.join(appDir, "src", "newtab", "html-import.js"),
        "utf-8"
      );
      assert.ok(!/\bfetch\s*\(/.test(htmlImportSrc));
      assert.ok(!/\bXMLHttpRequest\b/.test(htmlImportSrc));
      assert.ok(!/\bWebSocket\b/.test(htmlImportSrc));

      const appSrc = fs.readFileSync(path.join(appDir, "src", "newtab", "app.js"), "utf-8");
      const srcModalStart = appSrc.indexOf("function openImportSourceModal");
      const srcModalEnd = appSrc.indexOf("async function handleImportFile");
      assert.ok(srcModalStart !== -1 && srcModalEnd > srcModalStart);
      assert.ok(
        !appSrc.slice(srcModalStart, srcModalEnd).includes("innerHTML"),
        "openImportSourceModal must not use innerHTML"
      );

      const fnStart = appSrc.indexOf("function openHtmlImportPreviewModal");
      const fnEnd = appSrc.indexOf("function openImportErrorsModal");
      assert.ok(fnStart !== -1 && fnEnd > fnStart);
      const modalFnBody = appSrc.slice(fnStart, fnEnd);
      assert.ok(!modalFnBody.includes("innerHTML"), "openHtmlImportPreviewModal must not use innerHTML");
    });

    it("provides EN and JA i18n strings with zero Simplified Chinese markers", () => {
      const keys = [
        "importBtn",
        "importSourceTitle",
        "importSourceLead",
        "importSourceJsonTitle",
        "importSourceJsonDesc",
        "importSourceBrowserTitle",
        "importSourceBrowserDesc",
        "importBrowserBackBtn",
        "importBrowserSelectTitle",
        "importCurrentBrowserBadge",
        "importDirectDesc",
        "importDirectBtn",
        "importSelectHtmlBtn",
        "importCrossBrowserSandboxNote",
        "importOtherBrowserName",
        "importExportHintSafari",
        "importExportHintEdge",
        "importExportHintFirefox",
        "importExportHintChrome",
        "importExportHintOther",
        "importDirectApiUnavailableError",
        "importDirectNoBookmarksError",
        "htmlImportTitle",
        "htmlImportLocalNotice",
        "htmlImportNoLinksError",
        "htmlImportStrategyLabel",
        "htmlStrategyBreadcrumb",
        "htmlStrategyFlatten2",
        "htmlStrategySingleLeaf",
        "htmlStrategySingleDomain",
        "htmlTargetTabLabel",
        "htmlStripWrappersLabel",
        "htmlAutoDetectBadgeLabel",
        "htmlUseLeafBadgeLabel",
        "htmlSelectAllBtn",
        "htmlDeselectAllBtn",
        "htmlImportSelectAtLeastOne",
        "htmlImportConfirmBtn"
      ];
      const simplifiedChineseMarkers = /[这那为们个说时发对开过还进没让给东车书长见风飞马鸟鱼龙云电语读话谢请问谁什么]/u;

      for (const lang of ["en", "ja"]) {
        setLanguage(lang);
        for (const key of keys) {
          const val = t(key);
          assert.ok(typeof val === "string" && val.length > 0, `Missing ${lang} translation for ${key}`);
          assert.ok(!simplifiedChineseMarkers.test(val), `Unexpected Chinese marker in ${lang}.${key}: ${val}`);
        }
        const directTitle = t("importDirectBookmarksTitle", "Google Chrome");
        assert.ok(directTitle.includes("Google Chrome"));
        assert.ok(!simplifiedChineseMarkers.test(directTitle));
        const summary = t("htmlImportStatsSummary", 2, 4, 10, 5);
        assert.ok(summary.includes("2") && summary.includes("5"));
        assert.ok(!simplifiedChineseMarkers.test(summary));
      }
      setLanguage("en");
    });
  });
});
