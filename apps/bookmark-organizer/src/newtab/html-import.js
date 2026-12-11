/**
 * 100% Local Browser HTML Bookmark Parser & Flattening Engine
 *
 * Pure ES module with zero DOM dependencies and zero network/AI calls.
 * Works identically in both Browser extensions and Node.js (`node:test`).
 */

import { isValidUrl } from "./storage.js";
import { IMPORT_FORMAT_VERSION, normalizeUrl } from "./import-export.js";

/**
 * Known browser root/wrapper folder names (lowercase, whitespace-collapsed).
 * Used strictly as input matchers to strip redundant outer browser folders.
 */
const BROWSER_WRAPPER_FOLDERS = new Set([
  "bookmarks bar",
  "bookmarks toolbar",
  "favorites bar",
  "other bookmarks",
  "bookmarks menu",
  "mobile bookmarks",
  "all bookmarks",
  "bookmarks",
  "favorites",
  "ブックマーク バー",
  "ブックマーク ツールバー",
  "その他のブックマーク",
  "ブックマーク メニュー",
  "モバイルのブックマーク",
  "お気に入りバー",
  "お気に入り",
  "书签栏",
  "其他书签",
  "書籤列",
  "其他書籤",
  "powerlesstoy export"
]);

const NAMED_HTML_ENTITIES = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201C",
  rdquo: "\u201D",
  hellip: "\u2026",
  copy: "\u00A9",
  reg: "\u00AE",
  trade: "\u2122",
  middot: "\u00B7",
  bull: "\u2022",
  laquo: "\u00AB",
  raquo: "\u00BB",
  times: "\u00D7",
  divide: "\u00F7"
};

/**
 * Decode HTML entities in a single pass so double-encoded entities are not over-decoded.
 */
function decodeHtmlEntities(str) {
  if (typeof str !== "string" || !str.includes("&")) return String(str || "");
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (full, entity) => {
    if (entity.startsWith("#x") || entity.startsWith("#X")) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return full;
        }
      }
      return full;
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff) {
        try {
          return String.fromCodePoint(cp);
        } catch {
          return full;
        }
      }
      return full;
    }
    const lower = entity.toLowerCase();
    return Object.prototype.hasOwnProperty.call(NAMED_HTML_ENTITIES, lower)
      ? NAMED_HTML_ENTITIES[lower]
      : full;
  });
}

/**
 * Parse HTML tag attributes into a lowercase key-value map.
 */
function parseTagAttributes(attrStr) {
  const attrs = {};
  if (!attrStr || typeof attrStr !== "string") return attrs;
  const attrRegex = /([a-zA-Z0-9_-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrStr)) !== null) {
    const key = match[1].toLowerCase();
    const rawVal = match[2] ?? match[3] ?? match[4] ?? "";
    attrs[key] = rawVal;
  }
  return attrs;
}

/**
 * Extract explicit `TAG | Title` badge produced by `generateNetscapeBookmarkHtml`
 * or standard uppercase/environment tag prefixes without touching ordinary titles containing `|`.
 */
function extractExplicitTagAndTitle(decodedTitle) {
  const cleanTitle = String(decodedTitle || "").trim();
  const match = cleanTitle.match(/^([^|]{1,20})\s*\|\s*(.+)$/);
  if (!match) {
    return { badge: "", title: cleanTitle };
  }

  const tagCandidate = match[1].trim();
  const restTitle = match[2].trim();
  if (!tagCandidate || !restTitle) {
    return { badge: "", title: cleanTitle };
  }

  if (/^(local|dev|test|prod)$/i.test(tagCandidate)) {
    const normalizedEnv =
      tagCandidate[0].toUpperCase() + tagCandidate.slice(1).toLowerCase();
    return { badge: normalizedEnv, title: restTitle };
  }

  // Matches uppercase Latin tags (e.g. "DOCS", "ADMIN") or non-Latin tags from export
  if (!/[a-z]/.test(tagCandidate)) {
    return { badge: tagCandidate, title: restTitle };
  }

  return { badge: "", title: cleanTitle };
}

/**
 * Detect whether a file / text payload is a Netscape Bookmark HTML file rather than JSON.
 */
