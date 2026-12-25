/**
 * Background Service Worker for Bookmark Organizer (Manifest V3)
 *
 * Implements:
 * - Authoritative entrypoint for shortcut (open-bookmark-search) and toolbar action icon.
 * - On-demand script injection into normal web pages via activeTab + scripting.
 * - Graceful fallback on restricted browser pages (opens new tab with search overlay).
 * - Direct messaging for existing Bookmark Organizer tabs.
 * - Secure message endpoints for in-page overlay data retrieval and capture saving.
 * - Offline Dictionary message endpoints & contextual lookup (DICT-SETTINGS-001 & DICT-LOOKUP-001).
 */

import {
  loadWorkbenchData,
  addGroup,
  addLink,
  findGroupByNameInCategory,
  findDuplicateLink,
  findDomainMatches,
  subscribeStorageChanges,
  getLinkMetricsMap,
  getGroupMetricsMap,
  ensureTempStashCategoryAndGroup,
  TEMP_STASH_GROUP_ID,
  DEFAULT_TEMP_TTL_DAYS
} from "../newtab/storage.js";
import {
  getDictSettings,
  saveDictSettings,
  getAiApiKey,
  saveAiApiKey,
  searchDictionary,
  explainWithAi,
  listAiModels,
  getCachedAiModels,
  verifyAiModels,
  translateWithAi,
  fetchTtsVoices,
  synthesizeTtsAudio,
  installPack,
  installPackFromChunks,
  uninstallPack,
  getInstalledPacks,
  clearAiCache,
  clearHistory
} from "../dict/dict-service.js";
import { DICT_MESSAGE_TYPES, DICT_SETTINGS_STORAGE_KEY } from "../dict/dict-constants.js";
import {
  TODO_MESSAGE_TYPES,
  loadTodos,
  addTodo,
  toggleTodo,
  toggleFocusTodo,
  updateTodoText,
  deleteTodo,
  clearCompletedTodos,
  loadTodoSettings,
  saveTodoSettings,
  startTodoTimer,
  appendScratchpadNote
} from "../todo/todo-store.js";

const CONTEXT_MENU_ID = "dict-lookup-selection";
const CONTEXT_MENU_TRANSLATE_ID = "dict-translate-selection";

export const DEFAULT_ACTION_ICONS = {
  16: "/assets/icons/icon-16.png",
  48: "/assets/icons/icon-48.png",
  128: "/assets/icons/icon-128.png"
};

export const BOOKMARKED_ACTION_ICONS = {
  16: "/assets/icons/icon-bookmarked-16.png",
  48: "/assets/icons/icon-bookmarked-48.png",
  128: "/assets/icons/icon-bookmarked-128.png"
};

export const DOMAIN_ACTION_ICONS = {
  16: "/assets/icons/icon-domain-16.png",
  48: "/assets/icons/icon-domain-48.png",
  128: "/assets/icons/icon-domain-128.png"
};

export const DEFAULT_ACTION_TITLE = "PowerLessToy Bookmark Organizer";

async function setActionIconSafe(tabId, path) {
  try {
    await chrome.action.setIcon({ tabId, path });
  } catch (err) {
    console.warn("[Bookmark Organizer] setIcon failed:", err);
  }
}

/**
 * Update the toolbar action icon and title for a given tab based on 3 states:
 * - exact: current normalized URL is saved (Emerald Green)
 * - domain: same hostname is saved, current URL is not (Amber Gold)
 * - none: neither URL nor domain is saved (Default Indigo)
 */
export async function updateTabBookmarkIcon(tabId, knownTab = null) {
  if (typeof chrome === "undefined" || !chrome.action?.setIcon || typeof tabId !== "number" || tabId < 0) {
    return { state: "none", bookmarked: false };
  }

  let tab = knownTab;
  if (!tab && typeof chrome.tabs?.get === "function") {
    tab = await chrome.tabs.get(tabId).catch(() => null);
  }

  if (!tab?.url || isRestrictedUrl(tab.url, { incognito: Boolean(tab.incognito) }) || isBookmarkOrganizerUrl(tab.url, { incognito: Boolean(tab.incognito) })) {
    await setActionIconSafe(tabId, DEFAULT_ACTION_ICONS);
    if (chrome.action?.setTitle) {
      await chrome.action.setTitle({ tabId, title: DEFAULT_ACTION_TITLE }).catch(() => {});
    }
    return { state: "none", bookmarked: false };
  }

  const data = await loadWorkbenchData();
  const match = findDuplicateLink(data, tab.url);

  if (match) {
    await setActionIconSafe(tabId, BOOKMARKED_ACTION_ICONS);
    const location = [match.categoryName, match.groupName].filter(Boolean).join(" › ");
    if (chrome.action?.setTitle) {
      await chrome.action
        .setTitle({
          tabId,
          title: location ? `Bookmarked in ${location}` : "Bookmarked in PowerLessToy"
        })
        .catch(() => {});
    }
    return { state: "exact", bookmarked: true, match };
  }

  const domainMatch = findDomainMatches(data, tab.url);
  if (domainMatch) {
    await setActionIconSafe(tabId, DOMAIN_ACTION_ICONS);
    if (chrome.action?.setTitle) {
      await chrome.action
        .setTitle({
          tabId,
          title: `Domain saved (${domainMatch.count} on ${domainMatch.host}) · This page not saved`
        })
        .catch(() => {});
    }
    return { state: "domain", bookmarked: false, domainMatch };
  }

  await setActionIconSafe(tabId, DEFAULT_ACTION_ICONS);
  if (chrome.action?.setTitle) {
    await chrome.action.setTitle({ tabId, title: DEFAULT_ACTION_TITLE }).catch(() => {});
  }
  return { state: "none", bookmarked: false };
}

/**
 * Refresh the toolbar action icon for the currently active tab in a window.
 */
export async function refreshActiveTabBookmarkIcon(windowId = null) {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
    return { bookmarked: false };
  }
  const queryOpts = windowId != null ? { active: true, windowId } : { active: true, currentWindow: true };
  const tabs = await chrome.tabs.query(queryOpts).catch(() => []);
  const activeTab = Array.isArray(tabs) ? tabs[0] : null;
  if (!activeTab || typeof activeTab.id !== "number" || activeTab.id < 0) {
    return { bookmarked: false };
  }
  return await updateTabBookmarkIcon(activeTab.id, activeTab);
}

/**
 * Synchronize context menu with dictionary settings
 */
export async function updateContextMenuState() {
  if (typeof chrome === "undefined" || !chrome.contextMenus) return;
  try {
    const settings = await getDictSettings();
    await chrome.contextMenus.removeAll();
    if (settings.enabled && settings.contextMenuEnabled) {
      chrome.contextMenus.create({
        id: CONTEXT_MENU_ID,
        title: "Look up in PowerLessToy",
        contexts: ["selection"]
      });
      if (settings.aiEnabled && settings.translateEnabled) {
        chrome.contextMenus.create({
          id: CONTEXT_MENU_TRANSLATE_ID,
          title: "Translate with PowerLessToy",
          contexts: ["selection"]
        });
      }
    }
  } catch (err) {
    console.warn("Failed to update context menu state:", err);
  }
}