export function isNetscapeBookmarkHtml(text, fileName = "") {
  if (typeof text !== "string") return false;
  const trimmed = text.trim();

  if (trimmed.startsWith("{")) {
    try {
      JSON.parse(trimmed);
      return false;
    } catch {
      // Not valid JSON; continue checking HTML signatures
    }
  }

  if (typeof fileName === "string" && /\.(html?)$/i.test(fileName.trim())) {
    return true;
  }

  if (/NETSCAPE-Bookmark-file/i.test(trimmed)) {
    return true;
  }

  if (/<dl\b/i.test(trimmed) && /<a\b[^>]*\bhref\s*=/i.test(trimmed)) {
    return true;
  }

  return false;
}

/**
 * Parse Chrome / Edge / Safari / Firefox Netscape Bookmark HTML purely in JS.
 * Handles unclosed <DT>/<P>/<DD> tags, HTML entities, arbitrary nesting depth,
 * and `TAG | Title` badges.
 */
export function parseNetscapeBookmarkHtml(htmlText) {
  if (typeof htmlText !== "string" || !htmlText.trim()) {
    return {
      items: [],
      maxDepth: 0,
      totalFolders: 0,
      skippedInvalidCount: 0
    };
  }

  const items = [];
  const folderStack = [];
  const dlStack = [];
  let pendingFolderName = null;
  let totalFolders = 0;
  let maxDepth = 0;
  let skippedInvalidCount = 0;

  let captureMode = null; // "h3" | "a" | null
  let captureText = "";
  let captureAttrs = null;
  let lastIndex = 0;

  const finalizeBookmark = () => {
    const rawHref = (captureAttrs?.href ?? "").trim();
    const url = decodeHtmlEntities(rawHref).trim();
    if (!isValidUrl(url)) {
      skippedInvalidCount += 1;
      return;
    }

    const rawTitle = decodeHtmlEntities(captureText).replace(/\s+/g, " ").trim();
    const { badge, title } = extractExplicitTagAndTitle(rawTitle);
    const finalTitle = title || url;

    const rawAddDate = captureAttrs?.add_date;
    let addDate = null;
    if (typeof rawAddDate === "string" && /^\d+$/.test(rawAddDate.trim())) {
      addDate = Number(rawAddDate.trim());
    }

    const folderPath = [...folderStack];
    if (folderPath.length > maxDepth) {
      maxDepth = folderPath.length;
    }

    items.push({
      title: finalTitle,
      url,
      folderPath,
      addDate,
      badge
    });
  };

  const finalizePendingH3 = () => {
    const folderName = decodeHtmlEntities(captureText).replace(/\s+/g, " ").trim();
    pendingFolderName = folderName || "Untitled Folder";
  };

  const tokenRegex = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/g;
  let match;

  while ((match = tokenRegex.exec(htmlText)) !== null) {
    const textChunk = htmlText.slice(lastIndex, match.index);
    if (captureMode === "h3" || captureMode === "a") {
      captureText += textChunk;
    }
    lastIndex = tokenRegex.lastIndex;

    if (match[0].startsWith("<!--")) {
      continue;
    }

    const isClosing = match[1] === "/";
    const tagName = match[2].toLowerCase();
    const attrStr = match[3] || "";

    if (!isClosing && tagName === "h3") {
      if (captureMode === "a") {
        finalizeBookmark();
      }
      captureMode = "h3";
      captureText = "";
      captureAttrs = null;
    } else if (isClosing && tagName === "h3") {
      if (captureMode === "h3") {
        finalizePendingH3();
        captureMode = null;
        captureText = "";
      }
    } else if (!isClosing && tagName === "a") {
      if (captureMode === "h3") {
        finalizePendingH3();
      } else if (captureMode === "a") {
        finalizeBookmark();
      }
      captureMode = "a";
      captureText = "";
      captureAttrs = parseTagAttributes(attrStr);
    } else if (isClosing && tagName === "a") {
      if (captureMode === "a") {
        finalizeBookmark();
        captureMode = null;
        captureText = "";
        captureAttrs = null;
      }
    } else if (!isClosing && tagName === "dl") {
      if (captureMode === "h3") {
        finalizePendingH3();
      } else if (captureMode === "a") {
        finalizeBookmark();
      }
      captureMode = null;
      captureText = "";
      captureAttrs = null;

      if (pendingFolderName !== null) {
        folderStack.push(pendingFolderName);
        dlStack.push({ pushedFolder: true });
        totalFolders += 1;
        if (folderStack.length > maxDepth) {
          maxDepth = folderStack.length;
        }
        pendingFolderName = null;
      } else {
        dlStack.push({ pushedFolder: false });
      }
    } else if (isClosing && tagName === "dl") {
      if (captureMode === "a") {
        finalizeBookmark();
      }
      captureMode = null;
      captureText = "";
      captureAttrs = null;
      pendingFolderName = null;

      if (dlStack.length > 0) {
        const popped = dlStack.pop();
        if (popped.pushedFolder && folderStack.length > 0) {
          folderStack.pop();
        }
      }
    } else if (!isClosing && tagName === "dt") {
      if (captureMode === "a") {
        finalizeBookmark();
      } else if (captureMode === "h3") {
        finalizePendingH3();
      }
      captureMode = null;
      captureText = "";
      captureAttrs = null;
      pendingFolderName = null;
    }
  }

  if (captureMode === "a") {
    captureText += htmlText.slice(lastIndex);
    finalizeBookmark();
  }

  return {
    items,
    maxDepth,
    totalFolders,
    skippedInvalidCount
  };
}