if (typeof chrome !== "undefined" && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(async (details) => {
    if (details.reason === "install") {
      console.log("PowerLessToy Bookmark Organizer installed successfully.");
    }
    await updateContextMenuState();
    await refreshActiveTabBookmarkIcon().catch(() => {});
  });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(async () => {
    await updateContextMenuState();
    await refreshActiveTabBookmarkIcon().catch(() => {});
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onActivated) {
  chrome.tabs.onActivated.addListener((activeInfo) => {
    if (activeInfo && typeof activeInfo.tabId === "number") {
      updateTabBookmarkIcon(activeInfo.tabId).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.tabs?.onUpdated) {
  chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
    if (changeInfo?.url || changeInfo?.status === "complete") {
      updateTabBookmarkIcon(tabId, tab).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.windows?.onFocusChanged) {
  chrome.windows.onFocusChanged.addListener((windowId) => {
    const noneId = chrome.windows?.WINDOW_ID_NONE ?? -1;
    if (windowId !== noneId) {
      refreshActiveTabBookmarkIcon(windowId).catch(() => {});
    }
  });
}

if (typeof chrome !== "undefined" && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes?.[DICT_SETTINGS_STORAGE_KEY]) {
      updateContextMenuState().catch(() => {});
    }
  });
}

subscribeStorageChanges(() => {
  refreshActiveTabBookmarkIcon().catch(() => {});
});

// Sync active tab icon immediately when the service worker wakes up or reloads.
if (
  typeof chrome !== "undefined" &&
  chrome.runtime?.id &&
  typeof chrome.tabs?.query === "function" &&
  chrome.action?.setIcon
) {
  refreshActiveTabBookmarkIcon().catch(() => {});
}

/**
 * Check if a URL belongs to the Bookmark Organizer extension itself.
 */
export function isBookmarkOrganizerUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== "string") return false;
  const url = rawUrl.toLowerCase().trim();
  const isIncognito = Boolean(options?.incognito);

  if (!isIncognito) {
    const stripped = url.split(/[?#]/)[0].replace(/\/+$/, "");
    if (stripped === "chrome://newtab" || stripped === "edge://newtab") {
      return true;
    }
  }

  if (typeof chrome !== "undefined" && chrome.runtime?.getURL) {
    try {
      const newTabBase = chrome.runtime.getURL("src/newtab/index.html").toLowerCase();
      if (url.startsWith(newTabBase) || url.replace(/\/+$/, "") === newTabBase.replace(/\/+$/, "")) {
        return true;
      }
    } catch {}
  }

  const extensionId = typeof chrome !== "undefined" && chrome.runtime?.id ? chrome.runtime.id.toLowerCase() : "";
  if (extensionId && (url.startsWith(`chrome-extension://${extensionId}/`) || url.startsWith(`moz-extension://${extensionId}/`))) {
    if (url.includes("/src/newtab/index.html") || url.includes("/newtab.html")) {
      return true;
    }
  }

  if (url.includes("/src/newtab/index.html") || url.endsWith("/newtab.html")) {
    return true;
  }

  return false;
}

/**
 * Check if a URL cannot be injected with content scripts (browser internal, extension store, etc.).
 * Note: Bookmark Organizer's own new tab page is NOT restricted.
 */
export function isRestrictedUrl(rawUrl, options = {}) {
  if (!rawUrl || typeof rawUrl !== "string") return true;
  if (isBookmarkOrganizerUrl(rawUrl, options)) return false;

  const url = rawUrl.toLowerCase().trim();
  return (
    url.startsWith("chrome://") ||
    url.startsWith("chrome-extension://") ||
    url.startsWith("moz-extension://") ||
    url.startsWith("edge://") ||
    url.startsWith("about:") ||
    url.startsWith("view-source:") ||
    url.startsWith("devtools://") ||
    url.includes("chromewebstore.google.com") ||
    url.includes("chrome.google.com/webstore") ||
    url.includes("addons.mozilla.org")
  );
}

/**
 * Check shortcut binding status via chrome.commands.getAll().
 */
export async function getShortcutBindingStatus() {
  if (typeof chrome === "undefined" || !chrome.commands?.getAll) {
    return { name: "open-bookmark-search", shortcut: "Ctrl+Shift+K", isBound: true };
  }
  try {
    const commands = await chrome.commands.getAll();
    const cmd = commands.find((c) => c.name === "open-bookmark-search");
    return {
      name: "open-bookmark-search",
      shortcut: cmd?.shortcut || "",
      isBound: Boolean(cmd?.shortcut && cmd.shortcut.trim().length > 0)
    };
  } catch (err) {
    return { name: "open-bookmark-search", shortcut: "", isBound: false, error: err.message };
  }
}

/**
 * Find an existing Bookmark Organizer tab (preferring current window, then any window),
 * strictly isolated by incognito context so Incognito never steals focus to a normal window.
 */
export async function findExistingWorkbenchTab({ incognito = false } = {}) {
  if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
    return null;
  }

  const targetIncognito = Boolean(incognito);
  const isMatchingTab = (tab) =>
    Boolean(tab) &&
    Boolean(tab.incognito) === targetIncognito &&
    isBookmarkOrganizerUrl(tab.url, { incognito: Boolean(tab.incognito) });

  try {
    const currentWinTabs = await chrome.tabs.query({ currentWindow: true });
    if (Array.isArray(currentWinTabs)) {
      const match = currentWinTabs.find(isMatchingTab);
      if (match) return match;
    }
  } catch {}

  try {
    const allTabs = await chrome.tabs.query({});
    if (Array.isArray(allTabs)) {
      const match = allTabs.find(isMatchingTab);
      if (match) return match;
    }
  } catch {}

  return null;
}

/**
 * Fallback to opening Bookmark Organizer search:
 * - In Incognito: tries chrome.action.openPopup() first so search stays inside the Incognito window,
 *   then checks for an existing Incognito workbench tab without ever focusing a normal window.
 * - In Normal mode: reuses any existing non-incognito Bookmark Organizer tab (including chrome://newtab/).
 * Logs structured diagnostic warning without recording sensitive data.
 */
export async function fallbackToNewtabSearch(
  initialQuery = "",
  warnInfo = null,
  { incognito = false, windowId = null } = {}
) {
  if (warnInfo) {
    console.warn(
      `[Bookmark Organizer] Overlay injection fallback: tabId=${warnInfo.tabId ?? "unknown"}, urlType=${warnInfo.urlType ?? "unknown"}, phase=${warnInfo.phase ?? "unknown"}, error=${warnInfo.error ?? "none"}`
    );
  }
  const queryParam = initialQuery ? `search=${encodeURIComponent(initialQuery)}` : "search";
  const targetUrl = chrome.runtime.getURL(`src/newtab/index.html#${queryParam}`);
  const isIncognito = Boolean(incognito);

  try {
    if (isIncognito && typeof chrome.action?.openPopup === "function") {
      try {
        await chrome.action.openPopup();
        return { openedPopup: true };
      } catch {
        // Fallback to existing incognito tab or creating a tab inside the incognito window
      }
    }

    const existingTab = await findExistingWorkbenchTab({ incognito: isIncognito });
    if (existingTab && existingTab.id != null) {
      if (existingTab.windowId != null && chrome.windows?.update) {
        await chrome.windows.update(existingTab.windowId, { focused: true }).catch(() => {});
      }
      if (typeof chrome.tabs?.update === "function") {
        await chrome.tabs.update(existingTab.id, { active: true });
      }
      try {
        const res = await chrome.tabs.sendMessage(existingTab.id, {
          type: "OPEN_BOOKMARK_SEARCH",
          initialQuery
        });
        if (res?.success) {
          return existingTab;
        }
      } catch {}

      if (typeof chrome.tabs?.update === "function") {
        await chrome.tabs.update(existingTab.id, { url: targetUrl, active: true });
      }
      return existingTab;
    }

    const createOpts = { url: targetUrl };
    if (windowId != null) {
      createOpts.windowId = windowId;
    }
    return await chrome.tabs.create(createOpts);
  } catch (err) {
    console.warn("[Bookmark Organizer] Failed to open fallback new tab:", err);
  }
}

/**
 * Execute script injection with at most one bounded retry on navigation / loading failure.
 */
export async function executeInjectionWithRetry(tabId, messagePayload, attempt = 1, knownTab = null) {
  let tab = knownTab;
  if (!tab && typeof chrome !== "undefined" && typeof chrome.tabs?.get === "function") {
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (err) {
      return await fallbackToNewtabSearch(messagePayload.initialQuery, {
        tabId,
        urlType: "closed",
        phase: "pre-inject-get-tab",
        error: err.message
      });
    }
  }
  if (!tab) {
    tab = { id: tabId, url: "https://unknown" };
  }

  const tabContext = {
    incognito: Boolean(tab.incognito),
    windowId: tab.windowId ?? null
  };

  if (!tab.url) {
    return await fallbackToNewtabSearch(
      messagePayload.initialQuery,
      {
        tabId,
        urlType: "empty",
        phase: "pre-inject-url-check",
        error: "Tab has no valid URL"
      },
      tabContext
    );
  }

  if (isRestrictedUrl(tab.url, { incognito: tabContext.incognito })) {
    return await fallbackToNewtabSearch(
      messagePayload.initialQuery,
      {
        tabId,
        urlType: "restricted",
        phase: "pre-inject-restricted-check",
        error: "Target tab is restricted URL"
      },
      tabContext
    );
  }

  if (!chrome.scripting?.executeScript) {
    return await fallbackToNewtabSearch(
      messagePayload.initialQuery,
      {
        tabId,
        urlType: "webpage",
        phase: "api-check",
        error: "chrome.scripting.executeScript unavailable"
      },
      tabContext
    );
  }

  try {
    // 1. Inject overlay.js (does NOT auto-open)
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["src/content/overlay.js"]
    });

    // 2. Send single open message and await success
    const res = await chrome.tabs.sendMessage(tabId, messagePayload);
    if (res?.success) {
      return res;
    }
    throw new Error(res?.error || "Overlay returned unsuccessful status");
  } catch (err) {
    // Bounded retry: retry at most once if still active and on the same document
    if (attempt === 1) {
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
        if (
          activeTab &&
          activeTab.id === tabId &&
          !isRestrictedUrl(activeTab.url, { incognito: Boolean(activeTab.incognito) })
        ) {
          return await executeInjectionWithRetry(tabId, messagePayload, 2, activeTab);
        }
      } catch {}
    }

    // Final failure: log warning and fallback
    const finalTab = typeof chrome.tabs?.get === "function" ? await chrome.tabs.get(tabId).catch(() => null) : tab;
    const finalIncognito = Boolean(finalTab?.incognito ?? tabContext.incognito);
    const finalWindowId = finalTab?.windowId ?? tabContext.windowId;
    const urlType = finalTab ? (isRestrictedUrl(finalTab.url, { incognito: finalIncognito }) ? "restricted" : "webpage") : "closed";
    return await fallbackToNewtabSearch(
      messagePayload.initialQuery,
      {
        tabId,
        urlType,
        phase: attempt === 1 ? "inject-or-message" : "retry-inject-or-message",
        error: err.message
      },
      { incognito: finalIncognito, windowId: finalWindowId }
    );
  }
}

/**
 * Main trigger router for shortcut or action icon.
 */
export async function handleTriggerOverlay(targetTab = null, { initialQuery = "", triggerSource = "shortcut" } = {}) {
  let tab = targetTab;
  if (!tab || !tab.id) {
    try {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      tab = tabs?.[0] || null;
    } catch (err) {
      console.warn("[Bookmark Organizer] Failed to query active tab:", err);
      return;
    }
  }
  if (!tab || !tab.id) return;

  const url = tab.url || "";
  const isIncognito = Boolean(tab.incognito);
  const windowId = tab.windowId ?? null;

  // 1. Bookmark Organizer new tab page -> Trigger native spotlight search
  if (isBookmarkOrganizerUrl(url, { incognito: isIncognito })) {
    try {
      const response = await chrome.tabs.sendMessage(tab.id, {
        type: "OPEN_BOOKMARK_SEARCH",
        initialQuery
      });
      if (response?.success) return;
    } catch {}

    try {
      await chrome.runtime.sendMessage({
        type: "OPEN_BOOKMARK_SEARCH",
        tabId: tab.id,
        initialQuery
      });
    } catch {}
    return;
  }

  // 2. Restricted browser page -> Fallback: Open Bookmark Organizer with search overlay
  if (isRestrictedUrl(url, { incognito: isIncognito })) {
    await fallbackToNewtabSearch(initialQuery, null, { incognito: isIncognito, windowId });
    return;
  }

  const messagePayload = {
    type: "OPEN_BOOKMARK_ORGANIZER_OVERLAY",
    initialQuery,
    triggerSource
  };

  // 3. Normal webpage -> Attempt to send message to existing overlay first
  try {
    const response = await chrome.tabs.sendMessage(tab.id, messagePayload);
    if (response?.success) {
      return;
    }
  } catch {
    // Content script not yet active in this tab -> Proceed to controlled injection
  }

  await executeInjectionWithRetry(tab.id, messagePayload, 1, tab);
}

/**
 * Send a selection-action message to a tab, injecting dict-selection.js once if needed.
 */
async function sendDictSelectionMessage(tab, payload) {
  if (!tab || typeof tab.id !== "number" || tab.id < 0) return false;
  if (!tab.url || isRestrictedUrl(tab.url, { incognito: Boolean(tab.incognito) })) return false;

  try {
    const res = await chrome.tabs.sendMessage(tab.id, payload);
    if (res?.success) return true;
  } catch {
    // Content script not yet loaded on this tab; try injecting once
  }

  if (!chrome.scripting?.executeScript) return false;

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["src/content/dict-selection.js"]
    });
    const retryRes = await chrome.tabs.sendMessage(tab.id, payload);
    return Boolean(retryRes?.success);
  } catch {
    return false;
  }
}

/**
 * Trigger the lightweight inline dictionary selection popover on a tab, injecting dict-selection.js if needed.
 */