/**
 * Convert native `chrome.bookmarks.getTree()` / `browser.bookmarks.getTree()` nodes
 * into the canonical parsed structure used by `flattenHtmlBookmarks`.
 */
export function convertBookmarkTreeNodes(treeNodes) {
  const items = [];
  let maxDepth = 0;
  let totalFolders = 0;
  let skippedInvalidCount = 0;

  if (!Array.isArray(treeNodes)) {
    return {
      items,
      maxDepth,
      totalFolders,
      skippedInvalidCount
    };
  }

  function walk(nodes, currentPath) {
    if (!Array.isArray(nodes)) return;

    for (const node of nodes) {
      if (!node || typeof node !== "object") continue;
      if (node.type === "separator") continue;

      if (typeof node.url === "string") {
        const url = node.url.trim();
        if (!isValidUrl(url)) {
          skippedInvalidCount += 1;
          continue;
        }

        const rawTitle = String(node.title || "").replace(/\s+/g, " ").trim();
        const { badge, title } = extractExplicitTagAndTitle(rawTitle);
        const finalTitle = title || url;

        const addDate =
          typeof node.dateAdded === "number" && Number.isFinite(node.dateAdded) && node.dateAdded >= 0
            ? Math.floor(node.dateAdded / 1000)
            : null;

        const folderPath = [...currentPath];
        if (folderPath.length > maxDepth) {
          maxDepth = folderPath.length;
        }

        items.push({
          title: finalTitle,
          url,
          folderPath,
          addDate,
          badge
        });
      } else if (Array.isArray(node.children)) {
        const folderTitle = String(node.title || "").replace(/\s+/g, " ").trim();
        const nodeId = String(node.id || "");
        const isRoot =
          nodeId === "0" ||
          nodeId === "root________" ||
          (currentPath.length === 0 && !folderTitle);

        if (isRoot) {
          walk(node.children, currentPath);
        } else {
          const resolvedName = folderTitle || "Untitled Folder";
          const nextPath = [...currentPath, resolvedName];
          totalFolders += 1;
          if (nextPath.length > maxDepth) {
            maxDepth = nextPath.length;
          }
          walk(node.children, nextPath);
        }
      }
    }
  }

  walk(treeNodes, []);

  return {
    items,
    maxDepth,
    totalFolders,
    skippedInvalidCount
  };
}

/**
 * Detect the active browser from a user-agent string.
 */
export function detectCurrentBrowser(userAgent = "") {
  const ua = String(userAgent || "");
  if (/Edg\//i.test(ua)) {
    return { id: "edge", name: "Microsoft Edge" };
  }
  if (/Firefox\//i.test(ua)) {
    return { id: "firefox", name: "Mozilla Firefox" };
  }
  if (/Chrome\//i.test(ua)) {
    return { id: "chrome", name: "Google Chrome" };
  }
  if (/Safari\//i.test(ua)) {
    return { id: "safari", name: "Safari" };
  }
  return { id: "chrome", name: "Google Chrome" };
}

/**
 * Strip leading well-known browser wrapper folders (Bookmarks Bar, Other Bookmarks, etc.)
 * without removing user folders nested deeper.
 */