export async function triggerSelectionLookupOnTab(tab, text = "") {
  const payload = { type: "DICT_TRIGGER_SELECTION_LOOKUP" };
  if (text) payload.text = text;
  return await sendDictSelectionMessage(tab, payload);
}

/**
 * Trigger the lightweight inline translation popover on a tab, injecting dict-selection.js if needed.
 */
export async function triggerSelectionTranslateOnTab(tab, text = "") {
  const payload = { type: "DICT_TRIGGER_SELECTION_TRANSLATE", text };
  return await sendDictSelectionMessage(tab, payload);
}

/**
 * Handle the Alt+Shift+D lookup-selection command with settings gating.
 */
export async function handleLookupSelectionCommand() {
  const settings = await getDictSettings();
  if (!settings.enabled || !settings.selectionShortcutEnabled) {
    return { triggered: false, reason: "disabled" };
  }

  if (typeof chrome === "undefined" || typeof chrome.tabs?.query !== "function") {
    return { triggered: false, reason: "no-tabs-api" };
  }

  const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const tab = Array.isArray(tabs) ? tabs[0] : null;
  if (!tab || typeof tab.id !== "number" || isRestrictedUrl(tab.url, { incognito: Boolean(tab.incognito) })) {
    return { triggered: false, reason: "restricted" };
  }

  const ok = await triggerSelectionLookupOnTab(tab);
  return { triggered: ok };
}

/**
 * Handle context menu dictionary lookup & AI translation.
 */
export async function handleContextMenuLookup(info, tab) {
  const menuItemId = info?.menuItemId;
  if ((menuItemId !== CONTEXT_MENU_ID && menuItemId !== CONTEXT_MENU_TRANSLATE_ID) || !info?.selectionText) {
    return;
  }
  const text = info.selectionText.trim();
  if (!text) return;

  if (menuItemId === CONTEXT_MENU_TRANSLATE_ID) {
    await triggerSelectionTranslateOnTab(tab, text);
    return;
  }

  if (tab && typeof tab.id === "number" && !isRestrictedUrl(tab.url, { incognito: Boolean(tab.incognito) })) {
    const ok = await triggerSelectionLookupOnTab(tab, text);
    if (ok) return;
  }

  await handleTriggerOverlay(tab, {
    initialQuery: `dict ${text}`,
    triggerSource: "contextMenu"
  });
}

/**
 * Trigger or toggle the floating To-Do drawer on the given (or active) tab.
 */
export async function triggerTodoDrawerOnTab(targetTab = null, messageType = TODO_MESSAGE_TYPES.TOGGLE_DRAWER) {
  if (typeof chrome === "undefined") {
    return { triggered: false, reason: "no-chrome-api" };
  }

  let tab = targetTab;
  if ((!tab || typeof tab.id !== "number") && typeof chrome.tabs?.query === "function") {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
    tab = Array.isArray(tabs) ? tabs[0] : null;
  }

  if (!tab || typeof tab.id !== "number" || tab.id < 0 || !tab.url || isRestrictedUrl(tab.url, { incognito: Boolean(tab.incognito) })) {
    return { triggered: false, reason: "restricted" };
  }

  try {
    const res = await chrome.tabs.sendMessage(tab.id, { type: messageType });
    if (res?.success) {
      return { triggered: true };
    }
  } catch {
    // Content script not yet loaded; inject on normal web pages
  }

  if (isBookmarkOrganizerUrl(tab.url, { incognito: Boolean(tab.incognito) }) || !chrome.scripting?.executeScript) {
    return { triggered: false, reason: "unavailable" };
  }

  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["src/content/todo-drawer.js"]
    });
    const retryRes = await chrome.tabs.sendMessage(tab.id, { type: messageType });
    return { triggered: Boolean(retryRes?.success) };
  } catch {
    return { triggered: false, reason: "inject-failed" };
  }
}

/**
 * Injected into the page's MAIN world to toggle copy/selection/context-menu unlocking.
 * Must remain completely self-contained (serialized by chrome.scripting.executeScript).
 */
export function unlockPageCopyInMainWorld() {
  const STATE_KEY = "__POWERLESS_TOY_UNLOCK_COPY__";
  const STYLE_ID = "powerless-toy-unlock-copy-style";
  const BLOCKED_EVENTS = ["copy", "cut", "selectstart", "contextmenu", "dragstart"];
  const INLINE_HANDLERS = ["oncopy", "oncut", "onselectstart", "oncontextmenu", "ondragstart"];

  const existing = window[STATE_KEY];
  if (existing && typeof existing.disable === "function") {
    existing.disable();
    return { unlocked: false };
  }

  const styleEl = document.createElement("style");
  styleEl.id = STYLE_ID;
  styleEl.textContent =
    "*, *::before, *::after { user-select: text !important; -webkit-user-select: text !important; }";
  (document.head || document.documentElement).appendChild(styleEl);

  const allowEvent = (e) => {
    e.stopPropagation();
  };

  for (const evtName of BLOCKED_EVENTS) {
    window.addEventListener(evtName, allowEvent, true);
    document.addEventListener(evtName, allowEvent, true);
  }

  const targets = [window, document, document.documentElement, document.body].filter(Boolean);
  for (const target of targets) {
    for (const prop of INLINE_HANDLERS) {
      try {
        if (target[prop] != null) target[prop] = null;
      } catch {}
    }
  }

  window[STATE_KEY] = {
    disable() {
      for (const evtName of BLOCKED_EVENTS) {
        window.removeEventListener(evtName, allowEvent, true);
        document.removeEventListener(evtName, allowEvent, true);
      }
      const el = document.getElementById(STYLE_ID);
      if (el) el.remove();
      delete window[STATE_KEY];
    }
  };

  return { unlocked: true };
}

export async function toggleUnlockCopyOnTab(tabId = null) {
  if (typeof chrome === "undefined" || !chrome.scripting?.executeScript) {
    return { success: false, error: "Scripting API unavailable" };
  }
  let targetTabId = tabId;
  let targetUrl = "";
  let targetIncognito = false;
  if (typeof targetTabId !== "number" || targetTabId < 0) {
    const tabs = await chrome.tabs?.query?.({ active: true, currentWindow: true }).catch(() => []);
    const activeTab = Array.isArray(tabs) ? tabs[0] : null;
    if (!activeTab || typeof activeTab.id !== "number") {
      return { success: false, error: "No active tab" };
    }
    targetTabId = activeTab.id;
    targetUrl = activeTab.url || "";
    targetIncognito = Boolean(activeTab.incognito);
  } else if (typeof chrome.tabs?.get === "function") {
    const tab = await chrome.tabs.get(targetTabId).catch(() => null);
    targetUrl = tab?.url || "";
    targetIncognito = Boolean(tab?.incognito);
  }

  if (targetUrl && isRestrictedUrl(targetUrl, { incognito: targetIncognito })) {
    return { success: false, error: "Cannot unlock copy on restricted browser pages" };
  }

  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: targetTabId },
      world: "MAIN",
      func: unlockPageCopyInMainWorld
    });
    const res = results?.[0]?.result;
    return { success: true, unlocked: Boolean(res?.unlocked) };
  } catch (err) {
    return { success: false, error: err.message };
  }
}

export async function handleToggleTodoDrawerCommand() {
  return await triggerTodoDrawerOnTab(null, TODO_MESSAGE_TYPES.TOGGLE_DRAWER);
}

// Shortcut listener (Commands API)
if (typeof chrome !== "undefined" && chrome.commands?.onCommand) {
  chrome.commands.onCommand.addListener((command) => {
    if (command === "open-bookmark-search") {
      handleTriggerOverlay(null, { triggerSource: "shortcut" }).catch((err) => {
        console.warn("[Bookmark Organizer] Error in shortcut handler:", err);
      });
    } else if (command === "lookup-selection") {
      handleLookupSelectionCommand().catch((err) => {
        console.warn("[Bookmark Organizer] Error in lookup-selection handler:", err);
      });
    } else if (command === "toggle-todo-drawer") {
      handleToggleTodoDrawerCommand().catch((err) => {
        console.warn("[Bookmark Organizer] Error in toggle-todo-drawer handler:", err);
      });
    }
  });
}

// Action icon click listener (when default_popup is omitted)
if (typeof chrome !== "undefined" && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener((tab) => {
    handleTriggerOverlay(tab, { triggerSource: "action" }).catch((err) => {
      console.warn("[Bookmark Organizer] Error in action handler:", err);
    });
  });
}

// Context Menu listener
if (typeof chrome !== "undefined" && chrome.contextMenus?.onClicked) {
  chrome.contextMenus.onClicked.addListener((info, tab) => {
    handleContextMenuLookup(info, tab).catch((err) => {
      console.warn("[Bookmark Organizer] Error in context menu handler:", err);
    });
  });
}