export function stripBrowserRootFolders(folderPath) {
  if (!Array.isArray(folderPath)) return [];
  const cleaned = folderPath
    .map((segment) => String(segment || "").trim())
    .filter(Boolean);

  let startIndex = 0;
  while (startIndex < cleaned.length) {
    const normalized = cleaned[startIndex].replace(/\s+/g, " ").toLowerCase();
    if (!BROWSER_WRAPPER_FOLDERS.has(normalized)) {
      break;
    }
    startIndex += 1;
  }

  return cleaned.slice(startIndex);
}

/**
 * Conservative local heuristic for environment badges (`Local`, `Dev`, `Test`, `Prod`)
 * using non-alphanumeric token boundaries. Never guesses `Prod` without an explicit marker.
 */
export function detectEnvironmentBadge(title, url, folderPath = []) {
  const safeTitle = String(title || "");
  const safeUrl = String(url || "");
  const safePath = Array.isArray(folderPath) ? folderPath.join(" ") : String(folderPath || "");

  let hostname = "";
  let urlWithoutProto = safeUrl;
  try {
    const parsed = new URL(safeUrl);
    hostname = parsed.hostname.toLowerCase();
    urlWithoutProto = `${parsed.hostname}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    // Keep raw url string when URL parsing fails
  }

  if (
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]" ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".localhost")
  ) {
    return "Local";
  }

  const combined = `${safeTitle} ${safePath} ${urlWithoutProto}`;

  if (/(?:^|[^a-z0-9])(local|localhost)(?:$|[^a-z0-9])/i.test(combined)) {
    return "Local";
  }
  if (/(?:^|[^a-z0-9])(dev|develop|development)(?:$|[^a-z0-9])/i.test(combined)) {
    return "Dev";
  }
  if (/(?:^|[^a-z0-9])(test|testing|qa|uat|staging|stg)(?:$|[^a-z0-9])/i.test(combined)) {
    return "Test";
  }
  if (/(?:^|[^a-z0-9])(prod|production)(?:$|[^a-z0-9])/i.test(combined)) {
    return "Prod";
  }

  return "";
}

/**
 * Resolve clean domain name for `single-domain` grouping.
 */
function extractCleanDomain(url) {
  try {
    const parsed = new URL(url);
    const host = (parsed.hostname || "").replace(/^www\./i, "").trim();
    return host || "Other";
  } catch {
    return "Other";
  }
}

/**
 * Flatten parsed Netscape HTML bookmarks into 2-level Workbench Categories & Groups
 * using the chosen local strategy.
 */
export function flattenHtmlBookmarks(parsed, options = {}) {
  const {
    strategy = "breadcrumb",
    stripWrapperFolders = true,
    autoDetectBadge = true,
    useLeafAsBadgeInFlatten2 = false,
    targetCategoryName = "Imported"
  } = options || {};

  const items = Array.isArray(parsed?.items) ? parsed.items : [];
  const fallbackCategory = String(targetCategoryName || "").trim() || "Imported";

  const categoryMap = new Map();
  let duplicateCount = 0;

  for (const item of items) {
    if (!item || !item.url) continue;

    const rawPath = Array.isArray(item.folderPath) ? item.folderPath : [];
    const path = stripWrapperFolders
      ? stripBrowserRootFolders(rawPath)
      : rawPath.map((s) => String(s || "").trim()).filter(Boolean);

    let categoryName = fallbackCategory;
    let groupName = "General";

    if (strategy === "flatten2") {
      if (path.length === 0) {
        categoryName = fallbackCategory;
        groupName = "General";
      } else if (path.length === 1) {
        categoryName = path[0];
        groupName = "General";
      } else {
        categoryName = path[0];
        groupName = path[1];
      }
    } else if (strategy === "single-leaf") {
      categoryName = fallbackCategory;
      groupName = path.length > 0 ? path[path.length - 1] : "General";
    } else if (strategy === "single-domain") {
      categoryName = fallbackCategory;
      groupName = extractCleanDomain(item.url);
    } else {
      // Default: "breadcrumb"
      if (path.length === 0) {
        categoryName = fallbackCategory;
        groupName = "General";
      } else if (path.length === 1) {
        categoryName = path[0];
        groupName = "General";
      } else {
        categoryName = path[0];
        groupName = path.slice(1).join(" / ");
      }
    }

    let badge = String(item.badge || "").trim();
    if (!badge && autoDetectBadge) {
      badge = detectEnvironmentBadge(item.title, item.url, path);
    }
    if (!badge && strategy === "flatten2" && useLeafAsBadgeInFlatten2 && path.length >= 3) {
      badge = path[path.length - 1].slice(0, 16).trim();
    }

    const catKey = categoryName.trim().toLowerCase();
    let catEntry = categoryMap.get(catKey);
    if (!catEntry) {
      catEntry = {
        key: catKey,
        name: categoryName.trim(),
        groupsMap: new Map(),
        groups: []
      };
      categoryMap.set(catKey, catEntry);
    }

    const grpKey = `${catKey}::${groupName.trim().toLowerCase()}`;
    let grpEntry = catEntry.groupsMap.get(grpKey);
    if (!grpEntry) {
      grpEntry = {
        key: grpKey,
        name: groupName.trim(),
        seenUrls: new Set(),
        links: []
      };
      catEntry.groupsMap.set(grpKey, grpEntry);
      catEntry.groups.push(grpEntry);
    }

    const normUrl = normalizeUrl(item.url);
    if (grpEntry.seenUrls.has(normUrl)) {
      duplicateCount += 1;
      continue;
    }
    grpEntry.seenUrls.add(normUrl);

    grpEntry.links.push({
      name: String(item.title || item.url).trim() || item.url,
      url: item.url,
      badge,
      sourcePath: [...rawPath]
    });
  }

  const categories = [];
  let groupCount = 0;
  let linkCount = 0;

  for (const catEntry of categoryMap.values()) {
    const groups = catEntry.groups.map((g) => {
      groupCount += 1;
      linkCount += g.links.length;
      return {
        key: g.key,
        name: g.name,
        links: g.links
      };
    });

    categories.push({
      key: catEntry.key,
      name: catEntry.name,
      groups
    });
  }

  return {
    categories,
    stats: {
      categoryCount: categories.length,
      groupCount,
      linkCount,
      duplicateCount,
      skippedInvalidCount: Number(parsed?.skippedInvalidCount || 0),
      maxDepth: Number(parsed?.maxDepth || 0)
    }
  };
}

/**
 * Convert flattened HTML preview structure (filtered by selectedGroupKeys)
 * into a canonical `formatVersion: 1` import JSON object compatible with
 * `validateImportJson()`, `generateImportPreview()`, and `executeImport()`.
 */
export function buildImportJsonFromFlattened(flattened, selectedGroupKeys = null) {
  const selectionSet =
    selectedGroupKeys === null || selectedGroupKeys === undefined
      ? null
      : selectedGroupKeys instanceof Set
        ? selectedGroupKeys
        : new Set(Array.isArray(selectedGroupKeys) ? selectedGroupKeys : []);

  const categories = [];
  const groups = [];
  const links = [];

  const sourceCategories = Array.isArray(flattened?.categories) ? flattened.categories : [];
  let catSeq = 0;
  let grpSeq = 0;
  let lnkSeq = 0;

  for (const cat of sourceCategories) {
    if (!cat || !Array.isArray(cat.groups)) continue;

    const selectedGroups = cat.groups.filter((g) => {
      if (!g || !Array.isArray(g.links) || g.links.length === 0) return false;
      if (selectionSet === null) return true;
      return selectionSet.has(g.key);
    });

    if (selectedGroups.length === 0) continue;

    const catId = `html_cat_${catSeq++}`;
    categories.push({
      id: catId,
      name: cat.name
    });

    for (const grp of selectedGroups) {
      const grpId = `html_grp_${grpSeq++}`;
      groups.push({
        id: grpId,
        categoryId: catId,
        name: grp.name
      });

      for (const lnk of grp.links) {
        const linkObj = {
          id: `html_lnk_${lnkSeq++}`,
          groupId: grpId,
          name: lnk.name,
          url: lnk.url
        };
        if (lnk.badge) {
          linkObj.badge = lnk.badge;
        }
        links.push(linkObj);
      }
    }
  }

  return {
    formatVersion: IMPORT_FORMAT_VERSION,
    exportedAt: new Date().toISOString(),
    categories,
    groups,
    links
  };
}