// Internal messaging
if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== "object") return;

    if (message.type === "GET_OVERLAY_DATA") {
      (async () => {
        try {
          const data = await loadWorkbenchData();
          const linkMetricsMap = await getLinkMetricsMap();
          const groupMetricsMap = await getGroupMetricsMap();
          const storageRes = await chrome.storage.local.get("powerless_toy_lang").catch(() => ({}));
          const lang = storageRes?.powerless_toy_lang || "en";
          const shortcutStatus = await getShortcutBindingStatus();
          const dictSettings = await getDictSettings();

          sendResponse({
            success: true,
            data,
            linkMetrics: Array.from(linkMetricsMap.entries()),
            groupMetrics: Array.from(groupMetricsMap.entries()),
            lang,
            shortcutStatus,
            dictSettings
          });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === "SAVE_CAPTURED_LINK") {
      (async () => {
        try {
          const data = await loadWorkbenchData();
          let resolvedGroupId = message.groupId;
          let createdGroup = null;
          let createdCategory = null;
          let isTemp = false;
          let expiresAt = null;

          if (message.isTemp) {
            const stashRes = await ensureTempStashCategoryAndGroup(data);
            resolvedGroupId = TEMP_STASH_GROUP_ID;
            createdCategory = stashRes.createdCategory || null;
            createdGroup = stashRes.createdGroup || null;
            isTemp = true;
            const hasExplicitTtl =
              message.ttlDays !== undefined &&
              message.ttlDays !== null &&
              message.ttlDays !== "" &&
              Number.isFinite(Number(message.ttlDays));
            const ttlDays = hasExplicitTtl
              ? Math.min(365, Math.max(1, Math.round(Number(message.ttlDays))))
              : DEFAULT_TEMP_TTL_DAYS;
            expiresAt = Date.now() + ttlDays * 86400000;
          } else {
            const hasValidGroupId =
              Boolean(resolvedGroupId) &&
              Array.isArray(data.groups) &&
              data.groups.some((g) => g && g.id === resolvedGroupId);

            if (!hasValidGroupId) {
              const trimmedGroupName = String(message.groupName || "").trim();
              if (!trimmedGroupName) {
                throw new Error("Group ID or Group Name is required");
              }
              const targetCategoryId =
                message.categoryId || data.activeCategoryId || data.categories?.[0]?.id;
              if (!targetCategoryId) {
                throw new Error("No target workspace category available");
              }

              const existingGroup = findGroupByNameInCategory(
                data,
                targetCategoryId,
                trimmedGroupName
              );
              if (existingGroup) {
                resolvedGroupId = existingGroup.id;
              } else {
                createdGroup = await addGroup(data, targetCategoryId, trimmedGroupName);
                resolvedGroupId = createdGroup.id;
              }
            }
          }

          const newLink = await addLink(data, resolvedGroupId, {
            name: message.name,
            url: message.url,
            badge: message.badge || "",
            isTemp,
            expiresAt
          });
          if (sender?.tab?.id != null) {
            await updateTabBookmarkIcon(sender.tab.id, sender.tab).catch(() => {});
          } else {
            await refreshActiveTabBookmarkIcon().catch(() => {});
          }
          sendResponse({
            success: true,
            link: newLink,
            groupId: resolvedGroupId,
            createdGroup,
            ...(createdCategory ? { createdCategory } : {})
          });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === "CHECK_SHORTCUT_STATUS") {
      (async () => {
        const status = await getShortcutBindingStatus();
        sendResponse(status);
      })();
      return true;
    }

    if (message.type === "UNLOCK_PAGE_COPY") {
      (async () => {
        const res = await toggleUnlockCopyOnTab(sender?.tab?.id ?? null);
        sendResponse(res);
      })();
      return true;
    }

    if (message.type === "OPEN_SHORTCUTS_SETTINGS") {
      const extBaseUrl = typeof chrome.runtime?.getURL === "function" ? chrome.runtime.getURL("") : "";
      if (extBaseUrl.startsWith("moz-extension://")) {
        sendResponse({
          success: false,
          isFirefox: true,
          hint: "Open about:addons → Gear icon → Manage Extension Shortcuts"
        });
        return;
      }
      chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
      sendResponse({ success: true });
      return;
    }

    if (message.type === "OPEN_URL" || message.type === "OPEN_URL_IN_NEW_TAB") {
      const createOpts = { url: message.url };
      if (sender?.tab?.windowId != null) {
        createOpts.windowId = sender.tab.windowId;
      }
      if (message.type === "OPEN_URL_IN_NEW_TAB") {
        if (typeof message.active === "boolean") {
          createOpts.active = message.active;
        }
        chrome.tabs.create(createOpts);
      } else if (message.inBackground) {
        createOpts.active = false;
        chrome.tabs.create(createOpts);
      } else if (sender?.tab?.id != null) {
        chrome.tabs.update(sender.tab.id, { url: message.url });
      } else {
        chrome.tabs.create(createOpts);
      }
      sendResponse({ success: true });
      return;
    }

    if (message.type === "OPEN_WORKBENCH") {
      (async () => {
        try {
          const isIncognito = Boolean(sender?.tab?.incognito);
          const targetUrl = chrome.runtime.getURL(`src/newtab/index.html${message.hash || ""}`);
          const existingTab = await findExistingWorkbenchTab({ incognito: isIncognito });
          if (existingTab && existingTab.id != null) {
            if (existingTab.windowId != null && chrome.windows?.update) {
              await chrome.windows.update(existingTab.windowId, { focused: true }).catch(() => {});
            }
            if (typeof chrome.tabs?.update === "function") {
              const updateOpts = { active: true };
              if (message.hash) {
                updateOpts.url = targetUrl;
              }
              await chrome.tabs.update(existingTab.id, updateOpts);
            }
          } else {
            const createOpts = { url: targetUrl };
            if (sender?.tab?.windowId != null) {
              createOpts.windowId = sender.tab.windowId;
            }
            await chrome.tabs.create(createOpts);
          }
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    // --- Dictionary Endpoints ---
    if (message.type === DICT_MESSAGE_TYPES.SEARCH) {
      (async () => {
        try {
          const res = await searchDictionary(message.query, message.options);
          sendResponse({ success: true, ...res });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.GET_SETTINGS) {
      (async () => {
        try {
          const settings = await getDictSettings();
          sendResponse({ success: true, settings });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.SAVE_SETTINGS) {
      (async () => {
        try {
          const updated = await saveDictSettings(message.settings);
          await updateContextMenuState();
          sendResponse({ success: true, settings: updated });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.GET_AI_KEY) {
      (async () => {
        try {
          const key = await getAiApiKey();
          sendResponse({ success: true, hasKey: Boolean(key) });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.SAVE_AI_KEY) {
      (async () => {
        try {
          await saveAiApiKey(message.key);
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.GET_PACK_STATUS) {
      (async () => {
        try {
          const packs = await getInstalledPacks();
          sendResponse({ success: true, packs });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.INSTALL_PACK) {
      (async () => {
        try {
          const packId = message.packId;
          const manifestUrl = chrome.runtime.getURL("src/dict/packs/manifest.json");
          const manifestRes = await fetch(manifestUrl);
          if (!manifestRes.ok) throw new Error("Could not load dictionary manifest");
          const manifest = await manifestRes.json();
          const packMeta = manifest.packs?.[packId];
          if (!packMeta) throw new Error(`Pack ${packId} not found in manifest`);

          await installPackFromChunks(packMeta, async (chunkFile) => {
            const chunkUrl = chrome.runtime.getURL(`src/dict/packs/${chunkFile}`);
            const res = await fetch(chunkUrl);
            if (!res.ok) throw new Error(`Could not load chunk file: ${chunkFile}`);
            return await res.text();
          });

          const settings = await getDictSettings();
          await saveDictSettings({
            installedPacks: { ...settings.installedPacks, [packId]: true }
          });
          sendResponse({ success: true, packId });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.UNINSTALL_PACK) {
      (async () => {
        try {
          const packId = message.packId;
          await uninstallPack(packId);
          const settings = await getDictSettings();
          await saveDictSettings({
            installedPacks: { ...settings.installedPacks, [packId]: false }
          });
          sendResponse({ success: true, packId });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.AI_EXPLAIN) {
      (async () => {
        try {
          const result = await explainWithAi(message.params);
          sendResponse({ success: true, result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.LIST_AI_MODELS) {
      (async () => {
        try {
          const result = await listAiModels({
            provider: message.provider,
            apiKey: message.apiKey
          });
          sendResponse({ success: true, result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.GET_CACHED_AI_MODELS) {
      (async () => {
        try {
          const models = await getCachedAiModels(message.provider || null);
          sendResponse({ success: true, models });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.VERIFY_AI_MODELS) {
      (async () => {
        try {
          const result = await verifyAiModels({
            provider: message.provider,
            apiKey: message.apiKey,
            maxCandidates: message.maxCandidates
          });
          sendResponse({ success: true, result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.TRANSLATE) {
      (async () => {
        try {
          const result = await translateWithAi(message.params);
          sendResponse({ success: true, result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.TTS_LIST_VOICES) {
      (async () => {
        try {
          const result = await fetchTtsVoices(message.serverUrl);
          sendResponse({ success: true, ...result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.TTS_SPEAK) {
      (async () => {
        try {
          const result = await synthesizeTtsAudio(message.params || {});
          sendResponse({ success: true, result });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.CLEAR_CACHE) {
      (async () => {
        try {
          await clearAiCache();
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === DICT_MESSAGE_TYPES.CLEAR_HISTORY) {
      (async () => {
        try {
          await clearHistory();
          sendResponse({ success: true });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    // --- To-Do Drawer Endpoints (Isolated chrome.storage.local) ---
    if (message.type === TODO_MESSAGE_TYPES.LOAD) {
      (async () => {
        try {
          const todos = await loadTodos();
          sendResponse({ success: true, todos });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.ADD) {
      (async () => {
        try {
          const item = await addTodo(
            message.item || {
              text: message.text,
              focus: message.focus,
              sourceUrl: message.sourceUrl,
              sourceTitle: message.sourceTitle
            }
          );
          if (!item) {
            sendResponse({ success: false, error: "Task text is required" });
            return;
          }
          const todos = await loadTodos();
          sendResponse({ success: true, item, todos });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.TOGGLE) {
      (async () => {
        try {
          const item = await toggleTodo(message.id);
          sendResponse({ success: Boolean(item), item });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.TOGGLE_FOCUS) {
      (async () => {
        try {
          const item = await toggleFocusTodo(message.id);
          sendResponse({ success: Boolean(item), item });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.UPDATE_TEXT) {
      (async () => {
        try {
          const item = await updateTodoText(message.id, message.text);
          sendResponse({ success: Boolean(item), item });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.DELETE) {
      (async () => {
        try {
          const deleted = await deleteTodo(message.id);
          sendResponse({ success: deleted, deleted });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.CLEAR_COMPLETED) {
      (async () => {
        try {
          const res = await clearCompletedTodos();
          sendResponse({ success: true, ...res });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.GET_SETTINGS) {
      (async () => {
        try {
          const settings = await loadTodoSettings();
          sendResponse({ success: true, settings });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.SAVE_SETTINGS) {
      (async () => {
        try {
          const settings = await saveTodoSettings(message.settings);
          sendResponse({ success: true, settings });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.START_TIMER) {
      (async () => {
        try {
          const timer = await startTodoTimer({
            durationMin: message.durationMin,
            taskId: message.taskId,
            taskText: message.taskText,
            soundEnabled: message.soundEnabled
          });
          sendResponse({ success: true, timer });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (message.type === TODO_MESSAGE_TYPES.NOTE_APPEND) {
      (async () => {
        try {
          const scratchpad = await appendScratchpadNote(message.text);
          sendResponse({ success: Boolean(scratchpad), scratchpad });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }

    if (
      message.type === TODO_MESSAGE_TYPES.OPEN_DRAWER ||
      message.type === TODO_MESSAGE_TYPES.OPEN_NOTES ||
      message.type === TODO_MESSAGE_TYPES.TOGGLE_DRAWER
    ) {
      (async () => {
        try {
          const res = await triggerTodoDrawerOnTab(sender?.tab || null, message.type);
          sendResponse({ success: Boolean(res?.triggered), ...res });
        } catch (err) {
          sendResponse({ success: false, error: err.message });
        }
      })();
      return true;
    }
  });
}
