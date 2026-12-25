/**
 * Main Application Orchestrator for Bookmark Organizer
 * Follows Quiet Workbench UI/UX specifications and DEC product decisions.
 * Implements:
 * - Persistent keyboard focus on category switching (P1 fix)
 * - Cross-tab synchronization via BroadcastChannel announcements of IndexedDB writes
 * - Safe DOM creation without unsafe innerHTML interpolation (P2 fix)
 * - Optimistic concurrency control via entity revisions (expectedRevision)
 * - JSON Import with Preview, Conflict Resolution, Snapshot, and Undo
 * - Full External JSON Backup Export
 */

import {
  loadWorkbenchData,
  setActiveCategory,
  addCategory,
  renameCategory,
  deleteCategory,
  addGroup,
  renameGroup,
  deleteGroup,
  addLink,
  editLink,
  moveLink,
  deleteLink,
  pinLink,
  unpinLink,
  togglePinLink,
  reorderPinnedLinks,
  getPinnedLinks,
  isValidUrl,
  subscribeStorageChanges,
  reorderGroups,
  recordGroupClick,
  getGroupMetricsMap,
  recordLinkClick,
  getLinkMetricsMap,
  rawRead,
  rawWrite,
  TEMP_STASH_CATEGORY_ID,
  TEMP_STASH_GROUP_ID,
  ensureTempStashCategoryAndGroup,
  isLinkExpired,
  getLinkRemainingDays,
  cleanExpiredTempLinks
} from "./storage.js";

import {
  generateImportPreview,
  executeImport,
  previewUndoImport,
  undoImport,
  previewSnapshotRestore,
  restoreSnapshot,
  exportBackup,
  getBackupFilename,
  generateSelectiveBackupJson,
  generateNetscapeBookmarkHtml,
  getSelectiveBackupFilename
} from "./import-export.js";

import {
  isNetscapeBookmarkHtml,
  parseNetscapeBookmarkHtml,
  convertBookmarkTreeNodes,
  detectCurrentBrowser,
  flattenHtmlBookmarks,
  buildImportJsonFromFlattened
} from "./html-import.js";

import {
  initTheme,
  setThemeMode,
  getThemeMode,
  getResolvedTheme,
  getLightTheme,
  setLightTheme,
  getDarkTheme,
  setDarkTheme,
  getAutoInfo,
  onThemeChange
} from "./theme.js";

import { handleCategoryKeydown, handleModalKeydown } from "./keyboard.js";
import { DEFAULT_BADGES, GROUP_LAYOUT_KEY, DEFAULT_GROUP_LAYOUT } from "./constants.js";
import { t, getLanguage, setLanguage } from "./i18n.js";
import { SVG_ICONS, renderSvgIcon } from "./icons.js";
import {
  getDictSettings,
  saveDictSettings,
  getAiApiKeyStatus,
  saveAiApiKey,
  searchDictionary,
  explainWithAi,
  listAiModels,
  verifyAiModels,
  getCachedAiModels,
  filterModelsByTier,
  normalizeTtsEndpoint,
  fetchTtsVoices,
  synthesizeTtsAudio,
  installPack,
  installPackFromChunks,
  uninstallPack,
  getInstalledPacks,
  clearAiCache,
  clearHistory
} from "../dict/dict-service.js";
import { initBackgroundUI, updateBackgroundUI, openBgSettingsModal } from "./background-ui.js";
import { getBgConfig, saveBgConfig } from "./background-service.js";
import {
  loadTodoSettings,
  saveTodoSettings,
  loadTodoTimer,
  saveTodoTimer,
  resetTodoTimer
} from "../todo/todo-store.js";
import {
  searchBookmarks,
  appendHighlightedText,
  evaluateSearchShortcut,
  getPlatformSearchShortcutLabel,
  ENV_FILTER_ORDER,
  getNextEnvFilter,
  matchesEnvFilter,
  evaluateEnvFilterShortcut
} from "./search.js";

const FEATURE_ICONS = {
  pin: `<svg class="ui-icon ui-icon-compact" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <line x1="12" y1="17" x2="12" y2="22"></line>
    <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path>
  </svg>`,
  pinFilled: `<svg class="ui-icon ui-icon-compact" width="14" height="14" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <line x1="12" y1="17" x2="12" y2="22"></line>
    <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"></path>
  </svg>`,
  search: `<svg class="ui-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
    <circle cx="11" cy="11" r="8"></circle>
    <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
  </svg>`
};

// Application State
let state = {
  data: null,
  isManageMode: false,
  activeModal: null,
  lastImportJobId: null,
  expandedLinks: new Map(), // groupId -> linkId (VIEW-LINK-001)
  isPinnedExpanded: false,
  isSearchOpen: false,
  isUnifiedSettingsOpen: false,
  activeSettingsTab: "general",
  settingsTriggerElement: null,
  searchQuery: "",
  searchSelectedIndex: 0,
  searchResults: [],
  searchTriggerElement: null,
  envFilter: "ALL",
  showHiddenBookmarks: false,
  groupLayout: DEFAULT_GROUP_LAYOUT,
  get activeCategoryId() {
    return this.data?.activeCategoryId || null;
  },
  set activeCategoryId(val) {
    if (this.data && val) {
      this.data.activeCategoryId = val;
    }
  }
};

// DOM References
const el = (id) => (typeof document !== "undefined" && document.getElementById ? document.getElementById(id) : null);
const elements = {
  get brandTitle() { return el("appBrandTitle"); },
  get tagline() { return el("appTagline"); },
  get categoryTabs() { return el("categoryTabs"); },
  get categoryTabsScroller() { return el("categoryTabsScroller"); },
  get categoryScrollLeftBtn() { return el("categoryScrollLeftBtn"); },
  get categoryScrollRightBtn() { return el("categoryScrollRightBtn"); },
  get addCategoryBtn() { return el("addCategoryBtn"); },
  get activeCatTitle() { return el("activeCatTitle"); },
  get catStatsLabel() { return el("catStatsLabel"); },
  get catAdminButtons() { return el("catAdminButtons"); },
  get renameCatBtn() { return el("renameCatBtn"); },
  get deleteCatBtn() { return el("deleteCatBtn"); },
  get cleanExpiredBtn() { return el("cleanExpiredBtn"); },
  get cleanExpiredBtnText() { return el("cleanExpiredBtnText"); },
  get workbenchToast() { return el("workbenchToast"); },
  get addGroupBtn() { return el("addGroupBtn"); },
  get groupGrid() { return el("groupGrid"); },
  get categoryEmptyState() { return el("categoryEmptyState"); },
  get emptyCatTitle() { return el("emptyCatTitle"); },
  get emptyCatLead() { return el("emptyCatLead"); },
  get createFirstGroupBtn() { return el("createFirstGroupBtn"); },
  get toggleManageBtn() { return el("toggleManageBtn"); },
  get manageIndicator() { return el("manageIndicator"); },
  get manageBtnText() { return el("manageBtnText"); },
  get langToggleBtn() { return el("langToggleBtn"); },
  get currentLangLabel() { return el("currentLangLabel"); },
  get themeToggleBtn() { return el("themeToggleBtn"); },
  get themeBtnIcon() { return el("themeBtnIcon"); },
  get themeBtnText() { return el("themeBtnText"); },
  get errorBanner() { return el("errorBanner"); },
  get errorTitle() { return el("errorTitle"); },
  get errorDesc() { return el("errorDesc"); },
  get retryLoadBtn() { return el("retryLoadBtn"); },
  get modalContainer() { return el("modalContainer"); },

  // Consolidated Actions & More Menu (UI-ACTION-001)
  get openSettingsBtn() { return el("openSettingsBtn"); },
  get openSettingsBtnIcon() { return el("openSettingsBtnIcon"); },
  get moreMenuWrapper() { return el("moreMenuWrapper"); },
  get moreMenuBtn() { return el("moreMenuBtn"); },
  get moreMenuIcon() { return el("moreMenuIcon"); },
  get moreMenuDropdown() { return el("moreMenuDropdown"); },
  get menuSectionContent() { return el("menuSectionContent"); },
  get menuSectionData() { return el("menuSectionData"); },
  get shortcutsBtn() { return el("shortcutsBtn"); },
  get shortcutsBtnIcon() { return el("shortcutsBtnIcon"); },
  get shortcutsBtnText() { return el("shortcutsBtnText"); },
  get todoDrawerBtn() { return el("todoDrawerBtn"); },
  get todoDrawerBtnIcon() { return el("todoDrawerBtnIcon"); },
  get todoDrawerBtnText() { return el("todoDrawerBtnText"); },
  get notesDrawerBtn() { return el("notesDrawerBtn"); },
  get notesDrawerBtnIcon() { return el("notesDrawerBtnIcon"); },
  get notesDrawerBtnText() { return el("notesDrawerBtnText"); },
  get dictSettingsBtn() { return el("dictSettingsBtn"); },
  get dictSettingsBtnIcon() { return el("dictSettingsBtnIcon"); },
  get dictSettingsBtnText() { return el("dictSettingsBtnText"); },

  // Unified Settings Center Elements
  get unifiedSettingsBackdrop() { return el("unifiedSettingsBackdrop"); },
  get unifiedSettingsDialog() { return el("unifiedSettingsDialog"); },
  get unifiedSettingsTitle() { return el("unifiedSettingsTitle"); },
  get unifiedSettingsHeaderIcon() { return el("unifiedSettingsHeaderIcon"); },
  get unifiedSettingsCloseBtn() { return el("unifiedSettingsCloseBtn"); },
  get unifiedSettingsDoneBtn() { return el("unifiedSettingsDoneBtn"); },
  get unifiedSettingsTabs() { return el("unifiedSettingsTabs"); },
  get unifiedSettingsContent() { return el("unifiedSettingsContent"); },
  get settingsSectionLanguageTitle() { return el("settingsSectionLanguageTitle"); },
  get settingsLanguageLabel() { return el("settingsLanguageLabel"); },
  get settingsLanguageDesc() { return el("settingsLanguageDesc"); },
  get settingsLangControl() { return el("settingsLangControl"); },
  get settingsLangEnBtn() { return el("settingsLangEnBtn"); },
  get settingsLangJaBtn() { return el("settingsLangJaBtn"); },
  get settingsSectionAppearanceTitle() { return el("settingsSectionAppearanceTitle"); },
  get settingsThemeModeLabel() { return el("settingsThemeModeLabel"); },
  get settingsThemeModeDesc() { return el("settingsThemeModeDesc"); },
  get settingsThemeModeControl() { return el("settingsThemeModeControl"); },
  get settingsThemeSystemBtn() { return el("settingsThemeSystemBtn"); },
  get settingsThemeLightBtn() { return el("settingsThemeLightBtn"); },
  get settingsThemeDarkBtn() { return el("settingsThemeDarkBtn"); },
  get settingsThemeAutoBtn() { return el("settingsThemeAutoBtn"); },
  get settingsThemeAutoStatus() { return el("settingsThemeAutoStatus"); },
  get settingsLightThemeTitle() { return el("settingsLightThemeTitle"); },
  get settingsLightThemeHint() { return el("settingsLightThemeHint"); },
  get settingsLightThemeGrid() { return el("settingsLightThemeGrid"); },
  get settingsDarkThemeTitle() { return el("settingsDarkThemeTitle"); },
  get settingsDarkThemeHint() { return el("settingsDarkThemeHint"); },
  get settingsDarkThemeGrid() { return el("settingsDarkThemeGrid"); },
  get settingsGroupLayoutLabel() { return el("settingsGroupLayoutLabel"); },
  get settingsGroupLayoutDesc() { return el("settingsGroupLayoutDesc"); },
  get settingsGroupLayoutControl() { return el("settingsGroupLayoutControl"); },
  get settingsLayoutGridBtn() { return el("settingsLayoutGridBtn"); },
  get settingsLayoutRowsBtn() { return el("settingsLayoutRowsBtn"); },
  get settingsSectionBackgroundTitle() { return el("settingsSectionBackgroundTitle"); },
  get settingsBgEnabledToggle() { return el("settingsBgEnabledToggle"); },
  get settingsBgEnableLabel() { return el("settingsBgEnableLabel"); },
  get settingsBgEnableDesc() { return el("settingsBgEnableDesc"); },
  get settingsOpenBgPickerBtn() { return el("settingsOpenBgPickerBtn"); },
  get settingsOpenBgPickerIcon() { return el("settingsOpenBgPickerIcon"); },
  get settingsOpenBgPickerText() { return el("settingsOpenBgPickerText"); },
  get settingsTodoBehaviorHeader() { return el("settingsTodoBehaviorHeader"); },
  get settingsTodoHoverOpenLabel() { return el("settingsTodoHoverOpenLabel"); },
  get settingsTodoHoverOpenDesc() { return el("settingsTodoHoverOpenDesc"); },
  get settingsTodoHoverOpenToggle() { return el("settingsTodoHoverOpenToggle"); },
  get settingsTodoEdgeLabel() { return el("settingsTodoEdgeLabel"); },
  get settingsTodoEdgeDesc() { return el("settingsTodoEdgeDesc"); },
  get settingsTodoEdgeControl() { return el("settingsTodoEdgeControl"); },
  get settingsTodoEdgeTopBtn() { return el("settingsTodoEdgeTopBtn"); },
  get settingsTodoEdgeBottomBtn() { return el("settingsTodoEdgeBottomBtn"); },
  get settingsTodoEdgeLeftBtn() { return el("settingsTodoEdgeLeftBtn"); },
  get settingsTodoEdgeRightBtn() { return el("settingsTodoEdgeRightBtn"); },
  get settingsTodoPinnedLabel() { return el("settingsTodoPinnedLabel"); },
  get settingsTodoPinnedDesc() { return el("settingsTodoPinnedDesc"); },
  get settingsTodoPinnedToggle() { return el("settingsTodoPinnedToggle"); },
  get settingsTodoFocusHeader() { return el("settingsTodoFocusHeader"); },
  get settingsTodoSoundLabel() { return el("settingsTodoSoundLabel"); },
  get settingsTodoSoundDesc() { return el("settingsTodoSoundDesc"); },
  get settingsTodoSoundToggle() { return el("settingsTodoSoundToggle"); },
  get settingsTodoDurationLabel() { return el("settingsTodoDurationLabel"); },
  get settingsTodoDurationDesc() { return el("settingsTodoDurationDesc"); },
  get settingsTodoDurationControl() { return el("settingsTodoDurationControl"); },
  get settingsTodoHiddenSitesHeader() { return el("settingsTodoHiddenSitesHeader"); },
  get settingsTodoHiddenSitesDesc() { return el("settingsTodoHiddenSitesDesc"); },
  get settingsTodoDisabledHostsList() { return el("settingsTodoDisabledHostsList"); },
  get settingsOpenTodoDrawerBtn() { return el("settingsOpenTodoDrawerBtn"); },
  get settingsOpenTodoDrawerIcon() { return el("settingsOpenTodoDrawerIcon"); },
  get settingsOpenTodoDrawerText() { return el("settingsOpenTodoDrawerText"); },
  get settingsSystemDataHeader() { return el("settingsSystemDataHeader"); },
  get settingsSystemDataDesc() { return el("settingsSystemDataDesc"); },
  get settingsImportBtn() { return el("settingsImportBtn"); },
  get settingsImportBtnIcon() { return el("settingsImportBtnIcon"); },
  get settingsImportBtnText() { return el("settingsImportBtnText"); },
  get settingsExportBtn() { return el("settingsExportBtn"); },
  get settingsExportBtnIcon() { return el("settingsExportBtnIcon"); },
  get settingsExportBtnText() { return el("settingsExportBtnText"); },
  get settingsSystemShortcutsHeader() { return el("settingsSystemShortcutsHeader"); },
  get settingsSystemShortcutsDesc() { return el("settingsSystemShortcutsDesc"); },
  get settingsShortcutStatusText() { return el("settingsShortcutStatusText"); },
  get settingsShortcutSearchLabel() { return el("settingsShortcutSearchLabel"); },
  get settingsShortcutPaletteLabel() { return el("settingsShortcutPaletteLabel"); },
  get settingsShortcutDictLabel() { return el("settingsShortcutDictLabel"); },
  get settingsShortcutTodoLabel() { return el("settingsShortcutTodoLabel"); },
  get settingsShortcutEnvLabel() { return el("settingsShortcutEnvLabel"); },
  get settingsConfigureShortcutsBtn() { return el("settingsConfigureShortcutsBtn"); },
  get settingsShortcutFirefoxHint() { return el("settingsShortcutFirefoxHint"); },
  get settingsSystemAboutHeader() { return el("settingsSystemAboutHeader"); },
  get settingsAboutAppName() { return el("settingsAboutAppName"); },
  get settingsAboutVersionLabel() { return el("settingsAboutVersionLabel"); },
  get settingsAboutVersionVal() { return el("settingsAboutVersionVal"); },
  get settingsAboutBuildLabel() { return el("settingsAboutBuildLabel"); },
  get settingsAboutBuildVal() { return el("settingsAboutBuildVal"); },
  get settingsAboutDictDbLabel() { return el("settingsAboutDictDbLabel"); },
  get settingsAboutDictManifestLabel() { return el("settingsAboutDictManifestLabel"); },

  get dictModalBackdrop() { return el("unifiedSettingsBackdrop") || el("dictModalBackdrop"); },
  get dictModalCloseBtn() { return el("unifiedSettingsCloseBtn") || el("dictModalCloseBtn"); },
  get dictModalDoneBtn() { return el("unifiedSettingsDoneBtn") || el("dictModalDoneBtn"); },
  get dictModalTitle() { return el("dictModalTitle"); },
  get dictMasterEnableLabel() { return el("dictMasterEnableLabel"); },
  get dictMasterDesc() { return el("dictMasterDesc"); },
  get dictMasterToggle() { return el("dictMasterToggle"); },
  get dictPacksHeader() { return el("dictPacksHeader"); },
  get dictPackJaTitle() { return el("dictPackJaTitle"); },
  get dictPackJaDetails() { return el("dictPackJaDetails"); },
  get dictPackJaStatus() { return el("dictPackJaStatus"); },
  get dictPackJaProgress() { return el("dictPackJaProgress"); },
  get dictPackJaProgressFill() { return el("dictPackJaProgressFill"); },
  get dictPackJaProgressText() { return el("dictPackJaProgressText"); },
  get dictInstallJaBtn() { return el("dictInstallJaBtn"); },
  get dictUninstallJaBtn() { return el("dictUninstallJaBtn"); },
  get dictPackEnTitle() { return el("dictPackEnTitle"); },
  get dictPackEnDetails() { return el("dictPackEnDetails"); },
  get dictPackEnStatus() { return el("dictPackEnStatus"); },
  get dictPackEnProgress() { return el("dictPackEnProgress"); },
  get dictPackEnProgressFill() { return el("dictPackEnProgressFill"); },
  get dictPackEnProgressText() { return el("dictPackEnProgressText"); },
  get dictInstallEnBtn() { return el("dictInstallEnBtn"); },
  get dictUninstallEnBtn() { return el("dictUninstallEnBtn"); },
  get dictDefaultLangLabel() { return el("dictDefaultLangLabel"); },
  get dictDefaultLangAutoOpt() { return el("dictDefaultLangAutoOpt"); },
  get dictDefaultLangJaOpt() { return el("dictDefaultLangJaOpt"); },
  get dictDefaultLangEnOpt() { return el("dictDefaultLangEnOpt"); },
  get dictDefaultLangSelect() { return el("dictDefaultLangSelect"); },
  get dictContextMenuToggle() { return el("dictContextMenuToggle"); },
  get dictTooltipToggle() { return el("dictTooltipToggle"); },
  get dictSelectionShortcutToggle() { return el("dictSelectionShortcutToggle"); },
  get dictLookupPrefsHeader() { return el("dictLookupPrefsHeader"); },
  get dictContextMenuToggleLabel() { return el("dictContextMenuToggleLabel"); },
  get dictContextMenuDesc() { return el("dictContextMenuDesc"); },
  get dictTooltipToggleLabel() { return el("dictTooltipToggleLabel"); },
  get dictTooltipDesc() { return el("dictTooltipDesc"); },
  get dictSelectionShortcutToggleLabel() { return el("dictSelectionShortcutToggleLabel"); },
  get dictSelectionShortcutDesc() { return el("dictSelectionShortcutDesc"); },
  get dictTtsHeader() { return el("dictTtsHeader"); },
  get dictTtsEngineLabel() { return el("dictTtsEngineLabel"); },
  get dictTtsEngineSelect() { return el("dictTtsEngineSelect"); },
  get dictTtsEngineBrowserOpt() { return el("dictTtsEngineBrowserOpt"); },
  get dictTtsEngineServerOpt() { return el("dictTtsEngineServerOpt"); },
  get dictTtsBrowserFields() { return el("dictTtsBrowserFields"); },
  get dictTtsBrowserVoiceEnLabel() { return el("dictTtsBrowserVoiceEnLabel"); },
  get dictTtsBrowserVoiceEnSelect() { return el("dictTtsBrowserVoiceEnSelect"); },
  get dictTtsTestBrowserEnBtn() { return el("dictTtsTestBrowserEnBtn"); },
  get dictTtsBrowserVoiceJaLabel() { return el("dictTtsBrowserVoiceJaLabel"); },
  get dictTtsBrowserVoiceJaSelect() { return el("dictTtsBrowserVoiceJaSelect"); },
  get dictTtsTestBrowserJaBtn() { return el("dictTtsTestBrowserJaBtn"); },
  get dictTtsServerFields() { return el("dictTtsServerFields"); },
  get dictTtsServerUrlLabel() { return el("dictTtsServerUrlLabel"); },
  get dictTtsServerUrlInput() { return el("dictTtsServerUrlInput"); },
  get dictTtsConnectBtn() { return el("dictTtsConnectBtn"); },
  get dictTtsServerHint() { return el("dictTtsServerHint"); },
  get dictTtsServerStatus() { return el("dictTtsServerStatus"); },
  get dictTtsServerModelLabel() { return el("dictTtsServerModelLabel"); },
  get dictTtsServerModelInput() { return el("dictTtsServerModelInput"); },
  get dictTtsServerVoiceEnLabel() { return el("dictTtsServerVoiceEnLabel"); },
  get dictTtsServerVoiceEnSelect() { return el("dictTtsServerVoiceEnSelect"); },
  get dictTtsTestServerEnBtn() { return el("dictTtsTestServerEnBtn"); },
  get dictTtsServerVoiceJaLabel() { return el("dictTtsServerVoiceJaLabel"); },
  get dictTtsServerVoiceJaSelect() { return el("dictTtsServerVoiceJaSelect"); },
  get dictTtsTestServerJaBtn() { return el("dictTtsTestServerJaBtn"); },
  get dictTtsSpeedLabel() { return el("dictTtsSpeedLabel"); },
  get dictTtsSpeedSelect() { return el("dictTtsSpeedSelect"); },
  get dictAiHeader() { return el("dictAiHeader"); },
  get dictAiToggleLabel() { return el("dictAiToggleLabel"); },
  get dictAiDesc() { return el("dictAiDesc"); },
  get dictAiToggle() { return el("dictAiToggle"); },
  get dictAiSettingsFields() { return el("dictAiSettingsFields"); },
  get dictTranslateToggle() { return el("dictTranslateToggle"); },
  get dictTranslateToggleLabel() { return el("dictTranslateToggleLabel"); },
  get dictTranslateDesc() { return el("dictTranslateDesc"); },
  get dictTranslateTargetLabel() { return el("dictTranslateTargetLabel"); },
  get dictTranslateTargetSelect() { return el("dictTranslateTargetSelect"); },
  get dictTranslateTargetJaOpt() { return el("dictTranslateTargetJaOpt"); },
  get dictTranslateTargetEnOpt() { return el("dictTranslateTargetEnOpt"); },
  get dictTranslateTargetZhOpt() { return el("dictTranslateTargetZhOpt"); },
  get dictAiProviderLabel() { return el("dictAiProviderLabel"); },
  get dictAiProviderSelect() { return el("dictAiProviderSelect"); },
  get dictAiApiKeyLabel() { return el("dictAiApiKeyLabel"); },
  get dictAiApiKeyInput() { return el("dictAiApiKeyInput"); },
  get dictAiSaveKeyBtn() { return el("dictAiSaveKeyBtn"); },
  get dictAiKeyStatus() { return el("dictAiKeyStatus"); },
  get dictSourcesLicensesHeader() { return el("dictSourcesLicensesHeader"); },
  get dictSourcesLicensesText() { return el("dictSourcesLicensesText"); },
  get dictModelTierFilterGroup() { return el("dictModelTierFilterGroup"); },
  get dictTierAllBtn() { return el("dictTierAllBtn"); },
  get dictTierFreeBtn() { return el("dictTierFreeBtn"); },
  get dictTierPaidBtn() { return el("dictTierPaidBtn"); },
  get dictAiModelLabel() { return el("dictAiModelLabel"); },
  get dictAiModelInput() { return el("dictAiModelInput"); },
  get dictAiFetchModelsBtn() { return el("dictAiFetchModelsBtn"); },
  get dictAiVerifyModelsBtn() { return el("dictAiVerifyModelsBtn"); },
  get dictAiModelSelect() { return el("dictAiModelSelect"); },
  get dictTranslateModelLabel() { return el("dictTranslateModelLabel"); },
  get dictTranslateModelInput() { return el("dictTranslateModelInput"); },
  get dictTranslateModelSelect() { return el("dictTranslateModelSelect"); },
  get dictAiModelsStatus() { return el("dictAiModelsStatus"); },
  get dictClearAiCacheBtn() { return el("dictClearAiCacheBtn"); },
  get dictClearHistoryBtn() { return el("dictClearHistoryBtn"); },
  get dockThemeBtn() { return el("dockThemeBtn"); },
  get dockThemeBtnIcon() { return el("dockThemeBtnIcon"); },
  get bgOpacityBtn() { return el("bgOpacityBtn"); },

  // Import / Export Elements
  get importJsonBtn() { return el("importJsonBtn"); },
  get importBtnText() { return el("importBtnText"); },
  get exportBackupBtn() { return el("exportBackupBtn"); },
  get exportBtnText() { return el("exportBtnText"); },
  get importFileInput() { return el("importFileInput"); },
  get importHtmlFileInput() { return el("importHtmlFileInput"); },
  get undoBanner() { return el("undoBanner"); },
  get undoBannerText() { return el("undoBannerText"); },
  get undoImportBtn() { return el("undoImportBtn"); },
  get dismissUndoBtn() { return el("dismissUndoBtn"); },

  // Background Gallery Elements
  get bgLayer() { return el("bgLayer"); },
  get bgImage() { return el("bgImage"); },
  get bgOverlay() { return el("bgOverlay"); },
  get bgFab() { return el("bgFab"); },
  get bgDock() { return el("bgDock"); },
  get bgDockActions() { return el("bgDockActions"); },
  get bgDockTrigger() { return el("bgDockTrigger") || el("bgToggleTrigger"); },
  get bgSourceBtn() { return el("bgSourceBtn"); },
  get bgToolbar() { return el("bgDockActions") || el("bgToolbar"); },
  get bgFavBtn() { return el("bgFavBtn"); },
  get bgNextBtn() { return el("bgNextBtn"); },
  get bgLockBtn() { return el("bgLockBtn"); },
  get bgCategoryBtn() { return el("bgCategoryBtn"); },
  get bgFreqBtn() { return el("bgFreqBtn"); },
  get bgInfoBtn() { return el("bgInfoBtn"); },
  get bgSettingsBtn() { return el("bgSettingsBtn"); },
  get bgToggleTrigger() { return el("bgDockTrigger") || el("bgToggleTrigger"); },
  get bgPopoverContainer() { return el("bgPopoverContainer"); },
  get bgHeaderBtn() { return el("bgHeaderBtn"); },
  get bgHeaderBtnText() { return el("bgHeaderBtnText"); },
  get catSortControls() { return el("catSortControls"); },
  get sortMostUsedBtn() { return el("sortMostUsedBtn"); },
  get sortRecentlyUsedBtn() { return el("sortRecentlyUsedBtn"); },
  get sortCreatedBtn() { return el("sortCreatedBtn"); },
  get catLayoutControls() { return el("catLayoutControls"); },
  get layoutGridBtn() { return el("layoutGridBtn"); },
  get layoutRowsBtn() { return el("layoutRowsBtn"); },
  get a11yAnnouncer() { return el("a11yAnnouncer"); },
  get mainContent() { return el("mainContent"); },

  // Pinned Shelf Elements (BMK-PIN-001)
  get pinnedShelf() { return el("pinnedShelf"); },
  get pinnedShelfTitle() { return el("pinnedShelfTitle"); },
  get pinnedShelfCount() { return el("pinnedShelfCount"); },
  get pinnedShelfIcon() { return el("pinnedShelfIcon"); },
  get togglePinnedExpandBtn() { return el("togglePinnedExpandBtn"); },
  get togglePinnedExpandText() { return el("togglePinnedExpandText"); },
  get pinnedEmptyState() { return el("pinnedEmptyState"); },
  get pinnedEmptyText() { return el("pinnedEmptyText"); },
  get pinnedGrid() { return el("pinnedGrid"); },

  // Centralized Search Elements (BMK-SEARCH-001)
  get openSearchBtn() { return el("openSearchBtn"); },
  get searchBtnIcon() { return el("searchBtnIcon"); },
  get searchBtnText() { return el("searchBtnText"); },
  get searchShortcutBadge() { return el("searchShortcutBadge"); },
  get searchOverlay() { return el("searchOverlay"); },
  get searchDialog() { return el("searchDialog"); },
  get searchDialogTitle() { return el("searchDialogTitle"); },
  get searchModalIcon() { return el("searchModalIcon"); },
  get searchInput() { return el("searchInput"); },
  get closeSearchBtn() { return el("closeSearchBtn"); },
  get closeSearchIcon() { return el("closeSearchIcon"); },
  get searchSectionLabel() { return el("searchSectionLabel"); },
  get searchResultsListbox() { return el("searchResultsListbox"); },
  get searchEmptyState() { return el("searchEmptyState"); },
  get searchEmptyTitle() { return el("searchEmptyTitle"); },
  get searchEmptyDesc() { return el("searchEmptyDesc"); },
  get searchFooterNavHint() { return el("searchFooterNavHint"); },
  get searchShortcutNotice() { return el("searchShortcutNotice"); },
  get searchShortcutSettingsBtn() { return el("searchShortcutSettingsBtn"); },

  // Environment Filter & Privacy Controls (BMK-ENV-001 & BMK-PRIV-001)
  get envFilterBtn() { return el("envFilterBtn"); },
  get envFilterBtnText() { return el("envFilterBtnText"); },
  get envFilterDot() { return el("envFilterDot"); },
  get envFilterEmptyState() { return el("envFilterEmptyState"); },
  get envFilterEmptyTitle() { return el("envFilterEmptyTitle"); },
  get envFilterEmptyDesc() { return el("envFilterEmptyDesc"); },
  get resetEnvFilterBtn() { return el("resetEnvFilterBtn"); },
  get resetEnvFilterText() { return el("resetEnvFilterText"); },
  get privacyToggleBtn() { return el("privacyToggleBtn"); },
  get privacyToggleIcon() { return el("privacyToggleIcon"); }
};

// Initialize Application
async function bootstrapApp() {
  let savedLang = typeof localStorage !== "undefined" ? localStorage.getItem("powerless_toy_lang") : null;
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      const stored = await chrome.storage.local.get("powerless_toy_lang");
      if (stored?.powerless_toy_lang) {
        savedLang = stored.powerless_toy_lang;
      }
    } catch {}
  }
  if (savedLang) {
    setLanguage(savedLang);
    if (typeof localStorage !== "undefined") {
      localStorage.setItem("powerless_toy_lang", savedLang);
    }
  }
  await initTheme();
  let savedGroupLayout = null;
  try {
    const rawLayout = await rawRead(GROUP_LAYOUT_KEY);
    if (rawLayout === "grid" || rawLayout === "rows") {
      savedGroupLayout = rawLayout;
    }
  } catch {}
  if (!savedGroupLayout && typeof localStorage !== "undefined") {
    try {
      const lsLayout = localStorage.getItem(GROUP_LAYOUT_KEY);
      if (lsLayout === "rows" || lsLayout === '"rows"') savedGroupLayout = "rows";
      else if (lsLayout === "grid" || lsLayout === '"grid"') savedGroupLayout = "grid";
    } catch {}
  }
  await setGroupLayout(savedGroupLayout === "rows" ? "rows" : DEFAULT_GROUP_LAYOUT, { persist: false });
  updateI18nLabels();
  updateThemeButtonUI();
  onThemeChange(() => {
    updateThemeButtonUI();
    if (state.isUnifiedSettingsOpen) {
      syncSettingsAppearanceUI();
    }
  });

  setupEventListeners();
  setupStorageSubscription();
  initStaticIcons();
  await initWorkbench();
  await initBackgroundUI(elements, openModal, closeModal);

  if (typeof window !== "undefined" && window.location?.hash) {
    const searchQuery = parseSearchHash(window.location.hash);
    if (searchQuery !== null) {
      setTimeout(() => openSearchModal(searchQuery), 100);
    } else if (window.location.hash === "#export") {
      setTimeout(() => openExportModal(), 100);
    } else if (window.location.hash === "#import") {
      setTimeout(() => openImportSourceModal(), 100);
    }
  }

  // Check keyboard shortcut status
  if (typeof chrome !== "undefined" && chrome.commands?.getAll) {
    try {
      const commands = await chrome.commands.getAll();
      const searchCmd = commands.find((c) => c.name === "open-bookmark-search");
      if (searchCmd && !searchCmd.shortcut) {
        console.warn("[Bookmark Organizer] Centralized search shortcut is not bound. Configure it at chrome://extensions/shortcuts");
      }
    } catch {}
  }
}

if (typeof document !== "undefined" && document.addEventListener) {
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bootstrapApp);
  } else if (typeof window !== "undefined" && window.location?.protocol?.startsWith("http")) {
    bootstrapApp();
  } else {
    document.addEventListener("DOMContentLoaded", bootstrapApp);
  }
}

function setElementButtonText(btn, text) {
  if (!btn) return;
  const textSpan = btn.querySelector(".btn-text");
  if (textSpan) {
    textSpan.textContent = text;
  } else {
    const iconSlot = btn.querySelector(".icon-slot");
    if (iconSlot && typeof document !== "undefined") {
      const span = document.createElement("span");
      span.className = "btn-text";
      span.textContent = text;
      btn.replaceChildren(iconSlot, span);
    } else {
      btn.textContent = text;
    }
  }
}

function initStaticIcons() {
  const brandIconEl = el("brandIcon");
  if (brandIconEl) renderSvgIcon(brandIconEl, SVG_ICONS.bookmark);

  const importIconEl = el("importBtnIcon");
  if (importIconEl) renderSvgIcon(importIconEl, SVG_ICONS.import);

  const exportIconEl = el("exportBtnIcon");
  if (exportIconEl) renderSvgIcon(exportIconEl, SVG_ICONS.export);

  const langIconEl = el("langBtnIcon");
  if (langIconEl) renderSvgIcon(langIconEl, SVG_ICONS.globe);

  const manageIconEl = el("manageBtnIcon");
  if (manageIconEl) renderSvgIcon(manageIconEl, SVG_ICONS.manage);

  const addCatIcon = elements.addCategoryBtn?.querySelector(".icon-slot");
  if (addCatIcon) renderSvgIcon(addCatIcon, SVG_ICONS.circlePlus);

  const addGrpIcon = elements.addGroupBtn?.querySelector(".icon-slot");
  if (addGrpIcon) renderSvgIcon(addGrpIcon, SVG_ICONS.circlePlus);

  const renameCatIcon = elements.renameCatBtn?.querySelector(".icon-slot");
  if (renameCatIcon) renderSvgIcon(renameCatIcon, SVG_ICONS.edit);

  const deleteCatIcon = elements.deleteCatBtn?.querySelector(".icon-slot");
  if (deleteCatIcon) renderSvgIcon(deleteCatIcon, SVG_ICONS.trash);

  const cleanExpiredIcon = elements.cleanExpiredBtn?.querySelector(".icon-slot");
  if (cleanExpiredIcon) renderSvgIcon(cleanExpiredIcon, SVG_ICONS.trash);

  const retryIcon = elements.retryLoadBtn?.querySelector(".icon-slot");
  if (retryIcon) renderSvgIcon(retryIcon, SVG_ICONS.retry);

  const undoBannerIcon = el("undoIconSlot");
  if (undoBannerIcon) renderSvgIcon(undoBannerIcon, SVG_ICONS.checkCircle);

  const undoBtnIcon = elements.undoImportBtn?.querySelector(".icon-slot");
  if (undoBtnIcon) renderSvgIcon(undoBtnIcon, SVG_ICONS.undo);

  const dismissUndoIcon = elements.dismissUndoBtn?.querySelector(".icon-slot") || elements.dismissUndoBtn;
  if (dismissUndoIcon) renderSvgIcon(dismissUndoIcon, SVG_ICONS.close);

  const emptyCatIcon = el("emptyCategoryIcon");
  if (emptyCatIcon) renderSvgIcon(emptyCatIcon, SVG_ICONS.folder);

  const createFirstGrpIcon = elements.createFirstGroupBtn?.querySelector(".icon-slot");
  if (createFirstGrpIcon) renderSvgIcon(createFirstGrpIcon, SVG_ICONS.circlePlus);

  renderSvgIcon(elements.sortMostUsedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortMostUsed);
  renderSvgIcon(elements.sortRecentlyUsedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortRecentlyUsed);
  renderSvgIcon(elements.sortCreatedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortCreatedAt);
  renderSvgIcon(elements.categoryScrollLeftBtn?.querySelector(".icon-slot"), SVG_ICONS.chevronLeft);
  renderSvgIcon(elements.categoryScrollRightBtn?.querySelector(".icon-slot"), SVG_ICONS.chevronRight);
  renderSvgIcon(elements.layoutGridBtn?.querySelector(".icon-slot"), SVG_ICONS.layoutGrid);
  renderSvgIcon(elements.layoutRowsBtn?.querySelector(".icon-slot"), SVG_ICONS.layoutRows);

  if (elements.pinnedShelfIcon) renderSvgIcon(elements.pinnedShelfIcon, FEATURE_ICONS.pinFilled);
  if (elements.searchBtnIcon) renderSvgIcon(elements.searchBtnIcon, FEATURE_ICONS.search);
  if (elements.searchModalIcon) renderSvgIcon(elements.searchModalIcon, FEATURE_ICONS.search);
  if (elements.closeSearchIcon) renderSvgIcon(elements.closeSearchIcon, SVG_ICONS.close);

  if (elements.openSettingsBtnIcon) renderSvgIcon(elements.openSettingsBtnIcon, SVG_ICONS.settings);
  if (elements.unifiedSettingsHeaderIcon) renderSvgIcon(elements.unifiedSettingsHeaderIcon, SVG_ICONS.settings);
  if (elements.unifiedSettingsCloseBtn?.querySelector(".icon-slot")) {
    renderSvgIcon(elements.unifiedSettingsCloseBtn.querySelector(".icon-slot"), SVG_ICONS.close);
  }
  renderSvgIcon(el("settingsTabIcon-general"), SVG_ICONS.themeLight);
  renderSvgIcon(el("settingsTabIcon-dictionary"), SVG_ICONS.book);
  renderSvgIcon(el("settingsTabIcon-voice"), SVG_ICONS.speaker);
  renderSvgIcon(el("settingsTabIcon-todo"), SVG_ICONS.checkSquare);
  renderSvgIcon(el("settingsTabIcon-system"), SVG_ICONS.command);
  if (elements.settingsOpenBgPickerIcon) renderSvgIcon(elements.settingsOpenBgPickerIcon, SVG_ICONS.wallpaper);
  if (elements.settingsOpenTodoDrawerIcon) renderSvgIcon(elements.settingsOpenTodoDrawerIcon, SVG_ICONS.checkSquare);
  if (elements.settingsImportBtnIcon) renderSvgIcon(elements.settingsImportBtnIcon, SVG_ICONS.import);
  if (elements.settingsExportBtnIcon) renderSvgIcon(elements.settingsExportBtnIcon, SVG_ICONS.export);

  if (elements.moreMenuIcon) renderSvgIcon(elements.moreMenuIcon, SVG_ICONS.moreHorizontal);
  if (elements.shortcutsBtnIcon) renderSvgIcon(elements.shortcutsBtnIcon, SVG_ICONS.settings);
  if (elements.todoDrawerBtnIcon) renderSvgIcon(elements.todoDrawerBtnIcon, SVG_ICONS.checkSquare);
  if (elements.notesDrawerBtnIcon) renderSvgIcon(elements.notesDrawerBtnIcon, SVG_ICONS.fileText);
  if (elements.dictSettingsBtnIcon) renderSvgIcon(elements.dictSettingsBtnIcon, SVG_ICONS.book);
  if (elements.dictModalCloseBtn?.querySelector(".icon-slot")) renderSvgIcon(elements.dictModalCloseBtn.querySelector(".icon-slot"), SVG_ICONS.close);

  updatePrivacyToggleUI();
  updateEnvFilterUI();
}

function updateI18nLabels() {
  const lang = getLanguage();
  const shortcutLabel = getPlatformSearchShortcutLabel();
  if (elements.currentLangLabel) elements.currentLangLabel.textContent = lang.toUpperCase();
  if (elements.openSettingsBtn) {
    elements.openSettingsBtn.title = t("settingsBtnTitle");
    elements.openSettingsBtn.setAttribute("aria-label", t("settingsBtnTitle"));
  }
  if (elements.menuSectionContent) elements.menuSectionContent.textContent = t("menuSectionContent");
  if (elements.menuSectionData) elements.menuSectionData.textContent = t("menuSectionData");
  if (elements.todoDrawerBtnText) elements.todoDrawerBtnText.textContent = t("moreTodoDrawer");
  if (elements.notesDrawerBtnText) elements.notesDrawerBtnText.textContent = t("moreNotesDrawer");
  if (elements.dictSettingsBtnText) elements.dictSettingsBtnText.textContent = t("moreDictSettings");
  if (elements.dictModalTitle) elements.dictModalTitle.textContent = t("dictModalTitle");
  if (elements.dictMasterEnableLabel) elements.dictMasterEnableLabel.textContent = t("dictMasterEnable");
  if (elements.dictMasterDesc) elements.dictMasterDesc.textContent = t("dictMasterDesc");
  if (elements.dictPacksHeader) elements.dictPacksHeader.textContent = t("dictPacksHeader");
  if (elements.dictPackJaTitle) elements.dictPackJaTitle.textContent = t("dictPackJaName");
  if (elements.dictPackJaDetails) elements.dictPackJaDetails.textContent = t("dictPackJaDesc");
  if (elements.dictPackEnTitle) elements.dictPackEnTitle.textContent = t("dictPackEnName");
  if (elements.dictPackEnDetails) elements.dictPackEnDetails.textContent = t("dictPackEnDesc");
  if (elements.dictLookupPrefsHeader) elements.dictLookupPrefsHeader.textContent = t("dictLookupPrefsHeader");
  if (elements.dictDefaultLangLabel) elements.dictDefaultLangLabel.textContent = t("dictDefaultSourceLang");
  if (elements.dictDefaultLangAutoOpt) elements.dictDefaultLangAutoOpt.textContent = t("dictLangAuto");
  if (elements.dictDefaultLangJaOpt) elements.dictDefaultLangJaOpt.textContent = t("dictLangJa");
  if (elements.dictDefaultLangEnOpt) elements.dictDefaultLangEnOpt.textContent = t("dictLangEn");
  if (elements.dictContextMenuToggleLabel) elements.dictContextMenuToggleLabel.textContent = t("dictContextMenuToggle");
  if (elements.dictContextMenuDesc) elements.dictContextMenuDesc.textContent = t("dictContextMenuDesc");
  if (elements.dictTooltipToggleLabel) elements.dictTooltipToggleLabel.textContent = t("dictTooltipToggle");
  if (elements.dictTooltipDesc) elements.dictTooltipDesc.textContent = t("dictTooltipDesc");
  if (elements.dictSelectionShortcutToggleLabel) elements.dictSelectionShortcutToggleLabel.textContent = t("dictSelectionShortcutToggle");
  if (elements.dictSelectionShortcutDesc) elements.dictSelectionShortcutDesc.textContent = t("dictSelectionShortcutDesc");
  if (elements.dictAiHeader) elements.dictAiHeader.textContent = t("dictAiHeader");
  if (elements.dictAiToggleLabel) elements.dictAiToggleLabel.textContent = t("dictAiToggle");
  if (elements.dictAiDesc) elements.dictAiDesc.textContent = t("dictAiDesc");
  if (elements.dictAiProviderLabel) elements.dictAiProviderLabel.textContent = t("dictAiProvider");
  if (elements.dictAiApiKeyLabel) elements.dictAiApiKeyLabel.textContent = t("dictAiApiKey");
  if (elements.dictAiSaveKeyBtn) elements.dictAiSaveKeyBtn.textContent = t("dictAiSaveKeyBtn");
  if (elements.dictClearAiCacheBtn) elements.dictClearAiCacheBtn.textContent = t("dictClearAiCacheBtn");
  if (elements.dictClearHistoryBtn) elements.dictClearHistoryBtn.textContent = t("dictClearHistoryBtn");
  if (elements.dictSourcesLicensesHeader) elements.dictSourcesLicensesHeader.textContent = t("dictSourcesLicensesHeader");
  if (elements.dictSourcesLicensesText) elements.dictSourcesLicensesText.textContent = t("dictSourcesLicensesText");
  updateUnifiedSettingsI18n();
  if (elements.dictTtsHeader) elements.dictTtsHeader.textContent = t("dictTtsHeader");
  if (elements.dictTtsEngineLabel) elements.dictTtsEngineLabel.textContent = t("dictTtsEngineLabel");
  if (elements.dictTtsEngineBrowserOpt) elements.dictTtsEngineBrowserOpt.textContent = t("dictTtsEngineBrowser");
  if (elements.dictTtsEngineServerOpt) elements.dictTtsEngineServerOpt.textContent = t("dictTtsEngineServer");
  if (elements.dictTtsBrowserVoiceEnLabel) elements.dictTtsBrowserVoiceEnLabel.textContent = t("dictTtsBrowserVoiceEnLabel");
  if (elements.dictTtsBrowserVoiceJaLabel) elements.dictTtsBrowserVoiceJaLabel.textContent = t("dictTtsBrowserVoiceJaLabel");
  if (elements.dictTtsServerUrlLabel) elements.dictTtsServerUrlLabel.textContent = t("dictTtsServerUrlLabel");
  if (elements.dictTtsServerUrlInput) elements.dictTtsServerUrlInput.placeholder = t("dictTtsServerUrlPlaceholder");
  if (elements.dictTtsConnectBtn) elements.dictTtsConnectBtn.textContent = t("dictTtsConnectBtn");
  if (elements.dictTtsServerHint) elements.dictTtsServerHint.textContent = t("dictTtsServerHint");
  if (elements.dictTtsServerModelLabel) elements.dictTtsServerModelLabel.textContent = t("dictTtsServerModelLabel");
  if (elements.dictTtsServerVoiceEnLabel) elements.dictTtsServerVoiceEnLabel.textContent = t("dictTtsServerVoiceEnLabel");
  if (elements.dictTtsServerVoiceJaLabel) elements.dictTtsServerVoiceJaLabel.textContent = t("dictTtsServerVoiceJaLabel");
  if (elements.dictTtsSpeedLabel) elements.dictTtsSpeedLabel.textContent = t("dictTtsSpeedLabel");
  if (elements.dictTtsTestBrowserEnBtn) elements.dictTtsTestBrowserEnBtn.textContent = t("dictTtsTestBtn");
  if (elements.dictTtsTestBrowserJaBtn) elements.dictTtsTestBrowserJaBtn.textContent = t("dictTtsTestBtn");
  if (elements.dictTtsTestServerEnBtn) elements.dictTtsTestServerEnBtn.textContent = t("dictTtsTestBtn");
  if (elements.dictTtsTestServerJaBtn) elements.dictTtsTestServerJaBtn.textContent = t("dictTtsTestBtn");
  if (elements.dictModalBackdrop?.style.display === "flex") {
    populateBrowserVoiceDropdowns(
      elements.dictTtsBrowserVoiceEnSelect?.value || "",
      elements.dictTtsBrowserVoiceJaSelect?.value || ""
    );
  }
  if (elements.dictTranslateToggleLabel) elements.dictTranslateToggleLabel.textContent = t("dictTranslateToggle");
  if (elements.dictTranslateDesc) elements.dictTranslateDesc.textContent = t("dictTranslateDesc");
  if (elements.dictTranslateTargetLabel) elements.dictTranslateTargetLabel.textContent = t("dictTranslateTargetLabel");
  if (elements.dictTranslateTargetJaOpt) elements.dictTranslateTargetJaOpt.textContent = t("dictTargetLangJa");
  if (elements.dictTranslateTargetEnOpt) elements.dictTranslateTargetEnOpt.textContent = t("dictTargetLangEn");
  if (elements.dictTranslateTargetZhOpt) elements.dictTranslateTargetZhOpt.textContent = t("dictTargetLangZh");
  if (elements.dictAiFetchModelsBtn) elements.dictAiFetchModelsBtn.textContent = t("dictAiFetchModelsBtn");
  if (elements.dictAiVerifyModelsBtn) elements.dictAiVerifyModelsBtn.textContent = t("dictAiVerifyModelsBtn");
  if (elements.dictAiModelLabel) elements.dictAiModelLabel.textContent = t("dictAiExplainModel");
  if (elements.dictTranslateModelLabel) elements.dictTranslateModelLabel.textContent = t("dictTranslateModel");
  if (elements.dictTierAllBtn) elements.dictTierAllBtn.textContent = t("dictModelTierAll");
  if (elements.dictTierFreeBtn) elements.dictTierFreeBtn.textContent = t("dictModelTierFree");
  if (elements.dictTierPaidBtn) elements.dictTierPaidBtn.textContent = t("dictModelTierPaid");
  refreshDictModelDropdowns();
  if (elements.brandTitle) elements.brandTitle.textContent = t("appTitle");
  if (elements.tagline) elements.tagline.textContent = t("tagline");
  if (elements.manageBtnText) elements.manageBtnText.textContent = state.isManageMode ? t("doneManaging") : t("manageMode");
  setElementButtonText(elements.addCategoryBtn, t("addCategory"));
  setElementButtonText(elements.addGroupBtn, t("addGroup"));
  setElementButtonText(elements.renameCatBtn, t("rename"));
  setElementButtonText(elements.deleteCatBtn, t("delete"));
  if (elements.emptyCatTitle) elements.emptyCatTitle.textContent = t("noGroupsInCat");
  if (elements.emptyCatLead) elements.emptyCatLead.textContent = t("noGroupsLead");
  setElementButtonText(elements.createFirstGroupBtn, t("createFirstGroup"));
  if (elements.errorTitle) elements.errorTitle.textContent = t("loadErrorTitle");
  if (elements.errorDesc) elements.errorDesc.textContent = t("loadErrorDesc");
  setElementButtonText(elements.retryLoadBtn, t("retry"));
  if (elements.importBtnText) elements.importBtnText.textContent = t("importBtn");
  if (elements.exportBtnText) elements.exportBtnText.textContent = t("exportBtn");
  setElementButtonText(elements.undoImportBtn, t("undoImportBtn"));
  if (elements.bgHeaderBtnText) elements.bgHeaderBtnText.textContent = t("bgButton");
  if (elements.pinnedShelfTitle) elements.pinnedShelfTitle.textContent = t("pinnedShelfTitle");
  if (elements.pinnedEmptyText) elements.pinnedEmptyText.textContent = t("pinnedEmptyHint");
  if (elements.searchBtnText) elements.searchBtnText.textContent = t("searchBtn");
  if (elements.searchShortcutBadge) elements.searchShortcutBadge.textContent = shortcutLabel;
  if (elements.openSearchBtn) {
    elements.openSearchBtn.title = t("searchBtnHint", shortcutLabel);
    elements.openSearchBtn.setAttribute("aria-label", t("searchBtnHint", shortcutLabel));
  }
  if (elements.searchDialogTitle) elements.searchDialogTitle.textContent = t("searchDialogTitle");
  if (elements.searchInput) elements.searchInput.placeholder = t("searchPlaceholder");
  if (elements.searchFooterNavHint) elements.searchFooterNavHint.textContent = t("searchFooterNavHint");
  if (elements.searchShortcutNotice) elements.searchShortcutNotice.textContent = t("searchShortcutNotice");
  if (elements.searchShortcutSettingsBtn) elements.searchShortcutSettingsBtn.textContent = t("searchShortcutSettingsBtn");
  if (elements.sortMostUsedBtn) {
    elements.sortMostUsedBtn.title = t("sortMostUsed");
    elements.sortMostUsedBtn.setAttribute("aria-label", t("sortMostUsed"));
  }
  if (elements.sortRecentlyUsedBtn) {
    elements.sortRecentlyUsedBtn.title = t("sortRecentlyUsed");
    elements.sortRecentlyUsedBtn.setAttribute("aria-label", t("sortRecentlyUsed"));
  }
  if (elements.sortCreatedBtn) {
    elements.sortCreatedBtn.title = t("sortCreatedAt");
    elements.sortCreatedBtn.setAttribute("aria-label", t("sortCreatedAt"));
  }
  if (elements.categoryScrollLeftBtn) {
    elements.categoryScrollLeftBtn.title = t("prevTabsAria");
    elements.categoryScrollLeftBtn.setAttribute("aria-label", t("prevTabsAria"));
  }
  if (elements.categoryScrollRightBtn) {
    elements.categoryScrollRightBtn.title = t("nextTabsAria");
    elements.categoryScrollRightBtn.setAttribute("aria-label", t("nextTabsAria"));
  }
  if (elements.catLayoutControls) {
    elements.catLayoutControls.setAttribute("aria-label", t("groupLayoutAria"));
  }
  if (elements.layoutGridBtn) {
    elements.layoutGridBtn.title = t("layoutGridTitle");
    elements.layoutGridBtn.setAttribute("aria-label", t("layoutGridTitle"));
  }
  if (elements.layoutRowsBtn) {
    elements.layoutRowsBtn.title = t("layoutRowsTitle");
    elements.layoutRowsBtn.setAttribute("aria-label", t("layoutRowsTitle"));
  }
  if (elements.cleanExpiredBtnText) {
    elements.cleanExpiredBtnText.textContent = t("cleanExpiredBtn");
  }
  updateThemeButtonUI();
  updateBackgroundUI(elements);
  updateEnvFilterUI();
  updatePrivacyToggleUI();
}

async function initWorkbench() {
  try {
    if (elements.errorBanner) elements.errorBanner.style.display = "none";
    // Always restore hidden bookmarks to hidden on page init / refresh (BMK-PRIV-001)
    state.showHiddenBookmarks = false;
    updatePrivacyToggleUI();
    updateEnvFilterUI();
    state.data = await loadWorkbenchData();
    await renderAll();
  } catch (err) {
    console.error("Failed to load workbench data:", err);
    if (elements.errorDesc) {
      let desc = t("loadErrorDesc");
      if (err?.code === "CORRUPTED_LEGACY_DATA") {
        desc = `${t("migrationErrorDesc")} ${(err.details || []).slice(0, 5).join("; ")}`;
      }
      elements.errorDesc.textContent = desc;
    }
    elements.errorBanner.style.display = "flex";
  }
}

/**
 * Listen for data changes committed by other tabs (IndexedDB writes are
 * announced over BroadcastChannel). Reloads are debounced, and this tab keeps
 * its own active category so another tab's navigation does not move it.
 */
let syncTimer = null;
function setupStorageSubscription() {
  subscribeStorageChanges(() => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      try {
        const localActive = state.data?.activeCategoryId;
        const freshData = await loadWorkbenchData();
        if (localActive && freshData.categories.some((c) => c.id === localActive)) {
          freshData.activeCategoryId = localActive;
        }
        state.data = freshData;
        await renderAll(false);
        if (state.isSearchOpen) {
          await refreshSearchResults();
        }
      } catch (err) {
        console.warn("Storage sync error from background/other tab:", err);
      }
    }, 80);
  });
}

function setupEventListeners() {
  // More Actions Menu (UI-ACTION-001) — opens on hover with gentle close delay, also supports click/keyboard
  let moreMenuHoverCloseTimer = null;

  function cancelMoreMenuCloseTimer() {
    if (moreMenuHoverCloseTimer) {
      clearTimeout(moreMenuHoverCloseTimer);
      moreMenuHoverCloseTimer = null;
    }
  }

  function closeMoreMenu() {
    cancelMoreMenuCloseTimer();
    if (elements.moreMenuDropdown) {
      elements.moreMenuDropdown.style.display = "none";
      elements.moreMenuBtn?.setAttribute("aria-expanded", "false");
    }
  }

  function openMoreMenu() {
    cancelMoreMenuCloseTimer();
    if (elements.moreMenuDropdown) {
      elements.moreMenuDropdown.style.display = "block";
      elements.moreMenuBtn?.setAttribute("aria-expanded", "true");
    }
  }

  elements.moreMenuWrapper?.addEventListener("mouseenter", () => {
    openMoreMenu();
  });

  elements.moreMenuWrapper?.addEventListener("mouseleave", () => {
    cancelMoreMenuCloseTimer();
    moreMenuHoverCloseTimer = setTimeout(() => {
      moreMenuHoverCloseTimer = null;
      closeMoreMenu();
    }, 180);
  });

  elements.moreMenuBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const isOpen = elements.moreMenuDropdown?.style.display === "block";
    if (isOpen) {
      closeMoreMenu();
    } else {
      openMoreMenu();
    }
  });

  if (typeof document !== "undefined") {
    document.addEventListener("click", (e) => {
      if (
        elements.moreMenuWrapper &&
        !elements.moreMenuWrapper.contains(e.target) &&
        elements.moreMenuDropdown?.style.display === "block"
      ) {
        closeMoreMenu();
      }
    });

    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && elements.moreMenuDropdown?.style.display === "block") {
        closeMoreMenu();
        elements.moreMenuBtn?.focus();
      }
    });
  }

  // Open Unified Settings Center
  elements.openSettingsBtn?.addEventListener("click", (e) => {
    closeMoreMenu();
    openUnifiedSettingsModal("general", e.currentTarget);
  });

  // Unified Settings Tab Switching & Keyboard Navigation
  elements.unifiedSettingsTabs?.addEventListener("click", (e) => {
    const tabBtn = e.target.closest?.("[data-settings-tab]");
    const tabId = tabBtn?.dataset?.settingsTab;
    if (tabId) {
      switchUnifiedSettingsTab(tabId, { focusPanel: false });
    }
  });

  elements.unifiedSettingsTabs?.addEventListener("keydown", (e) => {
    const tabButtons = Array.from(elements.unifiedSettingsTabs.querySelectorAll("[data-settings-tab]"));
    if (tabButtons.length === 0) return;
    const currentIndex = tabButtons.indexOf(document.activeElement);
    if (currentIndex === -1) return;

    let nextIndex = -1;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIndex = (currentIndex + 1) % tabButtons.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIndex = (currentIndex - 1 + tabButtons.length) % tabButtons.length;
    } else if (e.key === "Home") {
      nextIndex = 0;
    } else if (e.key === "End") {
      nextIndex = tabButtons.length - 1;
    }

    if (nextIndex !== -1) {
      e.preventDefault();
      const targetBtn = tabButtons[nextIndex];
      const nextTabId = targetBtn?.dataset?.settingsTab;
      if (nextTabId) {
        switchUnifiedSettingsTab(nextTabId, { focusPanel: false });
        targetBtn.focus();
      }
    }
  });

  // Unified Settings General & Appearance Controls
  elements.settingsLangControl?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-lang]");
    const nextLang = btn?.dataset?.lang;
    if (!nextLang || (nextLang !== "en" && nextLang !== "ja")) return;
    await applyLanguageChange(nextLang);
  });

  elements.settingsThemeModeControl?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-theme-mode]");
    const nextMode = btn?.dataset?.themeMode;
    if (!nextMode) return;
    const res = await setThemeMode(nextMode);
    updateThemeButtonUI();
    syncSettingsAppearanceUI();
    if (res?.notice) {
      showThemeNotice(res.notice);
    }
  });

  elements.settingsGroupLayoutControl?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-layout]");
    const nextLayout = btn?.dataset?.layout;
    if (!nextLayout) return;
    await setGroupLayout(nextLayout);
  });

  elements.settingsBgEnabledToggle?.addEventListener("change", async (e) => {
    await saveBgConfig({ enabled: Boolean(e.target.checked) });
    await updateBackgroundUI(elements);
  });

  elements.settingsOpenBgPickerBtn?.addEventListener("click", () => {
    closeUnifiedSettingsModal({ restoreFocus: false });
    openBgSettingsModal(elements, openModal, closeModal);
  });

  // Unified Settings To-Do & Focus Controls
  elements.settingsTodoHoverOpenToggle?.addEventListener("change", async (e) => {
    await saveTodoSettings({ hoverOpen: Boolean(e.target.checked) });
  });

  elements.settingsTodoEdgeControl?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-todo-edge]");
    const edge = btn?.dataset?.todoEdge;
    if (!edge) return;
    const updated = await saveTodoSettings({ edge });
    syncSettingsTodoEdgeUI(updated.edge);
  });

  elements.settingsTodoPinnedToggle?.addEventListener("change", async (e) => {
    await saveTodoSettings({ pinned: Boolean(e.target.checked) });
  });

  elements.settingsTodoSoundToggle?.addEventListener("change", async (e) => {
    await saveTodoTimer({ soundEnabled: Boolean(e.target.checked) });
  });

  elements.settingsTodoDurationControl?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.("[data-todo-duration]");
    const mins = Number(btn?.dataset?.todoDuration);
    if (!Number.isFinite(mins) || mins <= 0) return;
    const currentTimer = await loadTodoTimer();
    const updated = currentTimer.status === "idle"
      ? await resetTodoTimer(mins)
      : await saveTodoTimer({ durationMin: mins });
    syncSettingsTodoDurationUI(updated.durationMin);
  });

  elements.settingsOpenTodoDrawerBtn?.addEventListener("click", () => {
    closeUnifiedSettingsModal({ restoreFocus: false });
    if (typeof window !== "undefined" && window.__POWERLESS_TOY_TODO_DRAWER__?.open) {
      window.__POWERLESS_TOY_TODO_DRAWER__.open();
    }
  });

  // Unified Settings Data, Shortcuts & About Controls
  elements.settingsImportBtn?.addEventListener("click", () => {
    closeUnifiedSettingsModal({ restoreFocus: false });
    openImportSourceModal();
  });

  elements.settingsExportBtn?.addEventListener("click", () => {
    closeUnifiedSettingsModal({ restoreFocus: false });
    handleExportBackup();
  });

  elements.settingsConfigureShortcutsBtn?.addEventListener("click", () => {
    handleConfigureShortcutsFromSettings();
  });

  // Dock Theme Button (UI-ACTION-001)
  elements.dockThemeBtn?.addEventListener("click", () => {
    openThemeModal();
  });

  // Shortcuts Button
  elements.shortcutsBtn?.addEventListener("click", () => {
    closeMoreMenu();
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      chrome.tabs.create({ url: "chrome://extensions/shortcuts" });
    } else {
      alert(t("searchShortcutNotice"));
    }
  });

  // To-Do Drawer Button
  elements.todoDrawerBtn?.addEventListener("click", () => {
    closeMoreMenu();
    if (typeof window !== "undefined" && window.__POWERLESS_TOY_TODO_DRAWER__?.open) {
      window.__POWERLESS_TOY_TODO_DRAWER__.open();
    }
  });

  // Scratchpad Button
  elements.notesDrawerBtn?.addEventListener("click", () => {
    closeMoreMenu();
    if (typeof window !== "undefined" && window.__POWERLESS_TOY_TODO_DRAWER__?.openNotes) {
      window.__POWERLESS_TOY_TODO_DRAWER__.openNotes();
    }
  });

  // Dictionary Settings Button (DICT-SETTINGS-001)
  elements.dictSettingsBtn?.addEventListener("click", () => {
    closeMoreMenu();
    openUnifiedSettingsModal("dictionary");
  });

  elements.dictModalCloseBtn?.addEventListener("click", () => closeUnifiedSettingsModal());
  elements.dictModalDoneBtn?.addEventListener("click", () => closeUnifiedSettingsModal());
  elements.dictModalBackdrop?.addEventListener("click", (e) => {
    if (e.target === elements.dictModalBackdrop) closeUnifiedSettingsModal();
  });

  elements.dictMasterToggle?.addEventListener("change", async (e) => {
    await saveDictSettings({ enabled: e.target.checked });
  });

  elements.dictInstallJaBtn?.addEventListener("click", () => handleInstallPack("ja_jmdict"));
  elements.dictUninstallJaBtn?.addEventListener("click", () => handleUninstallPack("ja_jmdict"));
  elements.dictInstallEnBtn?.addEventListener("click", () => handleInstallPack("en_wordnet"));
  elements.dictUninstallEnBtn?.addEventListener("click", () => handleUninstallPack("en_wordnet"));

  elements.dictDefaultLangSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ defaultSourceLang: e.target.value });
  });

  elements.dictContextMenuToggle?.addEventListener("change", async (e) => {
    await saveDictSettings({ contextMenuEnabled: e.target.checked });
  });

  elements.dictTooltipToggle?.addEventListener("change", async (e) => {
    await saveDictSettings({ tooltipEnabled: e.target.checked });
  });

  elements.dictSelectionShortcutToggle?.addEventListener("change", async (e) => {
    await saveDictSettings({ selectionShortcutEnabled: e.target.checked });
  });

  // Pronunciation / Voice (TTS) Controls
  elements.dictTtsEngineSelect?.addEventListener("change", async (e) => {
    const engine = e.target.value === "server" ? "server" : "browser";
    updateTtsEngineVisibility(engine);
    await saveDictSettings({ ttsEngine: engine });
  });

  elements.dictTtsBrowserVoiceEnSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ ttsBrowserVoiceEn: e.target.value });
  });

  elements.dictTtsBrowserVoiceJaSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ ttsBrowserVoiceJa: e.target.value });
  });

  elements.dictTtsTestBrowserEnBtn?.addEventListener("click", () => {
    speakBrowserTtsSample("en");
  });

  elements.dictTtsTestBrowserJaBtn?.addEventListener("click", () => {
    speakBrowserTtsSample("ja");
  });

  elements.dictTtsServerUrlInput?.addEventListener("change", async (e) => {
    const rawUrl = e.target.value.trim();
    if (!rawUrl) return;
    try {
      normalizeTtsEndpoint(rawUrl);
      await saveDictSettings({ ttsServerUrl: rawUrl.replace(/\/+$/, "") });
    } catch (err) {
      setDictTtsStatus(err?.message || "Invalid TTS server URL.", true);
    }
  });

  elements.dictTtsConnectBtn?.addEventListener("click", async () => {
    await handleConnectAndLoadTtsVoices();
  });

  elements.dictTtsServerModelInput?.addEventListener("change", async (e) => {
    const val = e.target.value.trim() || "kokoro";
    e.target.value = val;
    await saveDictSettings({ ttsServerModel: val });
  });

  elements.dictTtsServerVoiceEnSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ ttsServerVoiceEn: e.target.value });
  });

  elements.dictTtsServerVoiceJaSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ ttsServerVoiceJa: e.target.value });
  });

  elements.dictTtsTestServerEnBtn?.addEventListener("click", () => {
    playServerTtsSample("en", elements.dictTtsTestServerEnBtn);
  });

  elements.dictTtsTestServerJaBtn?.addEventListener("click", () => {
    playServerTtsSample("ja", elements.dictTtsTestServerJaBtn);
  });

  elements.dictTtsSpeedSelect?.addEventListener("change", async (e) => {
    const speed = Number(e.target.value);
    if (Number.isFinite(speed)) {
      await saveDictSettings({ ttsSpeed: speed });
    }
  });

  if (typeof window !== "undefined" && window.speechSynthesis?.addEventListener) {
    window.speechSynthesis.addEventListener("voiceschanged", () => {
      if (elements.dictModalBackdrop?.style.display === "flex") {
        populateBrowserVoiceDropdowns(
          elements.dictTtsBrowserVoiceEnSelect?.value || "",
          elements.dictTtsBrowserVoiceJaSelect?.value || ""
        );
      }
    });
  }

  elements.dictAiToggle?.addEventListener("change", async (e) => {
    if (elements.dictAiSettingsFields) {
      elements.dictAiSettingsFields.style.display = e.target.checked ? "flex" : "none";
    }
    await saveDictSettings({ aiEnabled: e.target.checked });
  });

  elements.dictTranslateToggle?.addEventListener("change", async (e) => {
    await saveDictSettings({ translateEnabled: e.target.checked });
  });

  elements.dictTranslateTargetSelect?.addEventListener("change", async (e) => {
    await saveDictSettings({ translateTargetLang: e.target.value });
  });

  elements.dictAiProviderSelect?.addEventListener("change", async (e) => {
    const nextProvider = e.target.value;
    const patch = { aiProvider: nextProvider };
    const currentExplain = elements.dictAiModelInput?.value.trim() || "";
    const currentTranslate = elements.dictTranslateModelInput?.value.trim() || "";

    if (nextProvider === "openai") {
      if (!currentExplain || currentExplain.startsWith("gemini-")) {
        patch.aiModel = "gpt-4o-mini";
        if (elements.dictAiModelInput) elements.dictAiModelInput.value = patch.aiModel;
      }
      if (!currentTranslate || currentTranslate.startsWith("gemini-")) {
        patch.translateModel = "gpt-4o-mini";
        if (elements.dictTranslateModelInput) elements.dictTranslateModelInput.value = patch.translateModel;
      }
    } else if (nextProvider === "gemini") {
      if (!currentExplain || /^(gpt-|o1|o3|o4)/i.test(currentExplain)) {
        patch.aiModel = "gemini-2.5-flash";
        if (elements.dictAiModelInput) elements.dictAiModelInput.value = patch.aiModel;
      }
      if (!currentTranslate || /^(gpt-|o1|o3|o4)/i.test(currentTranslate)) {
        patch.translateModel = "gemini-2.5-flash-lite";
        if (elements.dictTranslateModelInput) elements.dictTranslateModelInput.value = patch.translateModel;
      }
    }

    await saveDictSettings(patch);
    dictFetchedModelsCache = await getCachedAiModels(nextProvider).catch(() => []);
    refreshDictModelDropdowns();
    if (elements.dictAiModelsStatus) {
      elements.dictAiModelsStatus.textContent = "";
      elements.dictAiModelsStatus.style.display = "none";
    }
  });

  elements.dictModelTierFilterGroup?.addEventListener("click", async (e) => {
    const btn = e.target.closest?.(".dict-tier-btn");
    const tier = btn?.dataset?.tier;
    if (!tier || !["all", "free", "paid"].includes(tier)) return;
    dictCurrentTierFilter = tier;
    updateTierFilterButtons(tier);
    refreshDictModelDropdowns();
    await saveDictSettings({ modelTierFilter: tier });
  });

  elements.dictAiModelInput?.addEventListener("change", async (e) => {
    const val = e.target.value.trim();
    await saveDictSettings({ aiModel: val });
    syncModelSelectToInput(elements.dictAiModelSelect, val);
  });

  elements.dictAiModelSelect?.addEventListener("change", async (e) => {
    const selectedModel = e.target.value;
    if (!selectedModel) return;
    if (elements.dictAiModelInput) {
      elements.dictAiModelInput.value = selectedModel;
    }
    await saveDictSettings({ aiModel: selectedModel });
  });

  elements.dictTranslateModelInput?.addEventListener("change", async (e) => {
    const val = e.target.value.trim();
    await saveDictSettings({ translateModel: val });
    syncModelSelectToInput(elements.dictTranslateModelSelect, val);
  });

  elements.dictTranslateModelSelect?.addEventListener("change", async (e) => {
    const selectedModel = e.target.value;
    if (!selectedModel) return;
    if (elements.dictTranslateModelInput) {
      elements.dictTranslateModelInput.value = selectedModel;
    }
    await saveDictSettings({ translateModel: selectedModel });
  });

  elements.dictAiFetchModelsBtn?.addEventListener("click", async () => {
    const btn = elements.dictAiFetchModelsBtn;
    const statusEl = elements.dictAiModelsStatus;
    const provider = elements.dictAiProviderSelect?.value || "gemini";
    const typedKey = elements.dictAiApiKeyInput?.value.trim() || undefined;

    btn.disabled = true;
    btn.textContent = t("dictAiFetchingModels");
    if (statusEl) {
      statusEl.style.display = "none";
      statusEl.textContent = "";
    }

    try {
      const result = await listAiModels({ provider, apiKey: typedKey });
      const models = Array.isArray(result?.models) ? result.models : [];
      dictFetchedModelsCache = models;

      if (models.length > 0) {
        const patch = {};
        const currentExplain = elements.dictAiModelInput?.value.trim() || "";
        if (!currentExplain || !models.some((m) => m.id === currentExplain)) {
          const fallbackExplain = models[0].id;
          if (elements.dictAiModelInput) elements.dictAiModelInput.value = fallbackExplain;
          patch.aiModel = fallbackExplain;
        }
        const currentTranslate = elements.dictTranslateModelInput?.value.trim() || "";
        if (!currentTranslate || !models.some((m) => m.id === currentTranslate)) {
          const preferredTranslate = models.find((m) => m.highQuota) || models.find((m) => m.tier === "free") || models[0];
          if (elements.dictTranslateModelInput) elements.dictTranslateModelInput.value = preferredTranslate.id;
          patch.translateModel = preferredTranslate.id;
        }
        if (Object.keys(patch).length > 0) {
          await saveDictSettings(patch);
        }
      }

      refreshDictModelDropdowns();

      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = models.length > 0 ? "var(--success)" : "var(--text-muted)";
        statusEl.textContent = models.length > 0
          ? t("dictAiModelsLoaded", models.length)
          : t("dictAiNoModelsFound");
      }
    } catch (err) {
      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--danger, #dc2626)";
        statusEl.textContent = err?.message || "Failed to fetch models.";
      }
    } finally {
      btn.disabled = false;
      btn.textContent = t("dictAiFetchModelsBtn");
    }
  });

  elements.dictAiVerifyModelsBtn?.addEventListener("click", async () => {
    const btn = elements.dictAiVerifyModelsBtn;
    const fetchBtn = elements.dictAiFetchModelsBtn;
    const statusEl = elements.dictAiModelsStatus;
    const provider = elements.dictAiProviderSelect?.value || "gemini";
    const typedKey = elements.dictAiApiKeyInput?.value.trim() || undefined;

    btn.disabled = true;
    if (fetchBtn) fetchBtn.disabled = true;
    btn.textContent = t("dictAiVerifyingModels");
    if (statusEl) {
      statusEl.style.display = "none";
      statusEl.textContent = "";
    }

    try {
      const result = await verifyAiModels({ provider, apiKey: typedKey });
      const models = Array.isArray(result?.models) ? result.models : [];
      dictFetchedModelsCache = models;

      if (models.length > 0) {
        const patch = {};
        if (result.recommendedExplainModel) {
          if (elements.dictAiModelInput) elements.dictAiModelInput.value = result.recommendedExplainModel;
          patch.aiModel = result.recommendedExplainModel;
        }
        if (result.recommendedTranslateModel) {
          if (elements.dictTranslateModelInput) elements.dictTranslateModelInput.value = result.recommendedTranslateModel;
          patch.translateModel = result.recommendedTranslateModel;
        }
        if (Object.keys(patch).length > 0) {
          await saveDictSettings(patch);
        }
      }

      refreshDictModelDropdowns();

      if (statusEl) {
        statusEl.style.display = "block";
        if (models.length === 0) {
          statusEl.style.color = "var(--text-muted)";
          statusEl.textContent = t("dictAiNoModelsFound");
        } else if (result.verifiedCount > 0) {
          statusEl.style.color = "var(--success)";
          statusEl.textContent = t("dictAiModelsVerified", result.verifiedCount, result.unavailableCount);
        } else {
          statusEl.style.color = "var(--danger, #dc2626)";
          statusEl.textContent = t("dictAiNoWorkingModels", result.unavailableCount);
        }
      }
    } catch (err) {
      if (statusEl) {
        statusEl.style.display = "block";
        statusEl.style.color = "var(--danger, #dc2626)";
        statusEl.textContent = err?.message || "Failed to verify models.";
      }
    } finally {
      btn.disabled = false;
      if (fetchBtn) fetchBtn.disabled = false;
      btn.textContent = t("dictAiVerifyModelsBtn");
    }
  });

  elements.dictAiSaveKeyBtn?.addEventListener("click", async () => {
    const key = elements.dictAiApiKeyInput?.value.trim();
    await saveAiApiKey(key);
    if (elements.dictAiKeyStatus) {
      elements.dictAiKeyStatus.textContent = t("dictAiKeySaved");
      elements.dictAiKeyStatus.style.display = "block";
      setTimeout(() => {
        if (elements.dictAiKeyStatus) elements.dictAiKeyStatus.style.display = "none";
      }, 3000);
    }
  });

  elements.dictClearAiCacheBtn?.addEventListener("click", async () => {
    await clearAiCache();
    alert(t("dictCacheClearedAlert"));
  });

  elements.dictClearHistoryBtn?.addEventListener("click", async () => {
    await clearHistory();
    alert(t("dictHistoryClearedAlert"));
  });

  // Toggle Language (legacy button fallback)
  elements.langToggleBtn?.addEventListener("click", async () => {
    closeMoreMenu();
    const nextLang = getLanguage() === "en" ? "ja" : "en";
    await applyLanguageChange(nextLang);
  });

  // Toggle Manage Mode
  elements.toggleManageBtn?.addEventListener("click", () => {
    closeMoreMenu();
    state.isManageMode = !state.isManageMode;
    elements.toggleManageBtn.setAttribute("aria-pressed", state.isManageMode ? "true" : "false");
    elements.manageIndicator.style.display = state.isManageMode ? "inline-block" : "none";
    elements.manageBtnText.textContent = state.isManageMode ? t("doneManaging") : t("manageMode");
    renderAll(false);
  });

  // Theme Selector Button
  elements.themeToggleBtn?.addEventListener("click", () => {
    openThemeModal();
  });

  // Export Backup Button
  elements.exportBackupBtn?.addEventListener("click", () => {
    closeMoreMenu();
    handleExportBackup();
  });

  // Import Bookmarks Button
  elements.importJsonBtn?.addEventListener("click", () => {
    closeMoreMenu();
    openImportSourceModal();
  });

  // Import JSON File Input change
  elements.importFileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleImportFile(file);
  });

  // Import HTML File Input change (Cross-browser HTML file)
  elements.importHtmlFileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await handleImportFile(file);
  });

  // Undo Import Button
  elements.undoImportBtn?.addEventListener("click", async () => {
    if (!state.lastImportJobId) return;
    await handleUndoImport(state.lastImportJobId);
  });

  // Dismiss Undo Banner
  elements.dismissUndoBtn?.addEventListener("click", () => {
    elements.undoBanner.style.display = "none";
  });

  // Retry loading
  elements.retryLoadBtn?.addEventListener("click", () => {
    initWorkbench();
  });

  // Category Management Buttons
  elements.addCategoryBtn?.addEventListener("click", () => openAddCategoryModal());
  elements.renameCatBtn?.addEventListener("click", () => {
    const activeCat = getActiveCategory();
    if (activeCat) openRenameCategoryModal(activeCat);
  });
  elements.deleteCatBtn?.addEventListener("click", () => {
    const activeCat = getActiveCategory();
    if (activeCat) openDeleteCategoryModal(activeCat);
  });

  elements.cleanExpiredBtn?.addEventListener("click", async () => {
    await handleCleanExpiredTempLinks();
  });

  // Group Management Buttons
  elements.addGroupBtn?.addEventListener("click", () => {
    const activeCat = getActiveCategory();
    if (activeCat) openAddGroupModal(activeCat.id);
  });
  elements.createFirstGroupBtn?.addEventListener("click", () => {
    const activeCat = getActiveCategory();
    if (activeCat) openAddGroupModal(activeCat.id);
  });

  // Category Tabs keydown delegation (DEC-003)
  elements.categoryTabs?.addEventListener("keydown", (e) => {
    if (state.activeModal) return;
    const tabElements = Array.from(elements.categoryTabs.querySelectorAll(".category-tab"));
    const currentIndex = tabElements.indexOf(document.activeElement);
    if (currentIndex !== -1) {
      handleCategoryKeydown(e, tabElements, currentIndex, async (newCatId) => {
        await switchCategory(newCatId, true);
      });
    }
  });

  // Category Tab Paging Arrows & Wheel Scroll
  elements.categoryScrollLeftBtn?.addEventListener("click", () => {
    const tabs = elements.categoryTabs;
    if (!tabs) return;
    const { pageStep } = computeTabScrollOverflow(
      tabs.scrollLeft || 0,
      tabs.clientWidth || 0,
      tabs.scrollWidth || 0
    );
    if (typeof tabs.scrollBy === "function") {
      tabs.scrollBy({ left: -pageStep, behavior: "smooth" });
    } else {
      tabs.scrollLeft = Math.max(0, (tabs.scrollLeft || 0) - pageStep);
      updateCategoryScrollButtons();
    }
  });

  elements.categoryScrollRightBtn?.addEventListener("click", () => {
    const tabs = elements.categoryTabs;
    if (!tabs) return;
    const { pageStep } = computeTabScrollOverflow(
      tabs.scrollLeft || 0,
      tabs.clientWidth || 0,
      tabs.scrollWidth || 0
    );
    if (typeof tabs.scrollBy === "function") {
      tabs.scrollBy({ left: pageStep, behavior: "smooth" });
    } else {
      tabs.scrollLeft = (tabs.scrollLeft || 0) + pageStep;
      updateCategoryScrollButtons();
    }
  });

  elements.categoryTabs?.addEventListener("scroll", () => {
    updateCategoryScrollButtons();
  });

  elements.categoryTabs?.addEventListener("wheel", (e) => {
    const tabs = elements.categoryTabs;
    if (!tabs) return;
    if ((tabs.scrollWidth || 0) > (tabs.clientWidth || 0) && Math.abs(e.deltaY || 0) > Math.abs(e.deltaX || 0)) {
      e.preventDefault();
      tabs.scrollLeft = (tabs.scrollLeft || 0) + e.deltaY;
    }
  }, { passive: false });

  if (typeof ResizeObserver === "function" && elements.categoryTabs) {
    const tabsResizeObserver = new ResizeObserver(() => {
      updateCategoryScrollButtons();
    });
    tabsResizeObserver.observe(elements.categoryTabs);
  }

  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("resize", updateCategoryScrollButtons);
  }

  // Category Group Sort Controls
  renderSvgIcon(elements.sortMostUsedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortMostUsed);
  renderSvgIcon(elements.sortRecentlyUsedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortRecentlyUsed);
  renderSvgIcon(elements.sortCreatedBtn?.querySelector(".icon-slot"), SVG_ICONS.sortCreatedAt);

  elements.sortMostUsedBtn?.addEventListener("click", () => handleSortToggle("most_used"));
  elements.sortRecentlyUsedBtn?.addEventListener("click", () => handleSortToggle("recently_used"));
  elements.sortCreatedBtn?.addEventListener("click", () => handleSortToggle("created_at"));

  // Category Group Layout Controls (Grid vs Full-Width Rows)
  renderSvgIcon(elements.layoutGridBtn?.querySelector(".icon-slot"), SVG_ICONS.layoutGrid);
  renderSvgIcon(elements.layoutRowsBtn?.querySelector(".icon-slot"), SVG_ICONS.layoutRows);
  elements.layoutGridBtn?.addEventListener("click", () => setGroupLayout("grid"));
  elements.layoutRowsBtn?.addEventListener("click", () => setGroupLayout("rows"));

  // Environment Filter Cycling Button & Reset (BMK-ENV-001)
  elements.envFilterBtn?.addEventListener("click", () => {
    cycleEnvFilter();
  });
  elements.resetEnvFilterBtn?.addEventListener("click", () => {
    setEnvFilter("ALL");
  });

  // Private / Hidden Bookmarks Lock Toggle Button (BMK-PRIV-001)
  elements.privacyToggleBtn?.addEventListener("click", () => {
    toggleHiddenBookmarksVisibility();
  });

  // Pinned Shelf Expand/Collapse Toggle (BMK-PIN-001)
  elements.togglePinnedExpandBtn?.addEventListener("click", () => {
    state.isPinnedExpanded = !state.isPinnedExpanded;
    renderPinnedShelf();
  });

  // Centralized Spotlight Search Events (BMK-SEARCH-001)
  elements.openSearchBtn?.addEventListener("click", () => {
    openSearchModal("");
  });

  elements.closeSearchBtn?.addEventListener("click", () => {
    closeSearchModal();
  });

  elements.searchOverlay?.addEventListener("click", (e) => {
    if (e.target === elements.searchOverlay) {
      closeSearchModal();
    }
  });

  elements.searchInput?.addEventListener("input", (e) => {
    state.searchQuery = e.target.value || "";
    state.searchSelectedIndex = 0;
    refreshSearchResults();
  });

  elements.searchDialog?.addEventListener("keydown", (e) => {
    handleSearchDialogKeydown(e);
  });

  elements.searchShortcutSettingsBtn?.addEventListener("click", () => {
    openExtensionShortcutSettings();
  });

  // Global keyboard shortcuts for Centralized Search (Ctrl/Cmd+K and '/')
  if (typeof document !== "undefined" && document.addEventListener) {
    document.addEventListener("keydown", handleGlobalSearchKeydown);
    document.addEventListener("dragend", () => {
      if (currentDraggedLinkId) {
        clearLinkDragState();
      }
    });
  }

  // Extension command listener (when user triggers shortcut via browser extension command)
  if (typeof chrome !== "undefined" && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === "OPEN_BOOKMARK_SEARCH") {
        openSearchModal(msg.initialQuery || "");
        if (typeof sendResponse === "function") {
          sendResponse({ success: true });
        }
        return true;
      }
    });
  }
  if (typeof chrome !== "undefined" && chrome.commands?.onCommand) {
    chrome.commands.onCommand.addListener((command) => {
      if (command === "open-bookmark-search") {
        openSearchModal("");
      }
    });
  }

  // Hash route listener for in-situ overlay triggers
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("hashchange", () => {
      const hash = window.location.hash;
      const searchQuery = parseSearchHash(hash);
      if (searchQuery !== null) {
        openSearchModal(searchQuery);
      } else if (hash === "#export") {
        openExportModal();
      } else if (hash === "#import") {
        openImportSourceModal();
      }
    });
  }
}

function parseSearchHash(hash) {
  if (!hash || typeof hash !== "string") return null;
  if (hash === "#search") return "";
  if (hash.startsWith("#search=")) {
    const raw = hash.slice("#search=".length);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

let currentDraggedGroupId = null;
let currentDraggedLinkId = null;
let currentDraggedLinkSourceGroupId = null;
let currentDraggedLinkRevision = null;
let tabHoverSwitchTimer = null;
const LINK_DRAG_MIME = "application/x-powerlesstoy-link";

function clearLinkDragState() {
  if (tabHoverSwitchTimer) {
    clearTimeout(tabHoverSwitchTimer);
    tabHoverSwitchTimer = null;
  }
  currentDraggedLinkId = null;
  currentDraggedLinkSourceGroupId = null;
  currentDraggedLinkRevision = null;
  document.querySelectorAll?.(".link-item.is-dragging-link")?.forEach((el) => {
    el.classList.remove("is-dragging-link");
  });
  document.querySelectorAll?.(".group-card.link-drop-target")?.forEach((el) => {
    el.classList.remove("link-drop-target");
  });
  document.querySelectorAll?.(".category-tab.tab-drop-hover")?.forEach((el) => {
    el.classList.remove("tab-drop-hover");
  });
}

function getCategorySortMode(categoryId) {
  try {
    return localStorage.getItem(`powerless_toy_cat_sort_${categoryId}`) || "manual";
  } catch {
    return "manual";
  }
}

function setCategorySortMode(categoryId, mode) {
  try {
    localStorage.setItem(`powerless_toy_cat_sort_${categoryId}`, mode);
  } catch {
    // Ignore storage errors
  }
}

function announceA11y(message) {
  if (elements.a11yAnnouncer) {
    elements.a11yAnnouncer.textContent = "";
    setTimeout(() => {
      if (elements.a11yAnnouncer) {
        elements.a11yAnnouncer.textContent = message;
      }
    }, 50);
  }
}

async function handleSortToggle(mode) {
  const activeCat = getActiveCategory();
  if (!activeCat) return;

  const currentMode = getCategorySortMode(activeCat.id);
  const nextMode = currentMode === mode ? "manual" : mode;
  setCategorySortMode(activeCat.id, nextMode);
  await renderGroups();
}

function computeTabScrollOverflow(scrollLeft, clientWidth, scrollWidth, tolerance = 2) {
  const left = Math.max(0, Number(scrollLeft) || 0);
  const client = Math.max(0, Number(clientWidth) || 0);
  const total = Math.max(0, Number(scrollWidth) || 0);
  const tol = Number.isFinite(tolerance) ? Math.max(0, tolerance) : 2;
  const hasOverflow = total > client + tol;
  const canScrollLeft = hasOverflow && left > tol;
  const canScrollRight = hasOverflow && left + client < total - tol;
  const pageStep = Math.max(160, Math.floor(client * 0.8));
  return { canScrollLeft, canScrollRight, pageStep };
}

function updateCategoryScrollButtons() {
  const tabs = elements.categoryTabs;
  if (!tabs) return;
  const { canScrollLeft, canScrollRight } = computeTabScrollOverflow(
    tabs.scrollLeft || 0,
    tabs.clientWidth || 0,
    tabs.scrollWidth || 0
  );
  if (elements.categoryScrollLeftBtn) {
    elements.categoryScrollLeftBtn.style.display = canScrollLeft ? "inline-flex" : "none";
  }
  if (elements.categoryScrollRightBtn) {
    elements.categoryScrollRightBtn.style.display = canScrollRight ? "inline-flex" : "none";
  }
}

function applyGroupLayoutUI(layout = state.groupLayout) {
  const normalized = layout === "rows" ? "rows" : DEFAULT_GROUP_LAYOUT;
  if (elements.groupGrid) {
    elements.groupGrid.classList.toggle("layout-rows", normalized === "rows");
  }
  if (elements.layoutGridBtn) {
    elements.layoutGridBtn.setAttribute("aria-pressed", normalized === "grid" ? "true" : "false");
  }
  if (elements.layoutRowsBtn) {
    elements.layoutRowsBtn.setAttribute("aria-pressed", normalized === "rows" ? "true" : "false");
  }
  if (elements.settingsLayoutGridBtn) {
    elements.settingsLayoutGridBtn.classList.toggle("is-active", normalized === "grid");
    elements.settingsLayoutGridBtn.setAttribute("aria-pressed", normalized === "grid" ? "true" : "false");
  }
  if (elements.settingsLayoutRowsBtn) {
    elements.settingsLayoutRowsBtn.classList.toggle("is-active", normalized === "rows");
    elements.settingsLayoutRowsBtn.setAttribute("aria-pressed", normalized === "rows" ? "true" : "false");
  }
}

async function setGroupLayout(layout, { persist = true } = {}) {
  const normalized = layout === "rows" ? "rows" : DEFAULT_GROUP_LAYOUT;
  state.groupLayout = normalized;
  applyGroupLayoutUI(normalized);

  if (persist) {
    try {
      await rawWrite(GROUP_LAYOUT_KEY, normalized);
    } catch {}
    if (typeof localStorage !== "undefined" && typeof chrome !== "undefined" && chrome.storage?.local) {
      try {
        localStorage.setItem(GROUP_LAYOUT_KEY, normalized);
      } catch {}
    }
  }

  return normalized;
}

// ==========================================================================
// Theme UI Controller (VIEW-THEME-001 & VIEW-THEME-002)
// ==========================================================================

const LIGHT_THEME_PALETTE_OPTIONS = [
  {
    key: "default",
    titleKey: "lightThemeDefault",
    descKey: "lightThemeDefaultDesc",
    swatches: ["#f5f5f7", "#ffffff", "#0071e3", "#1d1d1f"]
  },
  {
    key: "dreamy-mist",
    titleKey: "lightThemeDreamyMist",
    descKey: "lightThemeDreamyMistDesc",
    swatches: ["#CDB4DB", "#FFC8DD", "#BDE0FE", "#7d5cb8"]
  },
  {
    key: "sky-porcelain",
    titleKey: "lightThemeSkyPorcelain",
    descKey: "lightThemeSkyPorcelainDesc",
    swatches: ["#BDE0FE", "#A2D2FF", "#FFAFCC", "#3b82d6"]
  },
  {
    key: "sakura-milk",
    titleKey: "lightThemeSakuraMilk",
    descKey: "lightThemeSakuraMilkDesc",
    swatches: ["#FFC8DD", "#FFAFCC", "#CDB4DB", "#d15384"]
  },
  {
    key: "wisteria-bento",
    titleKey: "lightThemeWisteriaBento",
    descKey: "lightThemeWisteriaBentoDesc",
    swatches: ["#f7f4fa", "#CDB4DB", "#BDE0FE", "#8359a8"]
  },
  {
    key: "matcha-washi",
    titleKey: "lightThemeMatchaWashi",
    descKey: "lightThemeMatchaWashiDesc",
    swatches: ["#FEFAE0", "#E9EDC9", "#CCD5AE", "#5c7340"]
  },
  {
    key: "caramel-latte",
    titleKey: "lightThemeCaramelLatte",
    descKey: "lightThemeCaramelLatteDesc",
    swatches: ["#FAEDCD", "#FEFAE0", "#D4A373", "#a67241"]
  },
  {
    key: "sage-bento",
    titleKey: "lightThemeSageBento",
    descKey: "lightThemeSageBentoDesc",
    swatches: ["#f7f7ef", "#CCD5AE", "#FAEDCD", "#637a45"]
  }
];

const DARK_THEME_PALETTE_OPTIONS = [
  {
    key: "default",
    titleKey: "darkThemeDefault",
    descKey: "darkThemeDefaultDesc",
    swatches: ["#1c1c1e", "#2c2c2e", "#0a84ff", "#f5f5f7"]
  },
  {
    key: "midnight-slate",
    titleKey: "darkThemeMidnightSlate",
    descKey: "darkThemeMidnightSlateDesc",
    swatches: ["#0f172a", "#1e293b", "#38bdf8", "#f1f5f9"]
  },
  {
    key: "tokyo-night",
    titleKey: "darkThemeTokyoNight",
    descKey: "darkThemeTokyoNightDesc",
    swatches: ["#1a1b26", "#24283b", "#7aa2f7", "#c0caf5"]
  },
  {
    key: "nord-frost",
    titleKey: "darkThemeNordFrost",
    descKey: "darkThemeNordFrostDesc",
    swatches: ["#2e3440", "#3b4252", "#88c0d0", "#eceff4"]
  },
  {
    key: "everforest-dark",
    titleKey: "darkThemeEverforestDark",
    descKey: "darkThemeEverforestDarkDesc",
    swatches: ["#272e33", "#2e383c", "#a7c080", "#d3c6aa"]
  },
  {
    key: "warm-espresso",
    titleKey: "darkThemeWarmEspresso",
    descKey: "darkThemeWarmEspressoDesc",
    swatches: ["#1c1816", "#27211e", "#e09f5a", "#f3eadf"]
  }
];

function updateThemeButtonUI() {
  const mode = getThemeMode();
  const resolved = getResolvedTheme();
  const activeLightTheme = getLightTheme();
  const activeDarkTheme = getDarkTheme();
  const autoInfo = getAutoInfo();

  let icon = SVG_ICONS.themeSystem;
  let text = t("themeLabel");
  let tooltip = t("themeLabel");

  if (mode === "light") {
    icon = SVG_ICONS.themeLight;
    const activePreset = LIGHT_THEME_PALETTE_OPTIONS.find((p) => p.key === activeLightTheme);
    if (activeLightTheme !== "default" && activePreset) {
      const presetName = t(activePreset.titleKey);
      text = `${t("themeLight")} · ${presetName}`;
      tooltip = `${t("themeLabel")}: ${t("themeLight")} (${presetName})`;
    } else {
      text = t("themeLight");
      tooltip = `${t("themeLabel")}: ${t("themeLight")}`;
    }
  } else if (mode === "dark") {
    icon = SVG_ICONS.themeDark;
    const activePreset = DARK_THEME_PALETTE_OPTIONS.find((p) => p.key === activeDarkTheme);
    if (activeDarkTheme !== "default" && activePreset) {
      const presetName = t(activePreset.titleKey);
      text = `${t("themeDark")} · ${presetName}`;
      tooltip = `${t("themeLabel")}: ${t("themeDark")} (${presetName})`;
    } else {
      text = t("themeDark");
      tooltip = `${t("themeLabel")}: ${t("themeDark")}`;
    }
  } else if (mode === "system") {
    icon = SVG_ICONS.themeSystem;
    const sub = resolved === "dark" ? t("themeDark") : t("themeLight");
    text = `${t("themeSystem")} (${sub})`;
    tooltip = `${t("themeLabel")}: ${t("themeSystem")}`;
  } else if (mode === "auto") {
    icon = SVG_ICONS.themeAuto;
    if (autoInfo) {
      const currentScheme = autoInfo.resolvedTheme === "dark" ? t("themeDark") : t("themeLight");
      const transType = autoInfo.nextTransitionType === "sunrise" ? t("sunriseText") : t("sunsetText");
      text = `${currentScheme}`;
      tooltip = `${t("themeAuto")}: ${currentScheme} · ${t(
        "nextTransitionLabel",
        transType,
        autoInfo.nextTransitionTimeStr
      )}`;
    } else {
      text = t("themeAuto");
      tooltip = `${t("themeLabel")}: ${t("themeAuto")}`;
    }
  }

  if (elements.themeBtnIcon) renderSvgIcon(elements.themeBtnIcon, icon);
  if (elements.themeBtnText) elements.themeBtnText.textContent = text;
  if (elements.themeToggleBtn) elements.themeToggleBtn.title = tooltip;

  if (elements.dockThemeBtn) {
    elements.dockThemeBtn.title = tooltip;
    elements.dockThemeBtn.setAttribute("aria-label", tooltip);
    const dockIconSlot = elements.dockThemeBtnIcon || elements.dockThemeBtn.querySelector(".icon-slot");
    if (dockIconSlot) renderSvgIcon(dockIconSlot, icon);
  }
}

function openThemeModal() {
  const container = document.createElement("div");
  container.className = "theme-options-list";

  const currentMode = getThemeMode();
  const currentLightTheme = getLightTheme();
  const currentDarkTheme = getDarkTheme();
  const autoInfo = getAutoInfo();

  const modeButtons = [];
  const paletteCards = [];
  const darkPaletteCards = [];

  const syncSelectionUI = (activeMode, activeLight, activeDark = getDarkTheme()) => {
    modeButtons.forEach(({ key, btn }) => {
      const isSelected = activeMode === key;
      btn.classList.toggle("selected", isSelected);
      btn.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });
    paletteCards.forEach(({ key, card }) => {
      const isSelected = activeLight === key;
      card.classList.toggle("selected", isSelected);
      card.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });
    darkPaletteCards.forEach(({ key, card }) => {
      const isSelected = activeDark === key;
      card.classList.toggle("selected", isSelected);
      card.setAttribute("aria-pressed", isSelected ? "true" : "false");
    });
  };

  const options = [
    {
      key: "system",
      title: t("themeSystem"),
      desc: t("settingsThemeDescSystem"),
      icon: SVG_ICONS.themeSystem
    },
    {
      key: "light",
      title: t("themeLight"),
      desc: t("settingsThemeDescLight"),
      icon: SVG_ICONS.themeLight
    },
    {
      key: "dark",
      title: t("themeDark"),
      desc: t("settingsThemeDescDark"),
      icon: SVG_ICONS.themeDark
    },
    {
      key: "auto",
      title: t("themeAuto"),
      desc: t("settingsThemeDescAuto"),
      icon: SVG_ICONS.themeAuto,
      badge: autoInfo
        ? `${autoInfo.resolvedTheme === "dark" ? t("themeDark") : t("themeLight")} · ${t(
            "nextTransitionLabel",
            autoInfo.nextTransitionType === "sunrise" ? t("sunriseText") : t("sunsetText"),
            autoInfo.nextTransitionTimeStr ||
              (autoInfo.nextTransitionDate instanceof Date
                ? autoInfo.nextTransitionDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                : "")
          )}`
        : null
    }
  ];

  options.forEach((opt) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `theme-option-btn ${currentMode === opt.key ? "selected" : ""}`;
    btn.setAttribute("role", "button");
    btn.setAttribute("aria-pressed", currentMode === opt.key ? "true" : "false");

    const left = document.createElement("div");
    left.className = "theme-option-main";

    const iconSpan = document.createElement("span");
    iconSpan.className = "theme-option-icon";
    renderSvgIcon(iconSpan, opt.icon);
    left.appendChild(iconSpan);

    const textCol = document.createElement("div");
    textCol.className = "theme-option-text";

    const titleEl = document.createElement("span");
    titleEl.className = "theme-option-title";
    titleEl.textContent = opt.title;
    textCol.appendChild(titleEl);

    const descEl = document.createElement("span");
    descEl.className = "theme-option-desc";
    descEl.textContent = opt.desc;
    textCol.appendChild(descEl);

    left.appendChild(textCol);
    btn.appendChild(left);

    if (opt.badge) {
      const badgeEl = document.createElement("span");
      badgeEl.className = "theme-info-badge";
      badgeEl.textContent = opt.badge;
      btn.appendChild(badgeEl);
    }

    btn.addEventListener("click", async () => {
      closeModal();
      const res = await setThemeMode(opt.key);
      updateThemeButtonUI();
      if (res.notice) {
        showThemeNotice(res.notice);
      }
    });

    modeButtons.push({ key: opt.key, btn });
    container.appendChild(btn);
  });

  const paletteSection = document.createElement("div");
  paletteSection.className = "theme-palette-section";

  const paletteHeader = document.createElement("div");
  paletteHeader.className = "theme-palette-header";

  const paletteTitle = document.createElement("div");
  paletteTitle.className = "theme-palette-title";
  paletteTitle.textContent = t("lightThemeSectionTitle");
  paletteHeader.appendChild(paletteTitle);

  const paletteHint = document.createElement("div");
  paletteHint.className = "theme-palette-hint";
  paletteHint.textContent = t("lightThemeSectionHint");
  paletteHeader.appendChild(paletteHint);

  paletteSection.appendChild(paletteHeader);

  const paletteGrid = document.createElement("div");
  paletteGrid.className = "theme-palette-grid";

  LIGHT_THEME_PALETTE_OPTIONS.forEach((preset) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `theme-palette-card ${currentLightTheme === preset.key ? "selected" : ""}`;
    card.setAttribute("role", "button");
    card.setAttribute("aria-pressed", currentLightTheme === preset.key ? "true" : "false");
    card.setAttribute("data-light-preset", preset.key);

    const swatchRow = document.createElement("div");
    swatchRow.className = "theme-swatch-row";
    swatchRow.setAttribute("aria-hidden", "true");
    preset.swatches.forEach((color) => {
      const dot = document.createElement("span");
      dot.className = "theme-swatch-dot";
      dot.style.backgroundColor = color;
      swatchRow.appendChild(dot);
    });
    card.appendChild(swatchRow);

    const nameEl = document.createElement("span");
    nameEl.className = "theme-palette-name";
    nameEl.textContent = t(preset.titleKey);
    card.appendChild(nameEl);

    const descEl = document.createElement("span");
    descEl.className = "theme-palette-desc";
    descEl.textContent = t(preset.descKey);
    card.appendChild(descEl);

    card.addEventListener("click", async () => {
      const res = await setLightTheme(preset.key);
      syncSelectionUI(res.mode, res.lightTheme, getDarkTheme());
      updateThemeButtonUI();
    });

    paletteCards.push({ key: preset.key, card });
    paletteGrid.appendChild(card);
  });

  paletteSection.appendChild(paletteGrid);
  container.appendChild(paletteSection);

  const darkPaletteSection = document.createElement("div");
  darkPaletteSection.className = "theme-palette-section";

  const darkPaletteHeader = document.createElement("div");
  darkPaletteHeader.className = "theme-palette-header";

  const darkPaletteTitle = document.createElement("div");
  darkPaletteTitle.className = "theme-palette-title";
  darkPaletteTitle.textContent = t("darkThemeSectionTitle");
  darkPaletteHeader.appendChild(darkPaletteTitle);

  const darkPaletteHint = document.createElement("div");
  darkPaletteHint.className = "theme-palette-hint";
  darkPaletteHint.textContent = t("darkThemeSectionHint");
  darkPaletteHeader.appendChild(darkPaletteHint);

  darkPaletteSection.appendChild(darkPaletteHeader);

  const darkPaletteGrid = document.createElement("div");
  darkPaletteGrid.className = "theme-palette-grid";

  DARK_THEME_PALETTE_OPTIONS.forEach((preset) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = `theme-palette-card ${currentDarkTheme === preset.key ? "selected" : ""}`;
    card.setAttribute("role", "button");
    card.setAttribute("aria-pressed", currentDarkTheme === preset.key ? "true" : "false");
    card.setAttribute("data-dark-preset", preset.key);

    const swatchRow = document.createElement("div");
    swatchRow.className = "theme-swatch-row";
    swatchRow.setAttribute("aria-hidden", "true");
    preset.swatches.forEach((color) => {
      const dot = document.createElement("span");
      dot.className = "theme-swatch-dot";
      dot.style.backgroundColor = color;
      swatchRow.appendChild(dot);
    });
    card.appendChild(swatchRow);

    const nameEl = document.createElement("span");
    nameEl.className = "theme-palette-name";
    nameEl.textContent = t(preset.titleKey);
    card.appendChild(nameEl);

    const descEl = document.createElement("span");
    descEl.className = "theme-palette-desc";
    descEl.textContent = t(preset.descKey);
    card.appendChild(descEl);

    card.addEventListener("click", async () => {
      const res = await setDarkTheme(preset.key);
      syncSelectionUI(res.mode, getLightTheme(), res.darkTheme);
      updateThemeButtonUI();
    });

    darkPaletteCards.push({ key: preset.key, card });
    darkPaletteGrid.appendChild(card);
  });

  darkPaletteSection.appendChild(darkPaletteGrid);
  container.appendChild(darkPaletteSection);

  openModal(t("themeTitle"), container, () => true, t("bgClose") || "Close");
}

function showThemeNotice(message) {
  if (elements.errorBanner && elements.errorDesc) {
    elements.errorTitle.textContent = t("themeLabel");
    elements.errorDesc.textContent = message;
    elements.errorBanner.style.display = "flex";
    setTimeout(() => {
      if (elements.errorTitle.textContent === t("themeLabel")) {
        elements.errorBanner.style.display = "none";
      }
    }, 6000);
  }
}

// ==========================================================================
// Backup Export & Import Handlers (DATA-EXPORT-002)
// ==========================================================================

async function openExportModal() {
  try {
    const latestData = await loadWorkbenchData();
    const categories = Array.isArray(latestData?.categories) ? latestData.categories : [];
    const groups = Array.isArray(latestData?.groups) ? latestData.groups : [];
    const links = Array.isArray(latestData?.links) ? latestData.links : [];

    const container = document.createElement("div");
    container.className = "selective-export-modal";

    // Section 1: Tab Selection
    const tabsSection = document.createElement("div");
    tabsSection.className = "export-section";

    const tabsHeaderRow = document.createElement("div");
    tabsHeaderRow.className = "export-section-header-row";

    const tabsTitle = document.createElement("h4");
    tabsTitle.className = "export-section-title";
    tabsTitle.textContent = t("exportTabsHeader");
    tabsHeaderRow.appendChild(tabsTitle);

    const quickActions = document.createElement("div");
    quickActions.className = "export-quick-actions";

    const selectAllBtn = document.createElement("button");
    selectAllBtn.type = "button";
    selectAllBtn.className = "btn btn-ghost btn-sm";
    selectAllBtn.textContent = t("exportSelectAll");

    const deselectAllBtn = document.createElement("button");
    deselectAllBtn.type = "button";
    deselectAllBtn.className = "btn btn-ghost btn-sm";
    deselectAllBtn.textContent = t("exportDeselectAll");

    const currentTabOnlyBtn = document.createElement("button");
    currentTabOnlyBtn.type = "button";
    currentTabOnlyBtn.className = "btn btn-ghost btn-sm";
    currentTabOnlyBtn.textContent = t("exportCurrentTabOnly");

    quickActions.appendChild(selectAllBtn);
    quickActions.appendChild(deselectAllBtn);
    quickActions.appendChild(currentTabOnlyBtn);
    tabsHeaderRow.appendChild(quickActions);
    tabsSection.appendChild(tabsHeaderRow);

    const tabsList = document.createElement("div");
    tabsList.className = "export-tabs-list";

    const checkboxes = [];
    categories.forEach((cat) => {
      const catGroups = groups.filter((g) => g.categoryId === cat.id);
      const catGroupIds = new Set(catGroups.map((g) => g.id));
      const catLinks = links.filter((l) => catGroupIds.has(l.groupId));

      const itemLabel = document.createElement("label");
      itemLabel.className = "export-tab-item";

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.value = cat.id;
      cb.checked = true;
      cb.dataset.catName = cat.name;
      checkboxes.push(cb);

      const nameSpan = document.createElement("span");
      nameSpan.className = "export-tab-name";
      nameSpan.textContent = cat.name;

      const countBadge = document.createElement("span");
      countBadge.className = "export-tab-badge";
      countBadge.textContent = t("tabGroupLinkCount", catGroups.length, catLinks.length);

      itemLabel.appendChild(cb);
      itemLabel.appendChild(nameSpan);
      itemLabel.appendChild(countBadge);
      tabsList.appendChild(itemLabel);
    });
    tabsSection.appendChild(tabsList);

    const validationMsg = document.createElement("div");
    validationMsg.className = "export-validation-msg";
    validationMsg.style.display = "none";
    validationMsg.textContent = t("exportMinOneTab");
    tabsSection.appendChild(validationMsg);
    container.appendChild(tabsSection);

    // Section 2: Format Selection
    const formatSection = document.createElement("div");
    formatSection.className = "export-section";

    const formatTitle = document.createElement("h4");
    formatTitle.className = "export-section-title";
    formatTitle.textContent = t("exportFormatHeader");
    formatSection.appendChild(formatTitle);

    const formatOptions = document.createElement("div");
    formatOptions.className = "export-format-options";

    const jsonLabel = document.createElement("label");
    jsonLabel.className = "export-format-item";
    const jsonRadio = document.createElement("input");
    jsonRadio.type = "radio";
    jsonRadio.name = "exportFormat";
    jsonRadio.value = "json";
    jsonRadio.checked = true;
    const jsonText = document.createElement("span");
    jsonText.textContent = t("exportFormatJson");
    jsonLabel.appendChild(jsonRadio);
    jsonLabel.appendChild(jsonText);

    const htmlLabel = document.createElement("label");
    htmlLabel.className = "export-format-item";
    const htmlRadio = document.createElement("input");
    htmlRadio.type = "radio";
    htmlRadio.name = "exportFormat";
    htmlRadio.value = "html";
    const htmlText = document.createElement("span");
    htmlText.textContent = t("exportFormatHtml");
    htmlLabel.appendChild(htmlRadio);
    htmlLabel.appendChild(htmlText);

    formatOptions.appendChild(jsonLabel);
    formatOptions.appendChild(htmlLabel);
    formatSection.appendChild(formatOptions);
    container.appendChild(formatSection);

    // Section 3: Privacy & Disclaimers
    const optionsSection = document.createElement("div");
    optionsSection.className = "export-section";

    const hiddenLabel = document.createElement("label");
    hiddenLabel.className = "export-option-item";
    const hiddenCb = document.createElement("input");
    hiddenCb.type = "checkbox";
    hiddenCb.id = "exportIncludeHiddenCheckbox";
    hiddenCb.checked = true; // Default true for JSON
    const hiddenText = document.createElement("span");
    hiddenText.textContent = t("exportIncludeHidden");
    hiddenLabel.appendChild(hiddenCb);
    hiddenLabel.appendChild(hiddenText);
    optionsSection.appendChild(hiddenLabel);

    const disclaimerNote = document.createElement("div");
    disclaimerNote.className = "export-disclaimer-note";
    disclaimerNote.textContent = t("exportHiddenNotice");
    optionsSection.appendChild(disclaimerNote);
    container.appendChild(optionsSection);

    function updateState() {
      const checkedCount = checkboxes.filter((c) => c.checked).length;
      const confirmBtn = document.querySelector(".modal-confirm-btn");
      if (checkedCount === 0) {
        validationMsg.style.display = "block";
        if (confirmBtn) confirmBtn.disabled = true;
      } else {
        validationMsg.style.display = "none";
        if (confirmBtn) confirmBtn.disabled = false;
      }

      const isHtml = htmlRadio.checked;
      if (isHtml) {
        disclaimerNote.textContent = `${t("exportHtmlDisclaimer")} ${t("exportHiddenNotice")}`;
      } else {
        disclaimerNote.textContent = t("exportHiddenNotice");
      }
    }

    checkboxes.forEach((cb) => cb.addEventListener("change", updateState));
    jsonRadio.addEventListener("change", () => {
      hiddenCb.checked = true;
      updateState();
    });
    htmlRadio.addEventListener("change", () => {
      hiddenCb.checked = false;
      updateState();
    });

    selectAllBtn.addEventListener("click", () => {
      checkboxes.forEach((c) => (c.checked = true));
      updateState();
    });

    deselectAllBtn.addEventListener("click", () => {
      checkboxes.forEach((c) => (c.checked = false));
      updateState();
    });

    currentTabOnlyBtn.addEventListener("click", () => {
      checkboxes.forEach((c) => (c.checked = c.value === state.activeCategoryId));
      updateState();
    });

    openModal(
      t("exportModalTitle"),
      container,
      async () => {
        const selectedIds = checkboxes.filter((c) => c.checked).map((c) => c.value);
        if (selectedIds.length === 0) return false;

        const isHtml = htmlRadio.checked;
        const includeHidden = hiddenCb.checked;
        const selectedCats = categories.filter((c) => selectedIds.includes(c.id));
        const selectedNames = selectedCats.map((c) => c.name);

        let blob;
        let filename;

        if (isHtml) {
          const htmlContent = generateNetscapeBookmarkHtml(latestData, selectedIds, { includeHidden });
          blob = new Blob([htmlContent], { type: "text/html;charset=utf-8" });
          filename = getSelectiveBackupFilename({ format: "html", selectedCategoryNames: selectedNames });
        } else {
          const jsonObj = generateSelectiveBackupJson(latestData, selectedIds, { includeHidden });
          blob = new Blob([JSON.stringify(jsonObj, null, 2)], { type: "application/json" });
          filename = getSelectiveBackupFilename({ format: "json", selectedCategoryNames: selectedNames });
        }

        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
        return true;
      },
      t("exportConfirmBtn")
    );

    updateState();
  } catch (err) {
    alert(`Export configuration failed: ${err.message}`);
  }
}

async function handleExportBackup() {
  await openExportModal();
}

function showImportSuccessUndoBanner(importJob) {
  if (!elements.undoBannerText || !elements.undoBanner || !importJob) return;
  elements.undoBannerText.textContent = t(
    "importSuccessMsg",
    importJob.addedLinkIds.length,
    importJob.skippedCount,
    importJob.conflictCount
  );
  elements.undoBanner.style.display = "flex";
}

async function fetchBrowserBookmarkTree() {
  const api =
    typeof chrome !== "undefined" && chrome.bookmarks?.getTree
      ? chrome.bookmarks
      : typeof browser !== "undefined" && browser.bookmarks?.getTree
        ? browser.bookmarks
        : null;
  if (!api) return null;

  try {
    const maybePromise = api.getTree();
    if (maybePromise && typeof maybePromise.then === "function") {
      return await maybePromise;
    }
  } catch {
    // Fallback to callback-based bookmarks.getTree
  }

  return await new Promise((resolve, reject) => {
    try {
      api.getTree((nodes) => {
        const lastErr = typeof chrome !== "undefined" ? chrome.runtime?.lastError : null;
        if (lastErr) {
          reject(new Error(lastErr.message || String(lastErr)));
        } else {
          resolve(nodes);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function openImportSourceModal() {
  const container = document.createElement("div");
  container.className = "import-source-modal";

  const currentBrowser = detectCurrentBrowser(
    typeof navigator !== "undefined" ? navigator.userAgent : ""
  );

  const allBrowsers = [
    { id: "chrome", name: "Google Chrome", hintKey: "importExportHintChrome" },
    { id: "edge", name: "Microsoft Edge", hintKey: "importExportHintEdge" },
    { id: "firefox", name: "Mozilla Firefox", hintKey: "importExportHintFirefox" },
    { id: "safari", name: "Safari", hintKey: "importExportHintSafari" }
  ];

  const currentEntry = allBrowsers.find((b) => b.id === currentBrowser.id) || {
    id: currentBrowser.id,
    name: currentBrowser.name,
    hintKey: "importExportHintOther"
  };
  const otherEntries = ["safari", "edge", "firefox", "chrome"]
    .filter((id) => id !== currentEntry.id)
    .map((id) => allBrowsers.find((b) => b.id === id))
    .filter(Boolean);

  const orderedBrowsers = [
    { ...currentEntry, isCurrent: true },
    ...otherEntries.map((b) => ({ ...b, isCurrent: false })),
    {
      id: "other",
      name: t("importOtherBrowserName"),
      hintKey: "importExportHintOther",
      isCurrent: false
    }
  ];

  let currentStep = 1;
  let selectedBrowserId = currentEntry.id;

  function getPrimaryBtn() {
    return state.activeModal?.querySelector(".modal-footer .btn-primary") || null;
  }

  function clearContainer() {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
  }

  function renderStep1() {
    currentStep = 1;
    clearContainer();

    const lead = document.createElement("p");
    lead.className = "import-source-lead";
    lead.textContent = t("importSourceLead");
    container.appendChild(lead);

    const cards = document.createElement("div");
    cards.className = "import-source-cards";

    function createSourceCard(iconSvg, titleText, descText, onClick) {
      const card = document.createElement("button");
      card.type = "button";
      card.className = "import-source-card";

      const iconWrap = document.createElement("span");
      iconWrap.className = "import-source-card-icon";
      iconWrap.setAttribute("aria-hidden", "true");
      renderSvgIcon(iconWrap, iconSvg);

      const titleEl = document.createElement("span");
      titleEl.className = "import-source-card-title";
      titleEl.textContent = titleText;

      const descEl = document.createElement("span");
      descEl.className = "import-source-card-desc";
      descEl.textContent = descText;

      card.appendChild(iconWrap);
      card.appendChild(titleEl);
      card.appendChild(descEl);
      card.addEventListener("click", onClick);
      return card;
    }

    const jsonCard = createSourceCard(
      SVG_ICONS.import,
      t("importSourceJsonTitle"),
      t("importSourceJsonDesc"),
      () => {
        closeModal();
        if (elements.importFileInput) {
          elements.importFileInput.value = "";
          elements.importFileInput.click();
        }
      }
    );

    const browserCard = createSourceCard(
      SVG_ICONS.globe,
      t("importSourceBrowserTitle"),
      t("importSourceBrowserDesc"),
      () => {
        renderStep2();
      }
    );

    cards.appendChild(jsonCard);
    cards.appendChild(browserCard);
    container.appendChild(cards);

    const primaryBtn = getPrimaryBtn();
    if (primaryBtn) {
      primaryBtn.style.display = "none";
    }
  }

  function renderStep2() {
    currentStep = 2;
    clearContainer();

    const stepHeader = document.createElement("div");
    stepHeader.className = "import-browser-step-header";

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "btn btn-ghost btn-sm import-browser-back-btn";
    backBtn.textContent = t("importBrowserBackBtn");
    backBtn.addEventListener("click", () => {
      renderStep1();
    });

    const stepTitle = document.createElement("span");
    stepTitle.className = "import-browser-step-title";
    stepTitle.textContent = t("importBrowserSelectTitle");

    stepHeader.appendChild(backBtn);
    stepHeader.appendChild(stepTitle);
    container.appendChild(stepHeader);

    const listEl = document.createElement("div");
    listEl.className = "import-browser-list";
    listEl.setAttribute("role", "radiogroup");
    listEl.setAttribute("aria-label", t("importBrowserSelectTitle"));

    const infoBox = document.createElement("div");
    infoBox.className = "import-browser-info-box";
    const infoHintEl = document.createElement("div");
    const sandboxNoteEl = document.createElement("div");
    sandboxNoteEl.className = "import-browser-sandbox-note";
    infoBox.appendChild(infoHintEl);
    infoBox.appendChild(sandboxNoteEl);

    const optionLabels = [];

    function syncSelectedBrowser() {
      const selected = orderedBrowsers.find((b) => b.id === selectedBrowserId) || orderedBrowsers[0];
      for (const entry of optionLabels) {
        entry.labelEl.classList.toggle("is-selected", entry.id === selected.id);
        entry.radioEl.checked = entry.id === selected.id;
      }

      const primaryBtn = getPrimaryBtn();
      if (selected.isCurrent) {
        infoHintEl.textContent = t("importDirectDesc");
        sandboxNoteEl.style.display = "none";
        if (primaryBtn) {
          primaryBtn.style.display = "";
          primaryBtn.textContent = t("importDirectBtn");
        }
      } else {
        infoHintEl.textContent = t(selected.hintKey);
        sandboxNoteEl.textContent = t("importCrossBrowserSandboxNote");
        sandboxNoteEl.style.display = "block";
        if (primaryBtn) {
          primaryBtn.style.display = "";
          primaryBtn.textContent = t("importSelectHtmlBtn");
        }
      }
    }

    for (const browserItem of orderedBrowsers) {
      const optionLabel = document.createElement("label");
      optionLabel.className = "import-browser-option";

      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "importBrowserSource";
      radio.value = browserItem.id;
      radio.checked = browserItem.id === selectedBrowserId;
      radio.addEventListener("change", () => {
        if (radio.checked) {
          selectedBrowserId = browserItem.id;
          syncSelectedBrowser();
        }
      });

      const nameSpan = document.createElement("span");
      nameSpan.className = "import-browser-option-name";
      nameSpan.textContent = browserItem.name;

      optionLabel.appendChild(radio);
      optionLabel.appendChild(nameSpan);

      if (browserItem.isCurrent) {
        const badge = document.createElement("span");
        badge.className = "import-browser-direct-badge";
        badge.textContent = t("importCurrentBrowserBadge");
        optionLabel.appendChild(badge);
      }

      optionLabels.push({ id: browserItem.id, labelEl: optionLabel, radioEl: radio });
      listEl.appendChild(optionLabel);
    }

    container.appendChild(listEl);
    container.appendChild(infoBox);
    syncSelectedBrowser();
  }

  openModal(
    t("importSourceTitle"),
    container,
    async () => {
      if (currentStep !== 2) {
        return false;
      }

      const selected = orderedBrowsers.find((b) => b.id === selectedBrowserId) || orderedBrowsers[0];
      if (selected.isCurrent) {
        try {
          const treeNodes = await fetchBrowserBookmarkTree();
          if (!treeNodes) {
            openImportErrorsModal([t("importDirectApiUnavailableError")]);
            return false;
          }

          const parsed = convertBookmarkTreeNodes(treeNodes);
          if (parsed.items.length === 0) {
            openImportErrorsModal([t("importDirectNoBookmarksError")]);
            return false;
          }

          openHtmlImportPreviewModal(t("importDirectBookmarksTitle", selected.name), parsed);
          return false;
        } catch (err) {
          openImportErrorsModal([err?.message || t("importDirectApiUnavailableError")]);
          return false;
        }
      }

      if (elements.importHtmlFileInput) {
        elements.importHtmlFileInput.value = "";
        elements.importHtmlFileInput.click();
      }
      return true;
    },
    t("importDirectBtn")
  );

  renderStep1();
}

async function handleImportFile(file) {
  let text;
  try {
    text = await file.text();
  } catch (err) {
    alert(`Could not read file: ${err.message}`);
    return;
  }

  if (isNetscapeBookmarkHtml(text, file.name)) {
    const parsed = parseNetscapeBookmarkHtml(text);
    if (parsed.items.length === 0) {
      openImportErrorsModal([t("htmlImportNoLinksError")]);
      return;
    }
    openHtmlImportPreviewModal(file.name, parsed);
    return;
  }

  // generateImportPreview reads the latest categories/groups/links/importJobs directly from IndexedDB
  const preview = await generateImportPreview({
    fileContent: text,
    fileName: file.name
  });

  if (!preview.valid) {
    openImportErrorsModal(preview.errors);
    return;
  }

  openImportPreviewModal(file.name, text, preview);
}

function openHtmlImportPreviewModal(fileName, parsed) {
  const container = document.createElement("div");
  container.className = "html-import-modal-content";

  // Local privacy banner & file name
  const localBanner = document.createElement("div");
  localBanner.className = "html-import-local-banner";
  const fileSpan = document.createElement("span");
  fileSpan.className = "html-import-filename";
  fileSpan.textContent = fileName;
  const privacySpan = document.createElement("span");
  privacySpan.textContent = t("htmlImportLocalNotice");
  localBanner.appendChild(fileSpan);
  localBanner.appendChild(privacySpan);
  container.appendChild(localBanner);

  // Controls Panel
  const controlsPanel = document.createElement("div");
  controlsPanel.className = "html-import-controls";

  const strategyGroup = document.createElement("div");
  strategyGroup.className = "form-group";
  const strategyLabel = document.createElement("label");
  strategyLabel.className = "form-label";
  strategyLabel.htmlFor = "htmlImportStrategySelect";
  strategyLabel.textContent = t("htmlImportStrategyLabel");
  const strategySelect = document.createElement("select");
  strategySelect.id = "htmlImportStrategySelect";
  strategySelect.className = "html-import-select";

  const strategyOptions = [
    { value: "breadcrumb", label: t("htmlStrategyBreadcrumb") },
    { value: "flatten2", label: t("htmlStrategyFlatten2") },
    { value: "single-leaf", label: t("htmlStrategySingleLeaf") },
    { value: "single-domain", label: t("htmlStrategySingleDomain") }
  ];
  for (const opt of strategyOptions) {
    const optionEl = document.createElement("option");
    optionEl.value = opt.value;
    optionEl.textContent = opt.label;
    strategySelect.appendChild(optionEl);
  }
  strategyGroup.appendChild(strategyLabel);
  strategyGroup.appendChild(strategySelect);
  controlsPanel.appendChild(strategyGroup);

  const targetTabGroup = document.createElement("div");
  targetTabGroup.className = "form-group";
  targetTabGroup.style.display = "none";
  const targetTabLabel = document.createElement("label");
  targetTabLabel.className = "form-label";
  targetTabLabel.htmlFor = "htmlImportTargetTabInput";
  targetTabLabel.textContent = t("htmlTargetTabLabel");
  const targetTabInput = document.createElement("input");
  targetTabInput.id = "htmlImportTargetTabInput";
  targetTabInput.className = "form-input";
  targetTabInput.type = "text";
  targetTabInput.value = "Imported";
  targetTabGroup.appendChild(targetTabLabel);
  targetTabGroup.appendChild(targetTabInput);
  controlsPanel.appendChild(targetTabGroup);

  const optionsList = document.createElement("div");
  optionsList.className = "html-import-options-list";

  function makeCheckboxRow(id, labelText, checked) {
    const row = document.createElement("label");
    row.className = "html-import-checkbox-row";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.id = id;
    cb.checked = checked;
    const txt = document.createElement("span");
    txt.textContent = labelText;
    row.appendChild(cb);
    row.appendChild(txt);
    return { row, cb };
  }

  const stripWrappersOpt = makeCheckboxRow(
    "htmlImportStripWrappersCheckbox",
    t("htmlStripWrappersLabel"),
    true
  );
  const autoDetectBadgeOpt = makeCheckboxRow(
    "htmlImportAutoBadgeCheckbox",
    t("htmlAutoDetectBadgeLabel"),
    true
  );
  const leafBadgeOpt = makeCheckboxRow(
    "htmlImportLeafBadgeCheckbox",
    t("htmlUseLeafBadgeLabel"),
    false
  );
  leafBadgeOpt.row.style.display = "none";

  optionsList.appendChild(stripWrappersOpt.row);
  optionsList.appendChild(autoDetectBadgeOpt.row);
  optionsList.appendChild(leafBadgeOpt.row);
  controlsPanel.appendChild(optionsList);
  container.appendChild(controlsPanel);

  // Summary Bar
  const summaryBar = document.createElement("div");
  summaryBar.className = "html-import-summary-bar";

  const statsWrap = document.createElement("div");
  const statsTextEl = document.createElement("div");
  statsTextEl.className = "html-import-stats-text";
  const skippedNoteEl = document.createElement("div");
  skippedNoteEl.className = "html-import-skipped-note";
  skippedNoteEl.style.display = "none";
  statsWrap.appendChild(statsTextEl);
  statsWrap.appendChild(skippedNoteEl);

  const quickActions = document.createElement("div");
  quickActions.className = "html-import-quick-actions";
  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.className = "btn btn-ghost btn-xs";
  selectAllBtn.textContent = t("htmlSelectAllBtn");
  const deselectAllBtn = document.createElement("button");
  deselectAllBtn.type = "button";
  deselectAllBtn.className = "btn btn-ghost btn-xs";
  deselectAllBtn.textContent = t("htmlDeselectAllBtn");
  quickActions.appendChild(selectAllBtn);
  quickActions.appendChild(deselectAllBtn);

  summaryBar.appendChild(statsWrap);
  summaryBar.appendChild(quickActions);
  container.appendChild(summaryBar);

  // Validation message
  const validationMsg = document.createElement("div");
  validationMsg.className = "html-import-validation-msg";
  validationMsg.style.display = "none";
  validationMsg.textContent = t("htmlImportSelectAtLeastOne");
  container.appendChild(validationMsg);

  // Interactive Preview Tree
  const previewTree = document.createElement("div");
  previewTree.className = "html-import-preview-tree";
  container.appendChild(previewTree);

  let currentFlattened = null;
  const deselectedGroupKeys = new Set();
  const selectedGroupKeys = new Set();
  const groupCheckboxes = [];

  function syncSelectionState() {
    selectedGroupKeys.clear();
    let selCats = 0;
    let selGroups = 0;
    let selLinks = 0;

    if (currentFlattened) {
      for (const cat of currentFlattened.categories) {
        let catHasSelected = false;
        for (const grp of cat.groups) {
          if (!deselectedGroupKeys.has(grp.key)) {
            selectedGroupKeys.add(grp.key);
            selGroups += 1;
            selLinks += grp.links.length;
            catHasSelected = true;
          }
        }
        if (catHasSelected) selCats += 1;
      }

      statsTextEl.textContent = t(
        "htmlImportStatsSummary",
        selCats,
        selGroups,
        selLinks,
        currentFlattened.stats.maxDepth
      );

      const dups = currentFlattened.stats.duplicateCount || 0;
      const invalid = currentFlattened.stats.skippedInvalidCount || 0;
      if (dups > 0 || invalid > 0) {
        skippedNoteEl.textContent = t("htmlImportSkippedNote", dups, invalid);
        skippedNoteEl.style.display = "block";
      } else {
        skippedNoteEl.style.display = "none";
      }
    }

    const confirmBtn = state.activeModal?.querySelector(".modal-footer .btn-primary");
    if (selGroups === 0) {
      validationMsg.style.display = "block";
      if (confirmBtn) confirmBtn.disabled = true;
    } else {
      validationMsg.style.display = "none";
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }

  function renderTree() {
    while (previewTree.firstChild) {
      previewTree.removeChild(previewTree.firstChild);
    }
    groupCheckboxes.length = 0;

    if (!currentFlattened) return;

    for (const cat of currentFlattened.categories) {
      const catBlock = document.createElement("div");
      catBlock.className = "html-import-cat-block";

      const catHeader = document.createElement("div");
      catHeader.className = "html-import-cat-header";
      const catNameSpan = document.createElement("span");
      catNameSpan.textContent = cat.name;
      const catLinkTotal = cat.groups.reduce((sum, g) => sum + g.links.length, 0);
      const catCountSpan = document.createElement("span");
      catCountSpan.className = "html-import-cat-count";
      catCountSpan.textContent = t("tabGroupLinkCount", cat.groups.length, catLinkTotal);
      catHeader.appendChild(catNameSpan);
      catHeader.appendChild(catCountSpan);
      catBlock.appendChild(catHeader);

      for (const grp of cat.groups) {
        const grpCard = document.createElement("div");
        grpCard.className = "html-import-group-card";

        const grpRow = document.createElement("label");
        grpRow.className = "html-import-group-row";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.checked = !deselectedGroupKeys.has(grp.key);
        cb.dataset.groupKey = grp.key;
        cb.addEventListener("change", () => {
          if (cb.checked) {
            deselectedGroupKeys.delete(grp.key);
          } else {
            deselectedGroupKeys.add(grp.key);
          }
          syncSelectionState();
        });
        groupCheckboxes.push(cb);

        const grpName = document.createElement("span");
        grpName.className = "html-import-group-name";
        grpName.textContent = grp.name;

        const grpPill = document.createElement("span");
        grpPill.className = "html-import-group-pill";
        grpPill.textContent = String(grp.links.length);

        grpRow.appendChild(cb);
        grpRow.appendChild(grpName);
        grpRow.appendChild(grpPill);
        grpCard.appendChild(grpRow);

        const previewList = document.createElement("div");
        previewList.className = "html-import-group-links-preview";
        const sampleLinks = grp.links.slice(0, 3);
        for (const lnk of sampleLinks) {
          const chip = document.createElement("span");
          chip.className = "html-import-link-chip";
          chip.textContent = lnk.badge ? `[${lnk.badge}] ${lnk.name}` : lnk.name;
          chip.title = lnk.url;
          previewList.appendChild(chip);
        }
        if (grp.links.length > 3) {
          const moreChip = document.createElement("span");
          moreChip.className = "html-import-link-chip is-more";
          moreChip.textContent = t("htmlImportPreviewMore", grp.links.length - 3);
          previewList.appendChild(moreChip);
        }

        grpCard.appendChild(previewList);
        catBlock.appendChild(grpCard);
      }

      previewTree.appendChild(catBlock);
    }
  }

  function refreshFlattenedPreview(resetDeselections = false) {
    const strategy = strategySelect.value;
    const isSingleTab = strategy === "single-leaf" || strategy === "single-domain";
    targetTabGroup.style.display = isSingleTab ? "flex" : "none";
    leafBadgeOpt.row.style.display = strategy === "flatten2" ? "flex" : "none";

    if (resetDeselections) {
      deselectedGroupKeys.clear();
    }

    currentFlattened = flattenHtmlBookmarks(parsed, {
      strategy,
      stripWrapperFolders: stripWrappersOpt.cb.checked,
      autoDetectBadge: autoDetectBadgeOpt.cb.checked,
      useLeafAsBadgeInFlatten2: leafBadgeOpt.cb.checked,
      targetCategoryName: targetTabInput.value
    });

    renderTree();
    syncSelectionState();
  }

  strategySelect.addEventListener("change", () => refreshFlattenedPreview(true));
  targetTabInput.addEventListener("input", () => refreshFlattenedPreview(true));
  stripWrappersOpt.cb.addEventListener("change", () => refreshFlattenedPreview(true));
  autoDetectBadgeOpt.cb.addEventListener("change", () => refreshFlattenedPreview(false));
  leafBadgeOpt.cb.addEventListener("change", () => refreshFlattenedPreview(false));

  selectAllBtn.addEventListener("click", () => {
    deselectedGroupKeys.clear();
    for (const cb of groupCheckboxes) {
      cb.checked = true;
    }
    syncSelectionState();
  });

  deselectAllBtn.addEventListener("click", () => {
    for (const cb of groupCheckboxes) {
      cb.checked = false;
      if (cb.dataset.groupKey) {
        deselectedGroupKeys.add(cb.dataset.groupKey);
      }
    }
    syncSelectionState();
  });

  openModal(
    t("htmlImportTitle"),
    container,
    async () => {
      syncSelectionState();
      if (selectedGroupKeys.size === 0) {
        return false;
      }

      try {
        const importObj = buildImportJsonFromFlattened(currentFlattened, selectedGroupKeys);
        const jsonStr = JSON.stringify(importObj);

        const preview = await generateImportPreview({
          fileContent: jsonStr,
          fileName
        });

        if (!preview.valid) {
          openImportErrorsModal(preview.errors);
          return false;
        }

        const result = await executeImport({
          importData: jsonStr,
          fileName,
          expectedPlanSignature: preview.planSignature
        });

        state.lastImportJobId = result.importJob.id;
        await initWorkbench();
        showImportSuccessUndoBanner(result.importJob);
        return true;
      } catch (err) {
        alert(`Import failed: ${err.message}`);
        return false;
      }
    },
    t("htmlImportConfirmBtn")
  );

  refreshFlattenedPreview(true);
}

function openImportErrorsModal(errors) {
  const container = document.createElement("div");
  container.className = "form-group";

  const errorTitle = document.createElement("p");
  errorTitle.className = "form-label";
  errorTitle.style.color = "var(--danger)";
  errorTitle.textContent = "The selected file is invalid and cannot be imported:";
  container.appendChild(errorTitle);

  const list = document.createElement("ul");
  list.style.paddingLeft = "20px";
  list.style.color = "var(--danger)";
  errors.forEach((err) => {
    const li = document.createElement("li");
    li.textContent = err;
    list.appendChild(li);
  });
  container.appendChild(list);

  openModal("Import Error", container, () => true, "Close");
}

function openImportPreviewModal(fileName, fileContent, preview, noticeMessage = "") {
  const container = document.createElement("div");
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.gap = "14px";

  if (noticeMessage) {
    const noticeBox = document.createElement("div");
    noticeBox.className = "error-banner";
    const noticeTxt = document.createElement("span");
    noticeTxt.style.fontSize = "13px";
    noticeTxt.textContent = noticeMessage;
    noticeBox.appendChild(noticeTxt);
    container.appendChild(noticeBox);
  }

  // Warning banner if already imported
  if (preview.alreadyImported) {
    const warnBox = document.createElement("div");
    warnBox.className = "error-banner";
    warnBox.style.background = "var(--badge-test-bg)";
    warnBox.style.borderColor = "var(--badge-test-border)";
    const warnTxt = document.createElement("span");
    warnTxt.style.color = "var(--badge-test-text)";
    warnTxt.style.fontSize = "13px";
    warnTxt.textContent = `Notice: This exact file was previously imported on ${new Date(preview.lastImportedAt).toLocaleString()}. You can still proceed if you wish.`;
    warnBox.appendChild(warnTxt);
    container.appendChild(warnBox);
  }

  // Summary Card
  const statsCard = document.createElement("div");
  statsCard.className = "preview-stats-grid";

  function addStatRow(label, value) {
    const row = document.createElement("div");
    row.className = "preview-stat-row";
    const lbl = document.createElement("span");
    lbl.textContent = label;
    const val = document.createElement("span");
    val.className = "preview-stat-val";
    val.textContent = String(value);
    row.appendChild(lbl);
    row.appendChild(val);
    statsCard.appendChild(row);
  }

  addStatRow("File Name:", fileName);
  addStatRow("Format Version:", preview.formatVersion);
  addStatRow("Total Categories in File:", preview.totalCategories);
  addStatRow("Total Groups in File:", preview.totalGroups);
  addStatRow("Total Links in File:", preview.totalLinks);
  addStatRow("Categories to Add:", preview.willAdd.categories);
  addStatRow("Categories to Merge:", preview.willMerge.categories);
  addStatRow("Groups to Add:", preview.willAdd.groups);
  addStatRow("Groups to Merge:", preview.willMerge.groups);
  addStatRow("New Links to Add:", preview.willAdd.links);
  addStatRow("Exact Duplicate Links (Skip):", preview.willSkipCount);
  addStatRow("Conflicts Detected:", preview.conflictCount);

  container.appendChild(statsCard);

  // Conflicts Section (if any) — keyed by deterministic `c.conflictKey` (e.g. "links[0]")
  const conflictResolutions = {};
  if (preview.conflictCount > 0) {
    const conflictSection = document.createElement("div");
    conflictSection.className = "form-group";

    const conflictTitle = document.createElement("label");
    conflictTitle.className = "form-label";
    conflictTitle.textContent = `${t("conflictChoiceTitle")} (${preview.conflictCount})`;
    conflictSection.appendChild(conflictTitle);

    const conflictList = document.createElement("div");
    conflictList.className = "conflict-list-container";

    preview.conflicts.forEach((c, idx) => {
      conflictResolutions[c.conflictKey] = "keep_existing";

      const card = document.createElement("div");
      card.className = "conflict-card";

      const urlSpan = document.createElement("span");
      urlSpan.className = "conflict-url";
      urlSpan.textContent = c.url;
      card.appendChild(urlSpan);

      const descSpan = document.createElement("span");
      descSpan.textContent = `Existing: "${c.existingName}" [${c.existingBadge || "no tag"}] ➔ Incoming: "${c.incomingName}" [${c.incomingBadge || "no tag"}]`;
      card.appendChild(descSpan);

      const opts = document.createElement("div");
      opts.className = "conflict-options";

      const keepExistLabel = document.createElement("label");
      const keepExistRadio = document.createElement("input");
      keepExistRadio.type = "radio";
      keepExistRadio.name = `conflict_${idx}`;
      keepExistRadio.value = "keep_existing";
      keepExistRadio.checked = true;
      keepExistRadio.addEventListener("change", () => {
        conflictResolutions[c.conflictKey] = "keep_existing";
      });
      keepExistLabel.appendChild(keepExistRadio);
      keepExistLabel.appendChild(document.createTextNode(t("keepExisting")));

      const keepBothLabel = document.createElement("label");
      const keepBothRadio = document.createElement("input");
      keepBothRadio.type = "radio";
      keepBothRadio.name = `conflict_${idx}`;
      keepBothRadio.value = "keep_both";
      keepBothRadio.addEventListener("change", () => {
        conflictResolutions[c.conflictKey] = "keep_both";
      });
      keepBothLabel.appendChild(keepBothRadio);
      keepBothLabel.appendChild(document.createTextNode(t("keepBoth")));

      opts.appendChild(keepExistLabel);
      opts.appendChild(keepBothLabel);
      card.appendChild(opts);

      conflictList.appendChild(card);
    });

    conflictSection.appendChild(conflictList);
    container.appendChild(conflictSection);
  }

  // Option to preserve pinned state from backup (defaults to false for normal append import, BMK-PIN-001)
  const pinOptRow = document.createElement("label");
  pinOptRow.className = "bg-popover-label-row";
  pinOptRow.style.padding = "4px 0";
  const preservePinnedCheckbox = document.createElement("input");
  preservePinnedCheckbox.type = "checkbox";
  preservePinnedCheckbox.id = "importPreservePinnedCheckbox";
  preservePinnedCheckbox.checked = false;
  const pinOptText = document.createElement("span");
  pinOptText.textContent = t("preservePinnedOnImport");
  pinOptRow.appendChild(preservePinnedCheckbox);
  pinOptRow.appendChild(pinOptText);
  container.appendChild(pinOptRow);

  openModal(
    t("importPreviewTitle"),
    container,
    async () => {
      try {
        const preservePinned = Boolean(preservePinnedCheckbox.checked);
        const result = await executeImport({
          importData: fileContent,
          fileName,
          conflictResolutions,
          expectedPlanSignature: preservePinned ? undefined : preview.planSignature,
          preservePinned
        });

        state.lastImportJobId = result.importJob.id;
        await initWorkbench();

        // Show Undo Banner
        showImportSuccessUndoBanner(result.importJob);

        return true;
      } catch (err) {
        if (err?.code === "PREVIEW_STALE") {
          const refreshed = await generateImportPreview({ fileContent, fileName });
          if (refreshed.valid) {
            openImportPreviewModal(fileName, fileContent, refreshed, t("previewStaleNotice"));
            return false;
          }
        }
        alert(`Import failed: ${err.message}`);
        return false;
      }
    },
    t("confirmImportBtn")
  );
}

/**
 * Safe Undo Import flow:
 * 1. Previews whether all imported items are still at revision 1 and contain no
 *    user-added children.
 * 2. If safe, executes `undoImport`.
 * 3. If blocked, displays the impact preview modal listing the modified/added
 *    items and allowing explicit snapshot restoration if desired.
 */
async function handleUndoImport(importJobId) {
  try {
    const analysis = await previewUndoImport(importJobId);
    if (analysis.canUndo) {
      await undoImport(importJobId);
      state.lastImportJobId = null;
      elements.undoBanner.style.display = "none";
      await initWorkbench();
      alert(t("undoSuccessMsg"));
      return;
    }

    const impact = analysis.snapshotId
      ? await previewSnapshotRestore(analysis.snapshotId)
      : null;
    openUndoBlockedModal(importJobId, analysis, impact);
  } catch (err) {
    alert(`Failed to undo import: ${err.message}`);
  }
}

function openUndoBlockedModal(importJobId, analysis, impact) {
  const container = document.createElement("div");
  container.style.display = "flex";
  container.style.flexDirection = "column";
  container.style.gap = "12px";

  const lead = document.createElement("p");
  lead.textContent = t("undoBlockedMsg");
  container.appendChild(lead);

  const list = document.createElement("ul");
  list.style.paddingLeft = "20px";
  for (const m of analysis.blockers.modified) {
    const li = document.createElement("li");
    li.textContent = `Modified ${m.type}: "${m.name}" (revision ${m.revision})`;
    list.appendChild(li);
  }
  for (const g of analysis.blockers.foreignGroups) {
    const li = document.createElement("li");
    li.textContent = `User-created group inside imported category: "${g.name}"`;
    list.appendChild(li);
  }
  for (const l of analysis.blockers.foreignLinks) {
    const li = document.createElement("li");
    li.textContent = `User-created link inside imported group: "${l.name}" (${l.url})`;
    list.appendChild(li);
  }
  container.appendChild(list);

  if (impact) {
    const impactNote = document.createElement("p");
    impactNote.style.color = "var(--danger)";
    impactNote.style.fontSize = "13px";
    impactNote.textContent =
      `Snapshot restore impact: will remove ${impact.categories.removed} category(ies), ` +
      `${impact.groups.removed} group(s), and ${impact.links.removed} link(s) created since the import.`;
    container.appendChild(impactNote);
  }

  openModal(
    t("undoBlockedTitle"),
    container,
    async () => {
      if (!analysis.snapshotId) return true;
      await restoreSnapshot(analysis.snapshotId, { markImportJobReverted: importJobId });
      state.lastImportJobId = null;
      elements.undoBanner.style.display = "none";
      await initWorkbench();
      return true;
    },
    t("restoreSnapshotConfirmBtn"),
    true
  );
}

function getActiveCategory() {
  if (!state.data || !state.data.categories || state.data.categories.length === 0) return null;
  return state.data.categories.find((c) => c.id === state.data.activeCategoryId) || state.data.categories[0];
}

/**
 * Check whether a bookmark link should be displayed in the current UI view (BMK-PRIV-001 & BMK-ENV-001).
 * Hidden rule ALWAYS takes strict precedence over environment filter.
 */
function isLinkVisibleInCurrentView(link) {
  if (!link || typeof link !== "object") return false;
  if (!state.showHiddenBookmarks && link.hidden === true) {
    return false;
  }
  return matchesEnvFilter(link, state.envFilter);
}

function updateEnvFilterUI() {
  const env = String(state.envFilter || "ALL").trim().toUpperCase();
  const isActive = env !== "ALL";
  if (elements.envFilterBtn) {
    elements.envFilterBtn.dataset.envFilter = env;
    elements.envFilterBtn.setAttribute("aria-pressed", isActive ? "true" : "false");
    elements.envFilterBtn.classList.toggle("is-active", isActive);
    const title = t("envFilterBtnTitle", env);
    elements.envFilterBtn.title = title;
    elements.envFilterBtn.setAttribute("aria-label", title);
  }
  if (elements.envFilterBtnText) {
    elements.envFilterBtnText.textContent = t("envFilterBtnText", env);
  }
  if (elements.resetEnvFilterText) {
    elements.resetEnvFilterText.textContent = t("envFilterResetBtn");
  }
}

function setEnvFilter(nextFilter = "ALL") {
  const normalized = String(nextFilter || "ALL").trim().toUpperCase();
  state.envFilter = ENV_FILTER_ORDER.includes(normalized) ? normalized : "ALL";
  updateEnvFilterUI();
  renderCategoryContent();
  return state.envFilter;
}

function cycleEnvFilter() {
  return setEnvFilter(getNextEnvFilter(state.envFilter));
}

function updatePrivacyToggleUI() {
  const revealed = Boolean(state.showHiddenBookmarks);
  if (elements.privacyToggleBtn) {
    elements.privacyToggleBtn.setAttribute("aria-pressed", revealed ? "true" : "false");
    elements.privacyToggleBtn.classList.toggle("is-unlocked", revealed);
    const title = revealed ? t("hideHiddenTitle") : t("showHiddenTitle");
    elements.privacyToggleBtn.title = title;
    elements.privacyToggleBtn.setAttribute("aria-label", title);
  }
  const iconTarget = elements.privacyToggleIcon || elements.privacyToggleBtn;
  if (iconTarget) {
    renderSvgIcon(iconTarget, revealed ? SVG_ICONS.unlock : SVG_ICONS.lock);
  }
}

function setShowHiddenBookmarks(visible) {
  state.showHiddenBookmarks = Boolean(visible);
  updatePrivacyToggleUI();
  renderAll(false);
  if (state.isSearchOpen) {
    refreshSearchResults();
  }
  return state.showHiddenBookmarks;
}

function toggleHiddenBookmarksVisibility() {
  return setShowHiddenBookmarks(!state.showHiddenBookmarks);
}

function createHiddenIndicatorBadge() {
  const pill = document.createElement("span");
  pill.className = "link-hidden-indicator";
  pill.title = t("hideBookmarkHint");
  const iconSpan = document.createElement("span");
  iconSpan.className = "link-hidden-indicator-icon icon-slot";
  renderSvgIcon(iconSpan, SVG_ICONS.lock);
  const textSpan = document.createElement("span");
  textSpan.className = "link-hidden-indicator-text";
  textSpan.textContent = t("hiddenBookmarkBadge");
  pill.appendChild(iconSpan);
  pill.appendChild(textSpan);
  return pill;
}

function createTempExpiryBadge(link) {
  if (!link || !link.isTemp) return null;
  const expired = isLinkExpired(link);
  const pill = document.createElement("span");
  pill.className = expired ? "link-temp-badge is-expired" : "link-temp-badge";
  if (expired) {
    pill.textContent = t("tempStashExpired");
  } else {
    const remaining = getLinkRemainingDays(link);
    pill.textContent = remaining !== null ? t("tempStashDaysLeft", remaining) : t("tempStashBadge");
  }
  return pill;
}

let workbenchToastTimer = null;
function showWorkbenchToast(message) {
  if (!message) return;
  announceA11y(message);
  const toastEl = elements.workbenchToast;
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.style.display = "block";
  if (workbenchToastTimer) {
    clearTimeout(workbenchToastTimer);
  }
  workbenchToastTimer = setTimeout(() => {
    workbenchToastTimer = null;
    if (elements.workbenchToast) {
      elements.workbenchToast.style.display = "none";
    }
  }, 4000);
}

async function handleCleanExpiredTempLinks() {
  if (!state.data) return { removedCount: 0 };
  const result = await cleanExpiredTempLinks(state.data);
  await renderCategoryContent();
  const msg = result.removedCount > 0
    ? t("cleanExpiredToast", result.removedCount)
    : t("cleanExpiredNoneToast");
  showWorkbenchToast(msg);
  return result;
}

/**
 * Switch active category without destroying tab DOM elements.
 * Preserves keyboard focus on the newly selected tab.
 */
async function switchCategory(catId, preserveFocus = false) {
  if (!state.data) return;
  state.data.activeCategoryId = catId;
  await setActiveCategory(state.data, catId);

  // Update existing category tab button states in place without recreating DOM
  const tabs = elements.categoryTabs.querySelectorAll(".category-tab");
  tabs.forEach((tab) => {
    const isActive = tab.dataset.categoryId === catId;
    tab.classList.toggle("active", isActive);
    tab.setAttribute("aria-selected", isActive ? "true" : "false");
    tab.setAttribute("tabindex", isActive ? "0" : "-1");
    if (isActive && preserveFocus) {
      tab.focus();
    }
  });

  renderCategoryContent();

  const activeTabEl = elements.categoryTabs.querySelector(`[data-category-id="${catId}"]`);
  if (activeTabEl && typeof activeTabEl.scrollIntoView === "function") {
    activeTabEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }
  updateCategoryScrollButtons();
}

// ==========================================================================
// Rendering
// ==========================================================================

async function renderAll(maintainActiveFocus = false) {
  if (!state.data) return;
  elements.mainContent?.classList.toggle("is-manage-mode", Boolean(state.isManageMode));
  renderCategoryTabs(maintainActiveFocus);
  await renderCategoryContent();
}

async function renderCategoryContent() {
  elements.mainContent?.classList.toggle("is-manage-mode", Boolean(state.isManageMode));
  renderPinnedShelf();
  renderActiveCategoryHeader();
  await renderGroups();
}

let currentDraggedPinnedId = null;

/**
 * Render the Tab-Scoped Pinned Shelf at the top of mainContent (BMK-PIN-002).
 * Scoped to the active category and respects both hidden state (BMK-PRIV-001)
 * and active environment filter (BMK-ENV-001).
 */
function renderPinnedShelf() {
  if (!elements.pinnedShelf || !state.data) return;

  const activeCat = getActiveCategory();
  const pinnedLinks = getPinnedLinks(state.data, {
    categoryId: activeCat?.id || null,
    includeHidden: Boolean(state.showHiddenBookmarks),
    envFilter: state.envFilter || "ALL"
  });
  const count = pinnedLinks.length;

  if (elements.pinnedShelfTitle) {
    elements.pinnedShelfTitle.textContent = t("pinnedShelfTitle");
  }
  if (elements.pinnedShelfCount) {
    elements.pinnedShelfCount.textContent = String(count);
  }
  if (elements.pinnedEmptyText) {
    const activeEnv = String(state.envFilter || "ALL").trim().toUpperCase();
    elements.pinnedEmptyText.textContent =
      activeEnv !== "ALL" ? t("pinnedEmptyEnvHint", activeEnv) : t("pinnedEmptyHint");
  }

  if (count === 0) {
    state.isPinnedExpanded = false;
    elements.pinnedShelf.classList.add("is-empty");
    elements.pinnedShelf.classList.remove("has-items", "is-expanded");
    if (elements.pinnedEmptyState) elements.pinnedEmptyState.style.display = "block";
    if (elements.pinnedGrid) {
      elements.pinnedGrid.style.display = "none";
      elements.pinnedGrid.innerHTML = "";
    }
    if (elements.togglePinnedExpandBtn) {
      elements.togglePinnedExpandBtn.style.display = "none";
    }
    return;
  }

  elements.pinnedShelf.classList.remove("is-empty");
  elements.pinnedShelf.classList.add("has-items");
  elements.pinnedShelf.classList.toggle("is-expanded", Boolean(state.isPinnedExpanded));

  if (elements.pinnedEmptyState) {
    elements.pinnedEmptyState.style.display = "none";
  }

  const grpMap = new Map((state.data.groups || []).map((g) => [g.id, g]));
  const catMap = new Map((state.data.categories || []).map((c) => [c.id, c]));

  if (elements.pinnedGrid) {
    elements.pinnedGrid.style.display = "grid";
    elements.pinnedGrid.innerHTML = "";

    pinnedLinks.forEach((link) => {
      const group = grpMap.get(link.groupId);
      if (!group) return;
      const category = catMap.get(group.categoryId);
      const card = createPinnedCard(link, group, category);
      elements.pinnedGrid.appendChild(card);
    });
  }

  if (elements.togglePinnedExpandBtn) {
    const showToggle = count > 6;
    elements.togglePinnedExpandBtn.style.display = showToggle ? "inline-flex" : "none";
    elements.togglePinnedExpandBtn.setAttribute(
      "aria-expanded",
      state.isPinnedExpanded ? "true" : "false"
    );
    if (elements.togglePinnedExpandText) {
      elements.togglePinnedExpandText.textContent = state.isPinnedExpanded
        ? t("collapsePinned")
        : t("showAllPinned", count);
    } else {
      elements.togglePinnedExpandBtn.textContent = state.isPinnedExpanded
        ? t("collapsePinned")
        : t("showAllPinned", count);
    }
  }
}

function createPinnedCard(link, group, category) {
  if (!group && state.data?.groups) {
    group = state.data.groups.find((g) => g.id === link.groupId) || { name: "" };
  }
  if (!category && group && state.data?.categories) {
    category = state.data.categories.find((c) => c.id === group.categoryId) || null;
  }
  const card = document.createElement("div");
  card.className = `pinned-card ${link.hidden === true ? "is-hidden-bookmark" : ""}`.trim();
  card.setAttribute("role", "listitem");
  card.dataset.pinnedLinkId = link.id;
  card.dataset.linkId = link.id;

  let hostname = "";
  try {
    hostname = new URL(link.url).hostname;
  } catch {
    hostname = link.url;
  }

  if (state.isManageMode) {
    const dragHandle = document.createElement("button");
    dragHandle.type = "button";
    dragHandle.className = "drag-handle-btn pinned-drag-handle";
    dragHandle.setAttribute("draggable", "true");
    dragHandle.setAttribute("aria-label", t("pinnedDragHandleAria", link.name));
    dragHandle.title = t("pinnedDragHandleAria", link.name);
    dragHandle.dataset.pinnedLinkId = link.id;
    renderSvgIcon(dragHandle, SVG_ICONS.dragHandle);
    setupPinnedDragEvents(dragHandle, card, link);
    card.appendChild(dragHandle);
    setupPinnedCardDropEvents(card, link);
  }

  const anchor = document.createElement("a");
  anchor.className = "pinned-card-anchor";
  anchor.href = link.url;
  anchor.title = `${link.name} (${link.url})\n${group.name}${category ? ` · ${category.name}` : ""}\n${t("openNewTabHint")}`;

  const faviconContainer = document.createElement("div");
  faviconContainer.className = "link-favicon-container pinned-favicon-container";
  const placeholder = document.createElement("div");
  placeholder.className = "link-favicon-placeholder";
  placeholder.textContent = getDomainInitial(hostname);
  faviconContainer.appendChild(placeholder);
  anchor.appendChild(faviconContainer);

  const info = document.createElement("div");
  info.className = "pinned-card-info";

  const topRow = document.createElement("div");
  topRow.className = "pinned-card-top-row";

  if (link.badge) {
    const badgeSpan = document.createElement("span");
    const lowerBadge = link.badge.toLowerCase();
    const isStandardBadge = ["local", "dev", "test", "prod"].includes(lowerBadge);
    badgeSpan.className = `link-badge ${isStandardBadge ? `badge-${lowerBadge}` : "badge-custom"}`;
    badgeSpan.textContent = link.badge;
    topRow.appendChild(badgeSpan);
  }

  const titleSpan = document.createElement("span");
  titleSpan.className = "pinned-title";
  titleSpan.textContent = link.name;
  topRow.appendChild(titleSpan);

  if (link.hidden === true) {
    topRow.appendChild(createHiddenIndicatorBadge());
  }

  info.appendChild(topRow);

  const metaRow = document.createElement("div");
  metaRow.className = "pinned-card-meta-row";

  const domainSpan = document.createElement("span");
  domainSpan.className = "pinned-domain";
  domainSpan.textContent = hostname;
  metaRow.appendChild(domainSpan);

  const sep = document.createElement("span");
  sep.className = "pinned-meta-sep";
  sep.textContent = "·";
  metaRow.appendChild(sep);

  const groupPill = document.createElement("span");
  groupPill.className = "pinned-group-pill";
  groupPill.textContent = group.name;
  metaRow.appendChild(groupPill);

  info.appendChild(metaRow);
  anchor.appendChild(info);

  anchor.addEventListener("click", (e) => {
    navigateToBookmark(link, group.id, e);
  });

  anchor.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      navigateToBookmark(link, group.id, e);
    }
  });

  card.appendChild(anchor);

  // Load local-origin favicon on demand
  loadFaviconOnDemand(card, link.url);

  // Actions container (Unpin button)
  const actions = document.createElement("div");
  actions.className = "pinned-card-actions";

  const unpinBtn = document.createElement("button");
  unpinBtn.type = "button";
  unpinBtn.className = "btn-icon pinned-unpin-btn";
  unpinBtn.setAttribute("aria-label", t("unpinLinkFor", link.name));
  unpinBtn.title = t("unpinLink");
  renderSvgIcon(unpinBtn, FEATURE_ICONS.pinFilled);
  unpinBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    try {
      await unpinLink(state.data, link.id, link.revision);
      await renderAll(false);
    } catch (err) {
      console.error("Failed to unpin link:", err);
    }
  });

  actions.appendChild(unpinBtn);
  card.appendChild(actions);

  // Full card click delegation (excluding action buttons and drag handle)
  card.addEventListener("click", (e) => {
    if (e.defaultPrevented) return;
    if (
      e.target === unpinBtn ||
      unpinBtn.contains?.(e.target) ||
      e.target?.classList?.contains("pinned-drag-handle") ||
      e.target?.closest?.(".pinned-card-actions, .pinned-drag-handle, button")
    ) {
      return;
    }
    if (e.target === anchor || anchor.contains?.(e.target)) {
      return;
    }
    navigateToBookmark(link, group.id, e);
  });

  return card;
}

function setupPinnedDragEvents(dragHandle, card, link) {
  dragHandle.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });

  dragHandle.addEventListener("dragstart", (e) => {
    currentDraggedPinnedId = link.id;
    card.classList.add("is-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", link.id);
    }
  });

  dragHandle.addEventListener("dragend", () => {
    card.classList.remove("is-dragging");
    document.querySelectorAll?.(".pinned-card")?.forEach((c) => {
      c.classList.remove("is-dragging", "drop-target-before", "drop-target-after");
    });
    currentDraggedPinnedId = null;
  });

  // Keyboard Reordering for Pinned Items (Alt+Arrow or Arrow keys on handle)
  dragHandle.addEventListener("keydown", async (e) => {
    if (
      e.key !== "ArrowUp" &&
      e.key !== "ArrowDown" &&
      e.key !== "ArrowLeft" &&
      e.key !== "ArrowRight"
    ) {
      return;
    }

    e.preventDefault();
    e.stopPropagation();

    const activeCat = getActiveCategory();
    const pinnedLinks = getPinnedLinks(state.data, {
      categoryId: activeCat?.id || null,
      includeHidden: Boolean(state.showHiddenBookmarks),
      envFilter: state.envFilter || "ALL"
    });
    const currentIndex = pinnedLinks.findIndex((l) => l.id === link.id);
    if (currentIndex === -1) return;

    const moveBackward = e.key === "ArrowUp" || e.key === "ArrowLeft";
    const targetIndex = moveBackward ? currentIndex - 1 : currentIndex + 1;
    if (targetIndex < 0 || targetIndex >= pinnedLinks.length) return;

    const [moved] = pinnedLinks.splice(currentIndex, 1);
    pinnedLinks.splice(targetIndex, 0, moved);
    const orderedIds = pinnedLinks.map((l) => l.id);

    try {
      await reorderPinnedLinks(state.data, orderedIds, activeCat?.id || null);
      announceA11y(t("pinnedMoved", moved.name, currentIndex + 1, targetIndex + 1));
      renderPinnedShelf();
      const newHandle = elements.pinnedGrid?.querySelector(
        `[data-pinned-link-id="${link.id}"] .pinned-drag-handle`
      );
      newHandle?.focus();
    } catch (err) {
      console.error("Failed to reorder pinned links via keyboard:", err);
    }
  });
}

function setupPinnedCardDropEvents(card, link) {
  card.addEventListener("dragover", (e) => {
    if (!currentDraggedPinnedId || currentDraggedPinnedId === link.id) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = "move";

    const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { left: 0, width: 100 };
    const midX = rect.left + rect.width / 2;
    if ((e.clientX || 0) < midX) {
      card.classList.add("drop-target-before");
      card.classList.remove("drop-target-after");
    } else {
      card.classList.add("drop-target-after");
      card.classList.remove("drop-target-before");
    }
  });

  card.addEventListener("dragleave", (e) => {
    if (!card.contains?.(e.relatedTarget)) {
      card.classList.remove("drop-target-before", "drop-target-after");
    }
  });

  card.addEventListener("drop", async (e) => {
    e.preventDefault();
    const sourceId =
      currentDraggedPinnedId || (e.dataTransfer ? e.dataTransfer.getData("text/plain") : null);
    card.classList.remove("drop-target-before", "drop-target-after");
    if (!sourceId || sourceId === link.id) return;

    const activeCat = getActiveCategory();
    const pinnedLinks = getPinnedLinks(state.data, {
      categoryId: activeCat?.id || null,
      includeHidden: Boolean(state.showHiddenBookmarks),
      envFilter: state.envFilter || "ALL"
    });
    const sourceIndex = pinnedLinks.findIndex((l) => l.id === sourceId);
    const targetIndex = pinnedLinks.findIndex((l) => l.id === link.id);
    if (sourceIndex === -1 || targetIndex === -1) return;

    const [moved] = pinnedLinks.splice(sourceIndex, 1);
    const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { left: 0, width: 100 };
    const insertBefore = (e.clientX ?? 0) < rect.left + rect.width / 2;
    const newTargetIndex = pinnedLinks.findIndex((l) => l.id === link.id);
    const insertIndex = insertBefore ? newTargetIndex : newTargetIndex + 1;
    pinnedLinks.splice(insertIndex, 0, moved);

    const orderedIds = pinnedLinks.map((l) => l.id);
    try {
      await reorderPinnedLinks(state.data, orderedIds, activeCat?.id || null);
      announceA11y(t("pinnedMoved", moved.name, sourceIndex + 1, insertIndex + 1));
      renderPinnedShelf();
    } catch (err) {
      console.error("Failed to reorder pinned links on drop:", err);
    }
  });
}

function renderCategoryTabs(maintainActiveFocus = false) {
  if (!elements.categoryTabs) return;
  const previouslyFocusedId = document.activeElement?.dataset?.categoryId;
  elements.categoryTabs.innerHTML = "";

  state.data.categories.forEach((cat) => {
    const isActive = cat.id === state.data.activeCategoryId;
    const tab = document.createElement("button");
    tab.className = `category-tab ${isActive ? "active" : ""}`;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-selected", isActive ? "true" : "false");
    tab.setAttribute("tabindex", isActive ? "0" : "-1");
    tab.dataset.categoryId = cat.id;
    tab.textContent = cat.name;

    tab.addEventListener("click", () => switchCategory(cat.id, false));

    tab.addEventListener("dragover", (e) => {
      if (!currentDraggedLinkId || cat.id === state.data.activeCategoryId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";

      if (!tab.classList.contains("tab-drop-hover")) {
        document.querySelectorAll?.(".category-tab.tab-drop-hover")?.forEach((el) => {
          if (el !== tab) el.classList.remove("tab-drop-hover");
        });
        tab.classList.add("tab-drop-hover");
        if (tabHoverSwitchTimer) {
          clearTimeout(tabHoverSwitchTimer);
          tabHoverSwitchTimer = null;
        }
        tabHoverSwitchTimer = setTimeout(async () => {
          tabHoverSwitchTimer = null;
          tab.classList.remove("tab-drop-hover");
          if (!currentDraggedLinkId || cat.id === state.data.activeCategoryId) return;
          try {
            await switchCategory(cat.id, false);
          } catch (err) {
            console.error("Failed to auto-switch category on drag hover:", err);
          }
        }, 350);
      }
    });

    tab.addEventListener("dragleave", (e) => {
      if (!tab.contains?.(e.relatedTarget)) {
        tab.classList.remove("tab-drop-hover");
        if (tabHoverSwitchTimer) {
          clearTimeout(tabHoverSwitchTimer);
          tabHoverSwitchTimer = null;
        }
      }
    });

    tab.addEventListener("drop", (e) => {
      if (!currentDraggedLinkId) return;
      e.preventDefault();
      tab.classList.remove("tab-drop-hover");
      clearLinkDragState();
    });

    elements.categoryTabs.appendChild(tab);

    if (maintainActiveFocus && cat.id === previouslyFocusedId) {
      setTimeout(() => tab.focus(), 0);
    }
  });

  if (elements.addCategoryBtn) {
    elements.addCategoryBtn.style.display = state.isManageMode ? "inline-flex" : "none";
  }

  const activeTabEl = elements.categoryTabs.querySelector(".category-tab.active");
  if (activeTabEl && typeof activeTabEl.scrollIntoView === "function") {
    activeTabEl.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
  }
  updateCategoryScrollButtons();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(updateCategoryScrollButtons);
  }
}

function renderActiveCategoryHeader() {
  const activeCat = getActiveCategory();
  if (!activeCat) return;

  if (elements.activeCatTitle) {
    elements.activeCatTitle.textContent = activeCat.name;
  }

  const currentGroups = state.data.groups.filter((g) => g.categoryId === activeCat.id);
  if (elements.catStatsLabel) {
    elements.catStatsLabel.textContent = `${currentGroups.length} ${currentGroups.length === 1 ? "group" : "groups"}`;
  }

  if (elements.catAdminButtons) {
    elements.catAdminButtons.style.display = state.isManageMode ? "inline-flex" : "none";
  }
  if (elements.deleteCatBtn) {
    elements.deleteCatBtn.disabled = state.data.categories.length <= 1;
  }
  if (elements.cleanExpiredBtn) {
    let showCleanExpired = false;
    if (activeCat.id === TEMP_STASH_CATEGORY_ID) {
      const catGroupIds = new Set(currentGroups.map((g) => g.id));
      const expiredCount = (state.data.links || []).filter(
        (l) => l && catGroupIds.has(l.groupId) && isLinkExpired(l)
      ).length;
      showCleanExpired = expiredCount > 0;
    }
    elements.cleanExpiredBtn.style.display = showCleanExpired ? "inline-flex" : "none";
    if (elements.cleanExpiredBtnText) {
      elements.cleanExpiredBtnText.textContent = t("cleanExpiredBtn");
    }
  }
}

async function renderGroups() {
  const activeCat = getActiveCategory();
  if (!activeCat) return;

  const sortMode = getCategorySortMode(activeCat.id);

  if (elements.sortMostUsedBtn) {
    elements.sortMostUsedBtn.setAttribute("aria-pressed", sortMode === "most_used" ? "true" : "false");
  }
  if (elements.sortRecentlyUsedBtn) {
    elements.sortRecentlyUsedBtn.setAttribute("aria-pressed", sortMode === "recently_used" ? "true" : "false");
  }
  if (elements.sortCreatedBtn) {
    elements.sortCreatedBtn.setAttribute("aria-pressed", sortMode === "created_at" ? "true" : "false");
  }
  applyGroupLayoutUI(state.groupLayout);

  const currentGroups = state.data.groups.filter((g) => g.categoryId === activeCat.id);

  if (currentGroups.length === 0) {
    elements.groupGrid.style.display = "none";
    elements.categoryEmptyState.style.display = "block";
    if (elements.envFilterEmptyState) elements.envFilterEmptyState.style.display = "none";
    return;
  }

  const activeEnv = String(state.envFilter || "ALL").trim().toUpperCase();
  const isEnvFiltering = activeEnv !== "ALL";

  if (isEnvFiltering) {
    const catGroupIds = new Set(currentGroups.map((g) => g.id));
    const matchingLinksInCat = (state.data.links || []).filter(
      (l) => l && catGroupIds.has(l.groupId) && isLinkVisibleInCurrentView(l)
    );
    if (matchingLinksInCat.length === 0) {
      elements.groupGrid.style.display = "none";
      elements.groupGrid.innerHTML = "";
      elements.categoryEmptyState.style.display = "none";
      if (elements.envFilterEmptyState) {
        elements.envFilterEmptyState.style.display = "block";
        if (elements.envFilterEmptyTitle) {
          elements.envFilterEmptyTitle.textContent = t("envFilterEmptyTitle", activeEnv);
        }
        if (elements.envFilterEmptyDesc) {
          elements.envFilterEmptyDesc.textContent = t("envFilterEmptyDesc", activeEnv);
        }
        if (elements.resetEnvFilterText) {
          elements.resetEnvFilterText.textContent = t("envFilterResetBtn");
        }
      }
      return;
    }
  }

  if (elements.envFilterEmptyState) {
    elements.envFilterEmptyState.style.display = "none";
  }

  elements.groupGrid.style.display = "grid";
  elements.categoryEmptyState.style.display = "none";
  elements.groupGrid.innerHTML = "";

  let sortedGroups = [...currentGroups];
  const metricsMap = await getGroupMetricsMap().catch(() => new Map());

  if (sortMode === "most_used") {
    sortedGroups.sort((a, b) => {
      const aMetric = metricsMap.get(a.id) || { usageCount: 0 };
      const bMetric = metricsMap.get(b.id) || { usageCount: 0 };
      const diff = (bMetric.usageCount || 0) - (aMetric.usageCount || 0);
      if (diff !== 0) return diff;
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      const createdDiff = (b.createdAt || 0) - (a.createdAt || 0);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });
  } else if (sortMode === "recently_used") {
    sortedGroups.sort((a, b) => {
      const aMetric = metricsMap.get(a.id) || { lastUsedAt: 0 };
      const bMetric = metricsMap.get(b.id) || { lastUsedAt: 0 };
      const diff = (bMetric.lastUsedAt || 0) - (aMetric.lastUsedAt || 0);
      if (diff !== 0) return diff;
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      const createdDiff = (b.createdAt || 0) - (a.createdAt || 0);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });
  } else if (sortMode === "created_at") {
    sortedGroups.sort((a, b) => {
      const diff = (b.createdAt || 0) - (a.createdAt || 0);
      if (diff !== 0) return diff;
      const orderDiff = (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
      if (orderDiff !== 0) return orderDiff;
      return a.id.localeCompare(b.id);
    });
  } else {
    // manual sort
    sortedGroups.sort((a, b) => {
      const orderDiff = (a.sortOrder ?? a.createdAt ?? 0) - (b.sortOrder ?? b.createdAt ?? 0);
      if (orderDiff !== 0) return orderDiff;
      const createdDiff = (a.createdAt || 0) - (b.createdAt || 0);
      if (createdDiff !== 0) return createdDiff;
      return a.id.localeCompare(b.id);
    });
  }

  const groupsToRender =
    isEnvFiltering && !state.isManageMode
      ? sortedGroups.filter((g) =>
          state.data.links.some((l) => l.groupId === g.id && isLinkVisibleInCurrentView(l))
        )
      : sortedGroups;

  groupsToRender.forEach((group) => {
    const groupCard = createGroupCard(group);
    elements.groupGrid.appendChild(groupCard);
  });
}

function exitAutoSortIfActive() {
  const activeCat = getActiveCategory();
  if (activeCat && getCategorySortMode(activeCat.id) !== "manual") {
    setCategorySortMode(activeCat.id, "manual");
    elements.sortMostUsedBtn?.setAttribute("aria-pressed", "false");
    elements.sortRecentlyUsedBtn?.setAttribute("aria-pressed", "false");
    elements.sortCreatedBtn?.setAttribute("aria-pressed", "false");
    announceA11y(t("switchedToManualSort"));
    return true;
  }
  return false;
}

function setupDragHandleEvents(dragHandle, card, group) {
  dragHandle.addEventListener("dragstart", (e) => {
    currentDraggedGroupId = group.id;
    card.classList.add("is-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", group.id);
    }
    exitAutoSortIfActive();
  });

  dragHandle.addEventListener("dragend", () => {
    card.classList.remove("is-dragging");
    document.querySelectorAll(".group-card").forEach((c) => {
      c.classList.remove("is-dragging", "drop-target-before", "drop-target-after");
    });
    currentDraggedGroupId = null;
  });

  // Touch Support
  dragHandle.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    currentDraggedGroupId = group.id;
    card.classList.add("is-dragging");
    exitAutoSortIfActive();
  }, { passive: true });

  dragHandle.addEventListener("touchmove", (e) => {
    if (!currentDraggedGroupId || e.touches.length !== 1) return;
    const touch = e.touches[0];
    const targetElem = document.elementFromPoint(touch.clientX, touch.clientY);
    const overCard = targetElem?.closest(".group-card");

    document.querySelectorAll(".group-card").forEach((c) => {
      if (c !== overCard) c.classList.remove("drop-target-before", "drop-target-after");
    });

    if (overCard && overCard !== card) {
      const rect = overCard.getBoundingClientRect();
      if (touch.clientY < rect.top + rect.height / 2) {
        overCard.classList.add("drop-target-before");
        overCard.classList.remove("drop-target-after");
      } else {
        overCard.classList.add("drop-target-after");
        overCard.classList.remove("drop-target-before");
      }
    }
  }, { passive: true });

  dragHandle.addEventListener("touchend", async () => {
    if (!currentDraggedGroupId) return;
    card.classList.remove("is-dragging");
    const overCard = document.querySelector(".group-card.drop-target-before, .group-card.drop-target-after");
    if (overCard && overCard !== card) {
      const isBefore = overCard.classList.contains("drop-target-before");
      overCard.classList.remove("drop-target-before", "drop-target-after");
      const targetGroupId = overCard.dataset.groupId;
      const activeCat = getActiveCategory();
      if (activeCat && targetGroupId) {
        exitAutoSortIfActive();
        const catGroups = state.data.groups
          .filter((g) => g.categoryId === activeCat.id)
          .sort((a, b) => (a.sortOrder ?? a.createdAt ?? 0) - (b.sortOrder ?? b.createdAt ?? 0));
        const sIdx = catGroups.findIndex((g) => g.id === group.id);
        const tIdx = catGroups.findIndex((g) => g.id === targetGroupId);
        if (sIdx !== -1 && tIdx !== -1) {
          const [moved] = catGroups.splice(sIdx, 1);
          const newTIdx = catGroups.findIndex((g) => g.id === targetGroupId);
          const insIdx = isBefore ? newTIdx : newTIdx + 1;
          catGroups.splice(insIdx, 0, moved);
          const orderedIds = catGroups.map((g) => g.id);
          await reorderGroups(state.data, activeCat.id, orderedIds);
          announceA11y(t("groupMoved", moved.name, sIdx + 1, insIdx + 1));
          await renderGroups();
        }
      }
    }
    document.querySelectorAll(".group-card").forEach((c) => {
      c.classList.remove("is-dragging", "drop-target-before", "drop-target-after");
    });
    currentDraggedGroupId = null;
  });

  // Keyboard Support (Alt+Arrow)
  dragHandle.addEventListener("keydown", async (e) => {
    if (!e.altKey) return;
    if (e.key !== "ArrowUp" && e.key !== "ArrowDown" && e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;

    e.preventDefault();
    const activeCat = getActiveCategory();
    if (!activeCat) return;

    exitAutoSortIfActive();

    const catGroups = state.data.groups
      .filter((g) => g.categoryId === activeCat.id)
      .sort((a, b) => (a.sortOrder ?? a.createdAt ?? 0) - (b.sortOrder ?? b.createdAt ?? 0));

    const currentIndex = catGroups.findIndex((g) => g.id === group.id);
    if (currentIndex === -1) return;

    const moveUp = e.key === "ArrowUp" || e.key === "ArrowLeft";
    const targetIndex = moveUp ? currentIndex - 1 : currentIndex + 1;

    if (targetIndex < 0 || targetIndex >= catGroups.length) {
      return;
    }

    const [movedGroup] = catGroups.splice(currentIndex, 1);
    catGroups.splice(targetIndex, 0, movedGroup);

    const orderedIds = catGroups.map((g) => g.id);
    try {
      await reorderGroups(state.data, activeCat.id, orderedIds);
      announceA11y(t("groupMoved", movedGroup.name, currentIndex + 1, targetIndex + 1));
      await renderGroups();
      const newHandle = document.querySelector(`.group-card[data-group-id="${group.id}"] .drag-handle-btn`);
      newHandle?.focus();
    } catch (err) {
      console.error("Failed to reorder groups via keyboard:", err);
    }
  });
}

function setupCardDropEvents(card, group) {
  card.addEventListener("dragover", (e) => {
    if (currentDraggedGroupId) {
      if (currentDraggedGroupId === group.id) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";

      const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { top: 0, height: 100 };
      const midY = rect.top + rect.height / 2;
      if ((e.clientY ?? 0) < midY) {
        card.classList.add("drop-target-before");
        card.classList.remove("drop-target-after");
      } else {
        card.classList.add("drop-target-after");
        card.classList.remove("drop-target-before");
      }
      return;
    }

    const hasLinkMime =
      Boolean(e.dataTransfer?.types) && Array.from(e.dataTransfer.types).includes(LINK_DRAG_MIME);
    if ((currentDraggedLinkId || hasLinkMime) && group.id !== currentDraggedLinkSourceGroupId) {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      card.classList.add("link-drop-target");
    }
  });

  card.addEventListener("dragleave", (e) => {
    if (!card.contains?.(e.relatedTarget)) {
      card.classList.remove("drop-target-before", "drop-target-after", "link-drop-target");
    }
  });

  card.addEventListener("drop", async (e) => {
    card.classList.remove("drop-target-before", "drop-target-after", "link-drop-target");

    let linkDragPayload = null;
    if (currentDraggedLinkId) {
      linkDragPayload = {
        linkId: currentDraggedLinkId,
        sourceGroupId: currentDraggedLinkSourceGroupId,
        revision: currentDraggedLinkRevision
      };
    } else if (e.dataTransfer && typeof e.dataTransfer.getData === "function") {
      const rawPayload = e.dataTransfer.getData(LINK_DRAG_MIME);
      if (rawPayload) {
        try {
          linkDragPayload = JSON.parse(rawPayload);
        } catch {}
      }
    }

    if (linkDragPayload && linkDragPayload.linkId) {
      e.preventDefault();
      e.stopPropagation?.();
      const { linkId, sourceGroupId, revision } = linkDragPayload;
      clearLinkDragState();
      if (group.id === sourceGroupId) return;

      try {
        const movedLink = await moveLink(state.data, linkId, group.id, revision);
        let removedSourceGroupName = null;

        if (sourceGroupId) {
          const remainingLinksInSource = (state.data.links || []).filter(
            (l) => l && l.groupId === sourceGroupId
          ).length;
          if (remainingLinksInSource === 0) {
            const sourceGroup = (state.data.groups || []).find((g) => g && g.id === sourceGroupId);
            removedSourceGroupName = sourceGroup?.name || "";
            await deleteGroup(state.data, sourceGroupId);
          }
        }

        await renderGroups();
        renderPinnedShelf();
        if (removedSourceGroupName !== null) {
          announceA11y(t("linkMovedAndEmptyGroupRemoved", movedLink.name, group.name, removedSourceGroupName));
        } else {
          announceA11y(t("linkMoved", movedLink.name, group.name));
        }
      } catch (err) {
        console.error("Failed to move link on drop:", err);
      }
      return;
    }

    if (!currentDraggedGroupId && !state.isManageMode) return;
    e.preventDefault();
    const sourceId = currentDraggedGroupId || (e.dataTransfer ? e.dataTransfer.getData("text/plain") : null);
    if (!sourceId || sourceId === group.id) return;

    const activeCat = getActiveCategory();
    if (!activeCat) return;

    exitAutoSortIfActive();

    const catGroups = state.data.groups
      .filter((g) => g.categoryId === activeCat.id)
      .sort((a, b) => (a.sortOrder ?? a.createdAt ?? 0) - (b.sortOrder ?? b.createdAt ?? 0));

    const sourceIndex = catGroups.findIndex((g) => g.id === sourceId);
    const targetIndex = catGroups.findIndex((g) => g.id === group.id);
    if (sourceIndex === -1 || targetIndex === -1) return;

    const [movedGroup] = catGroups.splice(sourceIndex, 1);
    const rect = card.getBoundingClientRect ? card.getBoundingClientRect() : { top: 0, height: 100 };
    const insertBefore = (e.clientY ?? 0) < rect.top + rect.height / 2;
    const newTargetIndex = catGroups.findIndex((g) => g.id === group.id);
    const insertIndex = insertBefore ? newTargetIndex : newTargetIndex + 1;
    catGroups.splice(insertIndex, 0, movedGroup);

    const orderedIds = catGroups.map((g) => g.id);
    try {
      await reorderGroups(state.data, activeCat.id, orderedIds);
      announceA11y(t("groupMoved", movedGroup.name, sourceIndex + 1, insertIndex + 1));
      await renderGroups();
    } catch (err) {
      console.error("Failed to reorder groups on drop:", err);
    }
  });
}

function createGroupCard(group) {
  const card = document.createElement("section");
  card.className = "group-card";
  card.id = `group-card-${group.id}`;
  card.dataset.groupId = group.id;
  card.setAttribute("aria-labelledby", `group-title-${group.id}`);

  // Always bind card drop events so bookmark drag-and-drop works in both Manage Mode and Shift+drag
  setupCardDropEvents(card, group);

  // Card Header
  const header = document.createElement("div");
  header.className = "group-card-header";

  const lead = document.createElement("div");
  lead.className = "group-header-lead";

  if (state.isManageMode) {
    const dragHandle = document.createElement("button");
    dragHandle.type = "button";
    dragHandle.className = "drag-handle-btn";
    dragHandle.setAttribute("draggable", "true");
    dragHandle.setAttribute("aria-label", t("dragHandleAria", group.name));
    dragHandle.title = t("dragHandleAria", group.name);
    dragHandle.dataset.groupId = group.id;
    renderSvgIcon(dragHandle, SVG_ICONS.dragHandle);

    setupDragHandleEvents(dragHandle, card, group);
    lead.appendChild(dragHandle);
  }

  const title = document.createElement("h3");
  title.id = `group-title-${group.id}`;
  title.className = "group-title";
  title.textContent = group.name;
  lead.appendChild(title);

  header.appendChild(lead);

  if (state.isManageMode) {
    const actions = document.createElement("div");
    actions.className = "group-actions";

    const addLinkBtn = document.createElement("button");
    addLinkBtn.className = "btn btn-ghost btn-sm";
    const addLinkIcon = document.createElement("span");
    addLinkIcon.className = "icon-slot";
    renderSvgIcon(addLinkIcon, SVG_ICONS.addLink);
    const addLinkText = document.createElement("span");
    addLinkText.className = "btn-text";
    addLinkText.textContent = "Link";
    addLinkBtn.appendChild(addLinkIcon);
    addLinkBtn.appendChild(addLinkText);
    addLinkBtn.title = t("addLink");
    addLinkBtn.setAttribute("aria-label", `${t("addLink")} in ${group.name}`);
    addLinkBtn.addEventListener("click", () => openAddLinkModal(group.id));

    const renameBtn = document.createElement("button");
    renameBtn.className = "btn-icon";
    renderSvgIcon(renameBtn, SVG_ICONS.edit);
    renameBtn.title = t("rename");
    renameBtn.setAttribute("aria-label", `${t("rename")} ${group.name}`);
    renameBtn.addEventListener("click", () => openRenameGroupModal(group));

    const deleteBtn = document.createElement("button");
    deleteBtn.className = "btn-icon danger";
    renderSvgIcon(deleteBtn, SVG_ICONS.trash);
    deleteBtn.title = t("delete");
    deleteBtn.setAttribute("aria-label", `${t("delete")} ${group.name}`);
    deleteBtn.addEventListener("click", () => openDeleteGroupModal(group));

    actions.appendChild(addLinkBtn);
    actions.appendChild(renameBtn);
    actions.appendChild(deleteBtn);
    header.appendChild(actions);
  }

  card.appendChild(header);

  // Card Body (Links)
  const body = document.createElement("div");
  body.className = "group-card-body";

  const groupLinks = state.data.links.filter(
    (l) => l.groupId === group.id && isLinkVisibleInCurrentView(l)
  );

  if (groupLinks.length === 0) {
    const emptyRow = document.createElement("div");
    emptyRow.className = "group-empty";

    const emptyText = document.createElement("span");
    emptyText.textContent = t("noLinksInGroup");
    emptyRow.appendChild(emptyText);

    if (state.isManageMode) {
      const quickAddBtn = document.createElement("button");
      quickAddBtn.className = "btn btn-ghost btn-sm";
      const quickAddIcon = document.createElement("span");
      quickAddIcon.className = "icon-slot";
      renderSvgIcon(quickAddIcon, SVG_ICONS.addLink);
      const quickAddText = document.createElement("span");
      quickAddText.className = "btn-text";
      quickAddText.textContent = t("addLink");
      quickAddBtn.appendChild(quickAddIcon);
      quickAddBtn.appendChild(quickAddText);
      quickAddBtn.addEventListener("click", () => openAddLinkModal(group.id));
      emptyRow.appendChild(quickAddBtn);
    }
    body.appendChild(emptyRow);
  } else {
    const list = document.createElement("ul");
    list.className = "link-list";

    groupLinks.forEach((link) => {
      const linkItem = createLinkItem(link, group);
      list.appendChild(linkItem);
    });

    body.appendChild(list);
  }

  card.appendChild(body);
  return card;
}

function getDomainInitial(hostname) {
  if (!hostname) return "?";
  let clean = String(hostname).trim();
  try {
    if (clean.includes("://")) {
      clean = new URL(clean).hostname;
    }
  } catch {
    // Ignore URL parse error
  }
  clean = clean.replace(/^www\./i, "");
  const match = clean.match(/[a-zA-Z0-9]/);
  return match ? match[0].toUpperCase() : (clean.charAt(0).toUpperCase() || "?");
}

/**
 * On-demand favicon loader (VIEW-LINK-001)
 * Strictly local origin request; never uses 3rd-party aggregators.
 */
function loadFaviconOnDemand(detailsPanel, url) {
  const container = detailsPanel.querySelector(".link-favicon-container");
  if (!container || container.dataset.loaded === "true") return;
  container.dataset.loaded = "true";

  try {
    const origin = new URL(url).origin;
    if (!origin || origin === "null") return;
    const faviconUrl = `${origin}/favicon.ico`;
    const img = document.createElement("img");
    img.className = "link-favicon-img";
    img.alt = "";
    img.width = 18;
    img.height = 18;
    img.style.display = "none";
    img.onload = () => {
      img.style.display = "inline-block";
      const placeholder = container.querySelector(".link-favicon-placeholder");
      if (placeholder) placeholder.style.display = "none";
    };
    img.onerror = () => {
      // Leave domain initial placeholder cleanly displayed
      img.remove();
    };
    img.src = faviconUrl;
    container.appendChild(img);
  } catch {
    // Keep placeholder on invalid URL
  }
}

/**
 * Updates link items expand state in-place to preserve keyboard focus.
 */
function updateGroupLinksExpandState(groupId) {
  const groupCard =
    document.getElementById(`group-card-${groupId}`) ||
    elements.groupGrid?.querySelector(`[data-group-id="${groupId}"]`);
  if (!groupCard) return;

  const currentExpandedId = state.expandedLinks.get(groupId);
  const items = groupCard.querySelectorAll(".link-item");

  items.forEach((item) => {
    const linkId = item.dataset.linkId;
    const expandBtn = item.querySelector(".link-expand-btn");
    const detailsPanel = item.querySelector(".link-details-panel");
    const linkAnchor = item.querySelector(".link-anchor");
    const linkName = item.querySelector(".link-name")?.textContent || "";

    const isThisExpanded = linkId === currentExpandedId;

    if (expandBtn) {
      expandBtn.setAttribute("aria-expanded", isThisExpanded ? "true" : "false");
      expandBtn.setAttribute(
        "aria-label",
        isThisExpanded ? t("collapseDetailsFor", linkName) : t("expandDetailsFor", linkName)
      );
      expandBtn.title = isThisExpanded ? t("collapseDetails") : t("expandDetails");
    }

    if (detailsPanel) {
      if (isThisExpanded) {
        detailsPanel.classList.add("is-expanded");
        if (linkAnchor && linkAnchor.href) {
          loadFaviconOnDemand(detailsPanel, linkAnchor.href);
        }
      } else {
        detailsPanel.classList.remove("is-expanded");
      }
    }
  });
}

/**
 * Unified bookmark navigation handler (OPEN-LINK-001 & BMK-HIT-001).
 * Never navigates in Manage Mode. Supports Ctrl/Cmd+Click/Enter for new tab.
 */
function navigateToBookmark(link, groupId, e) {
  if (state.isManageMode) {
    if (e && typeof e.preventDefault === "function") e.preventDefault();
    return false;
  }

  const openInNewTab = Boolean(e && (e.ctrlKey || e.metaKey));
  if (e && typeof e.preventDefault === "function") {
    e.preventDefault();
  }

  if (groupId) {
    recordGroupClick(groupId).catch((err) => {
      console.warn("Failed to record group click:", err);
    });
  }
  if (link?.id) {
    recordLinkClick(link.id).catch(() => {});
  }

  if (openInNewTab) {
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      chrome.tabs.create({ url: link.url, active: false });
    } else if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(link.url, "_blank");
    }
    return true;
  }

  if (typeof window !== "undefined" && window.location) {
    window.location.href = link.url;
  }
  return true;
}

function createLinkItem(link, group) {
  const item = document.createElement("li");
  item.className = `link-item ${link.hidden === true ? "is-hidden-bookmark" : ""}`.trim();
  item.dataset.linkId = link.id;
  item.dataset.groupId = group.id;
  item.setAttribute("draggable", "true");

  item.addEventListener("dragstart", (e) => {
    if (currentDraggedGroupId || currentDraggedPinnedId) return;
    if (!state.isManageMode && !e.shiftKey) return;
    e.stopPropagation?.();
    currentDraggedLinkId = link.id;
    currentDraggedLinkSourceGroupId = group.id;
    currentDraggedLinkRevision = link.revision;
    item.classList.add("is-dragging-link");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      try {
        e.dataTransfer.setData(
          LINK_DRAG_MIME,
          JSON.stringify({
            linkId: link.id,
            sourceGroupId: group.id,
            revision: link.revision
          })
        );
      } catch {}
    }
  });

  item.addEventListener("dragend", () => {
    clearLinkDragState();
  });

  const isExpanded = state.expandedLinks.get(group.id) === link.id;
  const isPinned = link.pinned === true;

  let hostname = "";
  try {
    hostname = new URL(link.url).hostname;
  } catch {
    hostname = link.url;
  }

  // Row Container (BMK-HIT-001: full row clickable, min-height 48px)
  const row = document.createElement("div");
  row.className = "link-row";

  if (state.isManageMode) {
    const linkDragHandle = document.createElement("button");
    linkDragHandle.type = "button";
    linkDragHandle.className = "link-drag-handle";
    linkDragHandle.setAttribute("aria-label", t("linkDragHandleAria", link.name));
    linkDragHandle.title = t("linkDragHandleAria", link.name);
    renderSvgIcon(linkDragHandle, SVG_ICONS.dragHandle);
    linkDragHandle.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    row.appendChild(linkDragHandle);
  }

  // Anchor spanning primary click area (Title + URL Summary + inline whitespace)
  const anchor = document.createElement("a");
  anchor.className = "link-anchor";
  anchor.href = link.url;
  anchor.title = `${link.name} (${link.url})\n${t("openNewTabHint")}`;

  // Environment badge
  if (link.badge) {
    const badgeSpan = document.createElement("span");
    const lowerBadge = link.badge.toLowerCase();
    const isStandardBadge = ["local", "dev", "test", "prod"].includes(lowerBadge);
    badgeSpan.className = `link-badge ${isStandardBadge ? `badge-${lowerBadge}` : "badge-custom"}`;
    badgeSpan.textContent = link.badge;
    anchor.appendChild(badgeSpan);
  }

  const textWrap = document.createElement("div");
  textWrap.className = "link-primary-text";

  const nameSpan = document.createElement("span");
  nameSpan.className = "link-name";
  nameSpan.textContent = link.name;
  textWrap.appendChild(nameSpan);

  const summarySpan = document.createElement("span");
  summarySpan.className = "link-url-summary";
  summarySpan.textContent = hostname;
  textWrap.appendChild(summarySpan);

  anchor.appendChild(textWrap);

  if (link.isTemp) {
    const tempPill = createTempExpiryBadge(link);
    if (tempPill) anchor.appendChild(tempPill);
  }

  if (link.hidden === true) {
    anchor.appendChild(createHiddenIndicatorBadge());
  }

  // Link open behavior strictly implementing OPEN-LINK-001, DEC-007 & BMK-HIT-001
  anchor.addEventListener("click", (e) => {
    navigateToBookmark(link, group.id, e);
  });

  anchor.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      navigateToBookmark(link, group.id, e);
    }
  });

  row.appendChild(anchor);

  // Actions Container (Pin/Unpin, Expand Button & Manage Actions)
  const actionsContainer = document.createElement("div");
  actionsContainer.className = "link-actions-container";

  // Pin / Unpin button (BMK-PIN-001)
  const pinBtn = document.createElement("button");
  pinBtn.type = "button";
  pinBtn.className = `link-pin-btn ${isPinned ? "is-pinned" : ""}`;
  pinBtn.id = `link-pin-btn-${link.id}`;
  pinBtn.setAttribute("aria-pressed", isPinned ? "true" : "false");
  pinBtn.setAttribute(
    "aria-label",
    isPinned ? t("unpinLinkFor", link.name) : t("pinLinkFor", link.name)
  );
  pinBtn.title = isPinned ? t("unpinLink") : t("pinLink");
  renderSvgIcon(pinBtn, isPinned ? FEATURE_ICONS.pinFilled : FEATURE_ICONS.pin);

  pinBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();

    try {
      await togglePinLink(state.data, link.id, link.revision);
      await renderAll(false);
    } catch (err) {
      console.error("Failed to toggle pin state:", err);
    }
  });

  actionsContainer.appendChild(pinBtn);

  // Expand / Collapse button
  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "link-expand-btn";
  expandBtn.id = `link-expand-btn-${link.id}`;
  expandBtn.setAttribute("aria-expanded", isExpanded ? "true" : "false");
  expandBtn.setAttribute("aria-controls", `link-details-${link.id}`);
  expandBtn.setAttribute(
    "aria-label",
    isExpanded ? t("collapseDetailsFor", link.name) : t("expandDetailsFor", link.name)
  );
  expandBtn.title = isExpanded ? t("collapseDetails") : t("expandDetails");

  renderSvgIcon(expandBtn, SVG_ICONS.chevronDown);

  expandBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();

    const currentlyExpandedLinkId = state.expandedLinks.get(group.id);
    if (currentlyExpandedLinkId === link.id) {
      state.expandedLinks.delete(group.id);
    } else {
      state.expandedLinks.set(group.id, link.id);
    }

    updateGroupLinksExpandState(group.id);
  });

  actionsContainer.appendChild(expandBtn);

  if (state.isManageMode) {
    const actions = document.createElement("div");
    actions.className = "link-manage-actions";

    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "btn-icon link-edit-btn";
    renderSvgIcon(editBtn, SVG_ICONS.edit);
    editBtn.title = t("edit");
    editBtn.setAttribute("aria-label", `${t("edit")} ${link.name}`);
    editBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openEditLinkModal(link);
    });

    const deleteBtn = document.createElement("button");
    deleteBtn.type = "button";
    deleteBtn.className = "btn-icon danger link-delete-btn";
    renderSvgIcon(deleteBtn, SVG_ICONS.trash);
    deleteBtn.title = t("delete");
    deleteBtn.setAttribute("aria-label", `${t("delete")} ${link.name}`);
    deleteBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openDeleteLinkModal(link);
    });

    actions.appendChild(editBtn);
    actions.appendChild(deleteBtn);
    actionsContainer.appendChild(actions);
  }

  row.appendChild(actionsContainer);

  // Full row click delegation (covers inline whitespace and padding outside action buttons)
  row.addEventListener("click", (e) => {
    if (e.defaultPrevented) return;
    if (
      e.target === actionsContainer ||
      actionsContainer.contains?.(e.target) ||
      e.target?.closest?.(".link-actions-container, button")
    ) {
      return;
    }
    if (e.target === anchor || anchor.contains?.(e.target)) {
      return;
    }
    navigateToBookmark(link, group.id, e);
  });

  row.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (
      e.target === actionsContainer ||
      actionsContainer.contains?.(e.target) ||
      e.target?.closest?.(".link-actions-container, button")
    ) {
      return;
    }
    if (e.target === anchor) return;
    navigateToBookmark(link, group.id, e);
  });

  item.appendChild(row);

  // Expandable Details Panel
  const detailsPanel = document.createElement("div");
  detailsPanel.id = `link-details-${link.id}`;
  detailsPanel.className = `link-details-panel ${isExpanded ? "is-expanded" : ""}`;
  detailsPanel.setAttribute("role", "region");
  detailsPanel.setAttribute("aria-label", `Details for ${link.name}`);

  // Header with Favicon + Hostname
  const detailHeader = document.createElement("div");
  detailHeader.className = "link-detail-header";

  const faviconContainer = document.createElement("div");
  faviconContainer.className = "link-favicon-container";

  const placeholder = document.createElement("div");
  placeholder.className = "link-favicon-placeholder";
  placeholder.textContent = getDomainInitial(hostname);
  faviconContainer.appendChild(placeholder);

  detailHeader.appendChild(faviconContainer);

  const hostSpan = document.createElement("span");
  hostSpan.className = "link-detail-host";
  hostSpan.textContent = hostname;
  detailHeader.appendChild(hostSpan);

  detailsPanel.appendChild(detailHeader);

  // Full URL row
  const urlRow = document.createElement("div");
  urlRow.className = "link-detail-row";

  const urlLabel = document.createElement("span");
  urlLabel.className = "link-detail-label";
  urlLabel.textContent = t("fullUrlLabel");
  urlRow.appendChild(urlLabel);

  const urlVal = document.createElement("a");
  urlVal.className = "link-detail-url";
  urlVal.href = link.url;
  urlVal.target = "_blank";
  urlVal.rel = "noopener noreferrer";
  urlVal.textContent = link.url;
  urlRow.appendChild(urlVal);

  detailsPanel.appendChild(urlRow);

  // Environment / Tag row (if present)
  if (link.badge) {
    const badgeRow = document.createElement("div");
    badgeRow.className = "link-detail-row";

    const badgeLabel = document.createElement("span");
    badgeLabel.className = "link-detail-label";
    badgeLabel.textContent = t("badgeLabel");
    badgeRow.appendChild(badgeLabel);

    const badgeVal = document.createElement("span");
    const lowerBadge = link.badge.toLowerCase();
    const isStandardBadge = ["local", "dev", "test", "prod"].includes(lowerBadge);
    badgeVal.className = `link-badge ${isStandardBadge ? `badge-${lowerBadge}` : "badge-custom"}`;
    badgeVal.textContent = link.badge;
    badgeVal.style.alignSelf = "flex-start";
    badgeRow.appendChild(badgeVal);

    detailsPanel.appendChild(badgeRow);
  }

  // Load favicon if already expanded
  if (isExpanded) {
    loadFaviconOnDemand(detailsPanel, link.url);
  }

  item.appendChild(detailsPanel);
  return item;
}

// ==========================================================================
// Accessible Modal Dialogs
// ==========================================================================

function openModal(titleText, contentEl, onConfirm, confirmBtnText = t("save"), isDanger = false) {
  closeModal();

  const backdrop = document.createElement("div");
  backdrop.className = "modal-backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", titleText);

  const dialog = document.createElement("div");
  dialog.className = "modal-dialog";

  // Header
  const header = document.createElement("div");
  header.className = "modal-header";
  const title = document.createElement("h3");
  title.className = "modal-title";
  title.textContent = titleText;
  const closeBtn = document.createElement("button");
  closeBtn.className = "btn-icon modal-close-btn";
  closeBtn.setAttribute("aria-label", t("close") || "Close");
  closeBtn.title = t("close") || "Close";
  renderSvgIcon(closeBtn, SVG_ICONS.close);
  closeBtn.addEventListener("click", closeModal);
  header.appendChild(title);
  header.appendChild(closeBtn);
  dialog.appendChild(header);

  // Body
  const body = document.createElement("div");
  body.className = "modal-body";
  body.appendChild(contentEl);
  dialog.appendChild(body);

  // Footer
  const footer = document.createElement("div");
  footer.className = "modal-footer";

  const cancelBtn = document.createElement("button");
  cancelBtn.className = "btn btn-secondary";
  cancelBtn.textContent = t("cancel");
  cancelBtn.addEventListener("click", closeModal);

  const confirmBtn = document.createElement("button");
  confirmBtn.className = `btn ${isDanger ? "btn-danger" : "btn-primary"}`;
  confirmBtn.textContent = confirmBtnText;

  confirmBtn.addEventListener("click", async () => {
    try {
      const shouldClose = await onConfirm();
      if (shouldClose !== false) {
        closeModal();
      }
    } catch (err) {
      console.error("Modal confirm error:", err);
    }
  });

  footer.appendChild(cancelBtn);
  footer.appendChild(confirmBtn);
  dialog.appendChild(footer);

  backdrop.appendChild(dialog);
  elements.modalContainer.innerHTML = "";
  elements.modalContainer.appendChild(backdrop);
  elements.modalContainer.style.display = "block";
  state.activeModal = backdrop;

  // Trap focus & Escape
  backdrop.addEventListener("keydown", (e) => {
    handleModalKeydown(dialog, e, closeModal);
  });

  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) {
      closeModal();
    }
  });

  const initialInput = dialog.querySelector("input, button");
  if (initialInput) {
    setTimeout(() => initialInput.focus(), 50);
  }
}

function closeModal() {
  elements.modalContainer.innerHTML = "";
  elements.modalContainer.style.display = "none";
  state.activeModal = null;
}

// ==========================================================================
// Category Modals (Safe DOM construction, zero raw innerHTML)
// ==========================================================================

function openAddCategoryModal() {
  const container = document.createElement("div");
  const formGroup = document.createElement("div");
  formGroup.className = "form-group";

  const label = document.createElement("label");
  label.className = "form-label";
  label.htmlFor = "newCatName";
  label.textContent = t("nameLabel");

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "newCatName";
  nameInput.className = "form-input";
  nameInput.placeholder = "e.g. Personal Tools";

  const errorEl = document.createElement("span");
  errorEl.className = "form-error-msg";
  errorEl.style.display = "none";

  formGroup.appendChild(label);
  formGroup.appendChild(nameInput);
  formGroup.appendChild(errorEl);
  container.appendChild(formGroup);

  openModal(t("addCategory"), container, async () => {
    const nameVal = nameInput.value.trim();
    if (!nameVal) {
      nameInput.classList.add("has-error");
      errorEl.textContent = t("fieldRequired");
      errorEl.style.display = "block";
      nameInput.focus();
      return false;
    }

    try {
      await addCategory(state.data, nameVal);
      renderAll(true);
      return true;
    } catch (err) {
      nameInput.classList.add("has-error");
      errorEl.textContent = `${t("saveFailedMsg")} (${err.message})`;
      errorEl.style.display = "block";
      return false;
    }
  });
}

function openRenameCategoryModal(cat) {
  const container = document.createElement("div");
  const formGroup = document.createElement("div");
  formGroup.className = "form-group";

  const label = document.createElement("label");
  label.className = "form-label";
  label.htmlFor = "renameCatName";
  label.textContent = t("nameLabel");

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "renameCatName";
  nameInput.className = "form-input";
  nameInput.value = cat.name;

  const errorEl = document.createElement("span");
  errorEl.className = "form-error-msg";
  errorEl.style.display = "none";

  formGroup.appendChild(label);
  formGroup.appendChild(nameInput);
  formGroup.appendChild(errorEl);
  container.appendChild(formGroup);

  openModal(t("rename"), container, async () => {
    const nameVal = nameInput.value.trim();
    if (!nameVal) {
      nameInput.classList.add("has-error");
      errorEl.textContent = t("fieldRequired");
      errorEl.style.display = "block";
      nameInput.focus();
      return false;
    }

    try {
      await renameCategory(state.data, cat.id, nameVal, cat.revision);
      renderAll(true);
      return true;
    } catch (err) {
      nameInput.classList.add("has-error");
      if (err.code === "CONFLICT") {
        errorEl.textContent = t("revisionConflictMsg");
      } else {
        errorEl.textContent = `${t("saveFailedMsg")} (${err.message})`;
      }
      errorEl.style.display = "block";
      return false;
    }
  });
}

function openDeleteCategoryModal(cat) {
  if (state.data.categories.length <= 1) {
    alert(t("cannotDeleteLastCat"));
    return;
  }

  const groupsInCat = state.data.groups.filter((g) => g.categoryId === cat.id);
  const groupIds = new Set(groupsInCat.map((g) => g.id));
  const linksInCat = state.data.links.filter((l) => groupIds.has(l.groupId));

  const container = document.createElement("div");
  container.className = "delete-impact-summary";
  container.textContent = t("categoryDeleteConfirm", cat.name, groupsInCat.length, linksInCat.length);

  openModal(
    t("deleteCategoryTitle"),
    container,
    async () => {
      try {
        await deleteCategory(state.data, cat.id);
        renderAll(true);
        return true;
      } catch (err) {
        alert(`Delete failed: ${err.message}`);
        return false;
      }
    },
    t("confirmDelete"),
    true
  );
}

// ==========================================================================
// Group Modals
// ==========================================================================

function openAddGroupModal(categoryId) {
  const container = document.createElement("div");
  const formGroup = document.createElement("div");
  formGroup.className = "form-group";

  const label = document.createElement("label");
  label.className = "form-label";
  label.htmlFor = "newGroupName";
  label.textContent = t("nameLabel");

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "newGroupName";
  nameInput.className = "form-input";
  nameInput.placeholder = "e.g. Order Service";

  const errorEl = document.createElement("span");
  errorEl.className = "form-error-msg";
  errorEl.style.display = "none";

  formGroup.appendChild(label);
  formGroup.appendChild(nameInput);
  formGroup.appendChild(errorEl);
  container.appendChild(formGroup);

  openModal(t("addGroup"), container, async () => {
    const nameVal = nameInput.value.trim();
    if (!nameVal) {
      nameInput.classList.add("has-error");
      errorEl.textContent = t("fieldRequired");
      errorEl.style.display = "block";
      nameInput.focus();
      return false;
    }

    try {
      await addGroup(state.data, categoryId, nameVal);
      renderCategoryContent();
      return true;
    } catch (err) {
      nameInput.classList.add("has-error");
      errorEl.textContent = `${t("saveFailedMsg")} (${err.message})`;
      errorEl.style.display = "block";
      return false;
    }
  });
}

function openRenameGroupModal(group) {
  const container = document.createElement("div");
  const formGroup = document.createElement("div");
  formGroup.className = "form-group";

  const label = document.createElement("label");
  label.className = "form-label";
  label.htmlFor = "renameGroupName";
  label.textContent = t("nameLabel");

  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "renameGroupName";
  nameInput.className = "form-input";
  nameInput.value = group.name;

  const errorEl = document.createElement("span");
  errorEl.className = "form-error-msg";
  errorEl.style.display = "none";

  formGroup.appendChild(label);
  formGroup.appendChild(nameInput);
  formGroup.appendChild(errorEl);
  container.appendChild(formGroup);

  openModal(t("rename"), container, async () => {
    const nameVal = nameInput.value.trim();
    if (!nameVal) {
      nameInput.classList.add("has-error");
      errorEl.textContent = t("fieldRequired");
      errorEl.style.display = "block";
      nameInput.focus();
      return false;
    }

    try {
      await renameGroup(state.data, group.id, nameVal, group.revision);
      renderCategoryContent();
      return true;
    } catch (err) {
      nameInput.classList.add("has-error");
      if (err.code === "CONFLICT") {
        errorEl.textContent = t("revisionConflictMsg");
      } else {
        errorEl.textContent = `${t("saveFailedMsg")} (${err.message})`;
      }
      errorEl.style.display = "block";
      return false;
    }
  });
}

function openDeleteGroupModal(group) {
  const linksInGroup = state.data.links.filter((l) => l.groupId === group.id);

  const container = document.createElement("div");
  container.className = "delete-impact-summary";
  container.textContent = t("groupDeleteConfirm", group.name, linksInGroup.length);

  openModal(
    t("deleteGroupTitle"),
    container,
    async () => {
      try {
        await deleteGroup(state.data, group.id);
        renderCategoryContent();
        return true;
      } catch (err) {
        alert(`Delete failed: ${err.message}`);
        return false;
      }
    },
    t("confirmDelete"),
    true
  );
}

// ==========================================================================
// Link Modals
// ==========================================================================

function openAddLinkModal(groupId) {
  const container = document.createElement("div");

  // Name Field
  const nameGroup = document.createElement("div");
  nameGroup.className = "form-group";
  const nameLabel = document.createElement("label");
  nameLabel.className = "form-label";
  nameLabel.htmlFor = "newLinkName";
  nameLabel.textContent = t("nameLabel");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "newLinkName";
  nameInput.className = "form-input";
  nameInput.placeholder = "e.g. Frontend App";
  const nameError = document.createElement("span");
  nameError.className = "form-error-msg";
  nameError.style.display = "none";
  nameGroup.appendChild(nameLabel);
  nameGroup.appendChild(nameInput);
  nameGroup.appendChild(nameError);
  container.appendChild(nameGroup);

  // URL Field
  const urlGroup = document.createElement("div");
  urlGroup.className = "form-group";
  const urlLabel = document.createElement("label");
  urlLabel.className = "form-label";
  urlLabel.htmlFor = "newLinkUrl";
  urlLabel.textContent = t("urlLabel");
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.id = "newLinkUrl";
  urlInput.className = "form-input";
  urlInput.placeholder = "https://";
  const urlError = document.createElement("span");
  urlError.className = "form-error-msg";
  urlError.style.display = "none";
  urlGroup.appendChild(urlLabel);
  urlGroup.appendChild(urlInput);
  urlGroup.appendChild(urlError);
  container.appendChild(urlGroup);

  // Badge Field
  const badgeGroup = document.createElement("div");
  badgeGroup.className = "form-group";
  const badgeLabel = document.createElement("label");
  badgeLabel.className = "form-label";
  badgeLabel.textContent = `${t("badgeLabel")} (${t("optional")})`;
  badgeGroup.appendChild(badgeLabel);

  const presetRow = document.createElement("div");
  presetRow.className = "badge-selector-row";

  const customBadgeInput = document.createElement("input");
  customBadgeInput.type = "text";
  customBadgeInput.className = "form-input";
  customBadgeInput.style.marginTop = "6px";
  customBadgeInput.placeholder = t("customBadgePlaceholder");

  DEFAULT_BADGES.forEach((b) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "badge-preset-btn";
    btn.textContent = b.label;
    btn.addEventListener("click", () => {
      customBadgeInput.value = b.label;
      presetRow.querySelectorAll(".badge-preset-btn").forEach((p) => p.classList.remove("selected"));
      btn.classList.add("selected");
    });
    presetRow.appendChild(btn);
  });

  badgeGroup.appendChild(presetRow);
  badgeGroup.appendChild(customBadgeInput);
  container.appendChild(badgeGroup);

  // Private / Hidden Bookmark Field (BMK-PRIV-001)
  const hiddenGroup = document.createElement("div");
  hiddenGroup.className = "form-group form-group-checkbox";
  const hiddenLabelWrap = document.createElement("label");
  hiddenLabelWrap.className = "form-checkbox-label";
  hiddenLabelWrap.htmlFor = "newLinkHiddenCheckbox";
  const hiddenCheckbox = document.createElement("input");
  hiddenCheckbox.type = "checkbox";
  hiddenCheckbox.id = "newLinkHiddenCheckbox";
  hiddenCheckbox.className = "form-checkbox";
  hiddenCheckbox.checked = false;
  const hiddenTextSpan = document.createElement("span");
  hiddenTextSpan.textContent = t("hideBookmarkLabel");
  hiddenLabelWrap.appendChild(hiddenCheckbox);
  hiddenLabelWrap.appendChild(hiddenTextSpan);
  const hiddenHint = document.createElement("span");
  hiddenHint.className = "form-hint";
  hiddenHint.textContent = t("hideBookmarkHint");
  hiddenGroup.appendChild(hiddenLabelWrap);
  hiddenGroup.appendChild(hiddenHint);
  container.appendChild(hiddenGroup);

  openModal(t("addLink"), container, async () => {
    let hasError = false;
    const nameVal = nameInput.value.trim();
    const urlVal = urlInput.value.trim();
    const badgeVal = customBadgeInput.value.trim();
    const hiddenVal = Boolean(hiddenCheckbox.checked);

    if (!nameVal) {
      nameInput.classList.add("has-error");
      nameError.textContent = t("fieldRequired");
      nameError.style.display = "block";
      hasError = true;
    } else {
      nameInput.classList.remove("has-error");
      nameError.style.display = "none";
    }

    if (!isValidUrl(urlVal)) {
      urlInput.classList.add("has-error");
      urlError.textContent = t("invalidUrl");
      urlError.style.display = "block";
      hasError = true;
    } else {
      urlInput.classList.remove("has-error");
      urlError.style.display = "none";
    }

    if (hasError) return false;

    try {
      await addLink(state.data, groupId, { name: nameVal, url: urlVal, badge: badgeVal, hidden: hiddenVal });
      renderCategoryContent();
      return true;
    } catch (err) {
      nameError.textContent = `${t("saveFailedMsg")} (${err.message})`;
      nameError.style.display = "block";
      return false;
    }
  });
}

function openEditLinkModal(link) {
  const container = document.createElement("div");

  // Name Field
  const nameGroup = document.createElement("div");
  nameGroup.className = "form-group";
  const nameLabel = document.createElement("label");
  nameLabel.className = "form-label";
  nameLabel.htmlFor = "editLinkName";
  nameLabel.textContent = t("nameLabel");
  const nameInput = document.createElement("input");
  nameInput.type = "text";
  nameInput.id = "editLinkName";
  nameInput.className = "form-input";
  nameInput.value = link.name;
  const nameError = document.createElement("span");
  nameError.className = "form-error-msg";
  nameError.style.display = "none";
  nameGroup.appendChild(nameLabel);
  nameGroup.appendChild(nameInput);
  nameGroup.appendChild(nameError);
  container.appendChild(nameGroup);

  // URL Field
  const urlGroup = document.createElement("div");
  urlGroup.className = "form-group";
  const urlLabel = document.createElement("label");
  urlLabel.className = "form-label";
  urlLabel.htmlFor = "editLinkUrl";
  urlLabel.textContent = t("urlLabel");
  const urlInput = document.createElement("input");
  urlInput.type = "url";
  urlInput.id = "editLinkUrl";
  urlInput.className = "form-input";
  urlInput.value = link.url;
  const urlError = document.createElement("span");
  urlError.className = "form-error-msg";
  urlError.style.display = "none";
  urlGroup.appendChild(urlLabel);
  urlGroup.appendChild(urlInput);
  urlGroup.appendChild(urlError);
  container.appendChild(urlGroup);

  // Workspace Tab & Group Selectors (Cascading)
  const currentGroup = (state.data?.groups || []).find((g) => g.id === link.groupId);
  const currentCategoryId =
    currentGroup?.categoryId || getActiveCategory()?.id || state.data?.categories?.[0]?.id || "";

  const categoryFieldGroup = document.createElement("div");
  categoryFieldGroup.className = "form-group";
  const categoryLabel = document.createElement("label");
  categoryLabel.className = "form-label";
  categoryLabel.htmlFor = "editLinkCategorySelect";
  categoryLabel.textContent = t("editLinkCategoryLabel");
  const categorySelect = document.createElement("select");
  categorySelect.id = "editLinkCategorySelect";
  categorySelect.className = "form-input";
  (state.data?.categories || []).forEach((cat) => {
    const opt = document.createElement("option");
    opt.value = cat.id;
    opt.textContent = cat.name;
    categorySelect.appendChild(opt);
  });
  categorySelect.value = currentCategoryId;
  categoryFieldGroup.appendChild(categoryLabel);
  categoryFieldGroup.appendChild(categorySelect);
  container.appendChild(categoryFieldGroup);

  const groupFieldGroup = document.createElement("div");
  groupFieldGroup.className = "form-group";
  const groupLabel = document.createElement("label");
  groupLabel.className = "form-label";
  groupLabel.htmlFor = "editLinkGroupSelect";
  groupLabel.textContent = t("editLinkGroupLabel");
  const groupSelect = document.createElement("select");
  groupSelect.id = "editLinkGroupSelect";
  groupSelect.className = "form-input";
  const groupError = document.createElement("span");
  groupError.className = "form-error-msg";
  groupError.style.display = "none";

  function populateEditGroupSelect(catId, preferredGroupId = null) {
    groupSelect.innerHTML = "";
    const catGroups = (state.data?.groups || [])
      .filter((g) => g.categoryId === catId)
      .sort((a, b) => (a.sortOrder ?? a.createdAt ?? 0) - (b.sortOrder ?? b.createdAt ?? 0));

    if (catGroups.length === 0) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = t("noGroupsInCat");
      groupSelect.appendChild(opt);
      groupSelect.value = "";
      groupSelect.disabled = true;
    } else {
      catGroups.forEach((g) => {
        const opt = document.createElement("option");
        opt.value = g.id;
        opt.textContent = g.name;
        groupSelect.appendChild(opt);
      });
      groupSelect.disabled = false;
      if (preferredGroupId && catGroups.some((g) => g.id === preferredGroupId)) {
        groupSelect.value = preferredGroupId;
      } else {
        groupSelect.value = catGroups[0].id;
      }
    }
  }

  populateEditGroupSelect(currentCategoryId, link.groupId);
  categorySelect.addEventListener("change", () => {
    groupError.style.display = "none";
    populateEditGroupSelect(categorySelect.value);
  });

  groupFieldGroup.appendChild(groupLabel);
  groupFieldGroup.appendChild(groupSelect);
  groupFieldGroup.appendChild(groupError);
  container.appendChild(groupFieldGroup);

  // Badge Field
  const badgeGroup = document.createElement("div");
  badgeGroup.className = "form-group";
  const badgeLabel = document.createElement("label");
  badgeLabel.className = "form-label";
  badgeLabel.textContent = `${t("badgeLabel")} (${t("optional")})`;
  badgeGroup.appendChild(badgeLabel);

  const presetRow = document.createElement("div");
  presetRow.className = "badge-selector-row";

  const customBadgeInput = document.createElement("input");
  customBadgeInput.type = "text";
  customBadgeInput.className = "form-input";
  customBadgeInput.style.marginTop = "6px";
  customBadgeInput.value = link.badge || "";
  customBadgeInput.placeholder = t("customBadgePlaceholder");

  DEFAULT_BADGES.forEach((b) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `badge-preset-btn ${link.badge === b.label ? "selected" : ""}`;
    btn.textContent = b.label;
    btn.addEventListener("click", () => {
      customBadgeInput.value = b.label;
      presetRow.querySelectorAll(".badge-preset-btn").forEach((p) => p.classList.remove("selected"));
      btn.classList.add("selected");
    });
    presetRow.appendChild(btn);
  });

  badgeGroup.appendChild(presetRow);
  badgeGroup.appendChild(customBadgeInput);
  container.appendChild(badgeGroup);

  // Private / Hidden Bookmark Field (BMK-PRIV-001)
  const hiddenGroup = document.createElement("div");
  hiddenGroup.className = "form-group form-group-checkbox";
  const hiddenLabelWrap = document.createElement("label");
  hiddenLabelWrap.className = "form-checkbox-label";
  hiddenLabelWrap.htmlFor = "editLinkHiddenCheckbox";
  const hiddenCheckbox = document.createElement("input");
  hiddenCheckbox.type = "checkbox";
  hiddenCheckbox.id = "editLinkHiddenCheckbox";
  hiddenCheckbox.className = "form-checkbox";
  hiddenCheckbox.checked = Boolean(link.hidden);
  const hiddenTextSpan = document.createElement("span");
  hiddenTextSpan.textContent = t("hideBookmarkLabel");
  hiddenLabelWrap.appendChild(hiddenCheckbox);
  hiddenLabelWrap.appendChild(hiddenTextSpan);
  const hiddenHint = document.createElement("span");
  hiddenHint.className = "form-hint";
  hiddenHint.textContent = t("hideBookmarkHint");
  hiddenGroup.appendChild(hiddenLabelWrap);
  hiddenGroup.appendChild(hiddenHint);
  container.appendChild(hiddenGroup);

  openModal(t("edit"), container, async () => {
    let hasError = false;
    const nameVal = nameInput.value.trim();
    const urlVal = urlInput.value.trim();
    const badgeVal = customBadgeInput.value.trim();
    const hiddenVal = Boolean(hiddenCheckbox.checked);
    const targetGroupId = groupSelect.value;

    if (!nameVal) {
      nameInput.classList.add("has-error");
      nameError.textContent = t("fieldRequired");
      nameError.style.display = "block";
      hasError = true;
    } else {
      nameInput.classList.remove("has-error");
      nameError.style.display = "none";
    }

    if (!isValidUrl(urlVal)) {
      urlInput.classList.add("has-error");
      urlError.textContent = t("invalidUrl");
      urlError.style.display = "block";
      hasError = true;
    } else {
      urlInput.classList.remove("has-error");
      urlError.style.display = "none";
    }

    if (!targetGroupId) {
      groupSelect.classList.add("has-error");
      groupError.textContent = t("fieldRequired");
      groupError.style.display = "block";
      hasError = true;
    } else {
      groupSelect.classList.remove("has-error");
      groupError.style.display = "none";
    }

    if (hasError) return false;

    try {
      const updated = await editLink(
        state.data,
        link.id,
        { name: nameVal, url: urlVal, badge: badgeVal, hidden: hiddenVal },
        link.revision
      );
      if (targetGroupId && targetGroupId !== link.groupId) {
        await moveLink(state.data, link.id, targetGroupId, updated.revision);
      }
      await renderCategoryContent();
      return true;
    } catch (err) {
      if (err.code === "CONFLICT") {
        urlError.textContent = t("revisionConflictMsg");
      } else {
        urlError.textContent = `${t("saveFailedMsg")} (${err.message})`;
      }
      urlError.style.display = "block";
      return false;
    }
  });
}

function openDeleteLinkModal(link) {
  const container = document.createElement("div");
  container.className = "delete-impact-summary";
  container.textContent = t("linkDeleteConfirm", link.name, link.url);

  openModal(
    t("deleteLinkTitle"),
    container,
    async () => {
      try {
        await deleteLink(state.data, link.id);
        renderCategoryContent();
        return true;
      } catch (err) {
        alert(`Delete failed: ${err.message}`);
        return false;
      }
    },
    t("confirmDelete"),
    true
  );
}

// ==========================================================================
// Feature 3: Centralized Spotlight Search (BMK-SEARCH-001)
// ==========================================================================

let searchRequestSeq = 0;

async function openSearchModal(initialQuery = "", triggerElement = null) {
  if (!state.isSearchOpen) {
    state.searchTriggerElement =
      triggerElement ||
      (typeof document !== "undefined" ? document.activeElement : null);
  }

  state.isSearchOpen = true;
  state.searchQuery = initialQuery;
  state.searchSelectedIndex = 0;

  if (elements.openSearchBtn) {
    elements.openSearchBtn.setAttribute("aria-expanded", "true");
  }

  if (elements.searchOverlay) {
    elements.searchOverlay.style.display = "flex";
  }

  if (elements.searchInput) {
    elements.searchInput.value = initialQuery;
    if (typeof elements.searchInput.focus === "function") {
      elements.searchInput.focus();
    }
  }

  await refreshSearchResults();

  if (state.isSearchOpen && elements.searchInput && typeof elements.searchInput.focus === "function") {
    elements.searchInput.focus();
  }
}

function closeSearchModal() {
  searchRequestSeq++;
  const wasOpen = state.isSearchOpen;
  state.isSearchOpen = false;

  if (elements.searchInput && typeof elements.searchInput.blur === "function") {
    elements.searchInput.blur();
  }

  if (elements.searchOverlay) {
    elements.searchOverlay.style.display = "none";
  }

  if (elements.openSearchBtn) {
    elements.openSearchBtn.setAttribute("aria-expanded", "false");
  }

  const prev = state.searchTriggerElement;
  state.searchTriggerElement = null;
  if (wasOpen && prev && typeof prev.focus === "function") {
    prev.focus();
  }
}

let dictFetchedModelsCache = [];
let dictCurrentTierFilter = "all";

function updateTierFilterButtons(tier) {
  if (!elements.dictModelTierFilterGroup) return;
  const buttons = elements.dictModelTierFilterGroup.querySelectorAll(".dict-tier-btn");
  buttons.forEach((btn) => {
    const isActive = btn.dataset.tier === tier;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-pressed", String(isActive));
  });
}

function syncModelSelectToInput(selectEl, val) {
  if (!selectEl) return;
  if (!val) {
    selectEl.selectedIndex = 0;
    return;
  }
  const hasOption = Array.from(selectEl.options).some((opt) => opt.value === val);
  if (hasOption) {
    selectEl.value = val;
  } else if (selectEl.options.length > 0 && selectEl.options[0].value === "") {
    selectEl.selectedIndex = 0;
  }
}

function populateDictModelSelect(selectEl, inputEl, models, tierFilter) {
  if (!selectEl) return;
  selectEl.replaceChildren();
  if (!Array.isArray(models) || models.length === 0) {
    selectEl.style.display = "none";
    return;
  }

  const filtered = filterModelsByTier(models, tierFilter);
  if (filtered.length === 0) {
    const emptyOpt = document.createElement("option");
    emptyOpt.value = "";
    emptyOpt.disabled = true;
    emptyOpt.selected = true;
    emptyOpt.textContent = t("dictAiModelsFilteredEmpty");
    selectEl.appendChild(emptyOpt);
    selectEl.style.display = "block";
    return;
  }

  const currentVal = inputEl?.value.trim() || "";
  const hasMatch = filtered.some((m) => m.id === currentVal);
  if (!hasMatch) {
    const placeholderOpt = document.createElement("option");
    placeholderOpt.value = "";
    placeholderOpt.disabled = true;
    placeholderOpt.selected = true;
    placeholderOpt.textContent = currentVal ? `${currentVal}` : "—";
    selectEl.appendChild(placeholderOpt);
  }

  for (const m of filtered) {
    const opt = document.createElement("option");
    opt.value = m.id;
    const tierTag = m.tier === "free" ? t("dictModelTierFreeTag") : t("dictModelTierPaidTag");
    const namePart = m.displayName && m.displayName !== m.id ? `${m.displayName} (${m.id})` : m.id;
    const prefix = m.quotaStatus === "verified" ? "✓ " : "";
    const suffix = m.quotaStatus === "unavailable" ? ` — ✗ ${t("dictModelNoQuotaTag")}` : "";
    opt.textContent = `${prefix}[${tierTag}] ${namePart}${suffix}`;
    selectEl.appendChild(opt);
  }

  selectEl.style.display = "block";
  if (hasMatch) {
    selectEl.value = currentVal;
  }
}

function refreshDictModelDropdowns() {
  populateDictModelSelect(
    elements.dictAiModelSelect,
    elements.dictAiModelInput,
    dictFetchedModelsCache,
    dictCurrentTierFilter
  );
  populateDictModelSelect(
    elements.dictTranslateModelSelect,
    elements.dictTranslateModelInput,
    dictFetchedModelsCache,
    dictCurrentTierFilter
  );
}

const DEFAULT_TTS_SERVER_VOICES = [
  { id: "af_heart", name: "af_heart", overall_grade: "", langGroup: "en" },
  { id: "af_bella", name: "af_bella", overall_grade: "", langGroup: "en" },
  { id: "am_adam", name: "am_adam", overall_grade: "", langGroup: "en" },
  { id: "bf_emma", name: "bf_emma", overall_grade: "", langGroup: "en" },
  { id: "bm_george", name: "bm_george", overall_grade: "", langGroup: "en" },
  { id: "jf_alpha", name: "jf_alpha", overall_grade: "", langGroup: "ja" },
  { id: "jf_gongitsune", name: "jf_gongitsune", overall_grade: "", langGroup: "ja" },
  { id: "jf_nezumi", name: "jf_nezumi", overall_grade: "", langGroup: "ja" },
  { id: "jf_tebukuro", name: "jf_tebukuro", overall_grade: "", langGroup: "ja" },
  { id: "jm_kumo", name: "jm_kumo", overall_grade: "", langGroup: "ja" }
];

let dictTtsFetchedVoicesCache = [];
let dictTtsTestAudio = null;

function stopDictTtsTestPlayback() {
  if (dictTtsTestAudio) {
    try {
      dictTtsTestAudio.pause();
    } catch {}
    dictTtsTestAudio = null;
  }
  try {
    if (typeof window !== "undefined" && window.speechSynthesis?.cancel) {
      window.speechSynthesis.cancel();
    }
  } catch {}
}

function updateTtsEngineVisibility(engine) {
  const isServer = engine === "server";
  if (elements.dictTtsBrowserFields) {
    elements.dictTtsBrowserFields.style.display = isServer ? "none" : "flex";
  }
  if (elements.dictTtsServerFields) {
    elements.dictTtsServerFields.style.display = isServer ? "flex" : "none";
  }
}

function setDictTtsStatus(message = "", isError = false, isSuccess = false) {
  const statusEl = elements.dictTtsServerStatus;
  if (!statusEl) return;
  if (!message) {
    statusEl.textContent = "";
    statusEl.style.display = "none";
    return;
  }
  statusEl.textContent = message;
  statusEl.style.display = "block";
  if (isError) {
    statusEl.style.color = "var(--danger, #dc2626)";
  } else if (isSuccess) {
    statusEl.style.color = "var(--success, #16a34a)";
  } else {
    statusEl.style.color = "var(--text-muted)";
  }
}

function populateBrowserVoiceSelect(selectEl, voices, selectedVal) {
  if (!selectEl) return;
  selectEl.replaceChildren();

  const defaultOpt = document.createElement("option");
  defaultOpt.value = "";
  defaultOpt.textContent = t("dictTtsBrowserVoiceDefault");
  selectEl.appendChild(defaultOpt);

  let foundSelected = !selectedVal;
  for (const v of voices) {
    const val = v.voiceURI || v.name || "";
    if (!val) continue;
    const opt = document.createElement("option");
    opt.value = val;
    opt.textContent = v.lang ? `${v.name} (${v.lang})` : v.name;
    if (val === selectedVal) foundSelected = true;
    selectEl.appendChild(opt);
  }

  if (selectedVal && !foundSelected) {
    const savedOpt = document.createElement("option");
    savedOpt.value = selectedVal;
    savedOpt.textContent = selectedVal;
    selectEl.appendChild(savedOpt);
  }

  selectEl.value = selectedVal || "";
}

function populateBrowserVoiceDropdowns(selectedEn = "", selectedJa = "") {
  const allVoices = (typeof window !== "undefined" && window.speechSynthesis?.getVoices)
    ? (window.speechSynthesis.getVoices() || [])
    : [];
  const enVoices = allVoices.filter((v) => v && String(v.lang || "").toLowerCase().startsWith("en"));
  const jaVoices = allVoices.filter((v) => v && String(v.lang || "").toLowerCase().startsWith("ja"));

  populateBrowserVoiceSelect(elements.dictTtsBrowserVoiceEnSelect, enVoices, selectedEn);
  populateBrowserVoiceSelect(elements.dictTtsBrowserVoiceJaSelect, jaVoices, selectedJa);
}

function formatTtsServerVoiceLabel(voice) {
  const base = voice.name && voice.name !== voice.id ? `${voice.name} (${voice.id})` : voice.id;
  return voice.overall_grade ? `${base} [${voice.overall_grade}]` : base;
}

function populateServerVoiceSelect(selectEl, langGroup, voices, selectedVal) {
  if (!selectEl) return;
  selectEl.replaceChildren();

  const source = Array.isArray(voices) && voices.length > 0 ? voices : DEFAULT_TTS_SERVER_VOICES;
  const primary = source.filter((v) => v.langGroup === langGroup);
  const secondary = source.filter((v) => v.langGroup === "other");
  const fallbackList = primary.length > 0 ? primary : source;

  const seenIds = new Set();
  for (const v of fallbackList) {
    if (!v?.id || seenIds.has(v.id)) continue;
    seenIds.add(v.id);
    const opt = document.createElement("option");
    opt.value = v.id;
    opt.textContent = formatTtsServerVoiceLabel(v);
    selectEl.appendChild(opt);
  }

  if (primary.length > 0 && secondary.length > 0) {
    const otherGroup = document.createElement("optgroup");
    otherGroup.label = t("dictTtsOtherVoicesLabel");
    for (const v of secondary) {
      if (!v?.id || seenIds.has(v.id)) continue;
      seenIds.add(v.id);
      const opt = document.createElement("option");
      opt.value = v.id;
      opt.textContent = formatTtsServerVoiceLabel(v);
      otherGroup.appendChild(opt);
    }
    if (otherGroup.children.length > 0) {
      selectEl.appendChild(otherGroup);
    }
  }

  if (selectedVal && !seenIds.has(selectedVal)) {
    const customOpt = document.createElement("option");
    customOpt.value = selectedVal;
    customOpt.textContent = selectedVal;
    selectEl.insertBefore(customOpt, selectEl.firstChild);
  }

  if (selectedVal) {
    selectEl.value = selectedVal;
  } else if (selectEl.options.length > 0) {
    selectEl.selectedIndex = 0;
  }
}

function populateServerVoiceDropdowns(selectedEn = "af_heart", selectedJa = "jf_alpha") {
  populateServerVoiceSelect(elements.dictTtsServerVoiceEnSelect, "en", dictTtsFetchedVoicesCache, selectedEn);
  populateServerVoiceSelect(elements.dictTtsServerVoiceJaSelect, "ja", dictTtsFetchedVoicesCache, selectedJa);
}

async function ensureTtsOriginPermission(rawUrl) {
  const endpoint = normalizeTtsEndpoint(rawUrl);
  if (typeof chrome !== "undefined" && chrome.permissions?.request) {
    const granted = await chrome.permissions.request({ origins: [endpoint.originPattern] });
    if (!granted) {
      throw new Error(t("dictTtsPermissionDenied"));
    }
  }
  return endpoint;
}

function speakBrowserTtsSample(langCode) {
  stopDictTtsTestPlayback();
  if (typeof window === "undefined" || !window.speechSynthesis || typeof SpeechSynthesisUtterance === "undefined") {
    return;
  }
  const text = langCode === "ja" ? "こんにちは、音声テストです。" : "Hello, this is a pronunciation test.";
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = langCode === "ja" ? "ja-JP" : "en-US";
  const speed = Number(elements.dictTtsSpeedSelect?.value);
  if (Number.isFinite(speed) && speed >= 0.5 && speed <= 2.0) {
    utterance.rate = speed;
  }
  const selectedVoice = langCode === "ja"
    ? elements.dictTtsBrowserVoiceJaSelect?.value
    : elements.dictTtsBrowserVoiceEnSelect?.value;
  if (selectedVoice && typeof window.speechSynthesis.getVoices === "function") {
    const voices = window.speechSynthesis.getVoices() || [];
    const matched = voices.find((v) => v && (v.voiceURI === selectedVoice || v.name === selectedVoice));
    if (matched) utterance.voice = matched;
  }
  window.speechSynthesis.speak(utterance);
}

async function handleConnectAndLoadTtsVoices() {
  const btn = elements.dictTtsConnectBtn;
  const rawUrl = elements.dictTtsServerUrlInput?.value.trim() || "";
  if (btn) {
    btn.disabled = true;
    btn.textContent = t("dictTtsConnecting");
  }
  setDictTtsStatus("");

  try {
    await ensureTtsOriginPermission(rawUrl);
    const cleanUrl = rawUrl.replace(/\/+$/, "");
    await saveDictSettings({ ttsServerUrl: cleanUrl });

    const result = await fetchTtsVoices(cleanUrl);
    const voices = Array.isArray(result?.voices) ? result.voices : [];
    dictTtsFetchedVoicesCache = voices;

    const prevEn = elements.dictTtsServerVoiceEnSelect?.value || "af_heart";
    const prevJa = elements.dictTtsServerVoiceJaSelect?.value || "jf_alpha";
    populateServerVoiceDropdowns(prevEn, prevJa);

    const enMatch = voices.find((v) => v.id === prevEn) || voices.find((v) => v.langGroup === "en");
    const jaMatch = voices.find((v) => v.id === prevJa) || voices.find((v) => v.langGroup === "ja");
    const patch = {};
    if (enMatch && elements.dictTtsServerVoiceEnSelect) {
      elements.dictTtsServerVoiceEnSelect.value = enMatch.id;
      patch.ttsServerVoiceEn = enMatch.id;
    }
    if (jaMatch && elements.dictTtsServerVoiceJaSelect) {
      elements.dictTtsServerVoiceJaSelect.value = jaMatch.id;
      patch.ttsServerVoiceJa = jaMatch.id;
    }
    if (Object.keys(patch).length > 0) {
      await saveDictSettings(patch);
    }

    if (voices.length > 0) {
      setDictTtsStatus(t("dictTtsVoicesLoaded", voices.length), false, true);
    } else {
      setDictTtsStatus(t("dictTtsNoVoicesFound"), false, false);
    }
  } catch (err) {
    setDictTtsStatus(err?.message || "Failed to connect to TTS server.", true);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = t("dictTtsConnectBtn");
    }
  }
}

async function playServerTtsSample(langCode, btnEl) {
  stopDictTtsTestPlayback();
  const rawUrl = elements.dictTtsServerUrlInput?.value.trim() || "";
  const voice = langCode === "ja"
    ? (elements.dictTtsServerVoiceJaSelect?.value || "jf_alpha")
    : (elements.dictTtsServerVoiceEnSelect?.value || "af_heart");
  const model = elements.dictTtsServerModelInput?.value.trim() || "kokoro";
  const speed = Number(elements.dictTtsSpeedSelect?.value) || 1.0;
  const text = langCode === "ja" ? "こんにちは、音声テストです。" : "Hello, this is a pronunciation test.";

  if (btnEl) {
    btnEl.disabled = true;
    btnEl.textContent = t("dictTtsTestingBtn");
  }
  setDictTtsStatus("");

  try {
    await ensureTtsOriginPermission(rawUrl);
    const cleanUrl = rawUrl.replace(/\/+$/, "");
    await saveDictSettings({
      ttsServerUrl: cleanUrl,
      ttsServerModel: model,
      ttsSpeed: speed,
      ...(langCode === "ja" ? { ttsServerVoiceJa: voice } : { ttsServerVoiceEn: voice })
    });

    const res = await synthesizeTtsAudio({
      text,
      lang: langCode,
      serverUrl: cleanUrl,
      voice,
      model,
      speed
    });
    const audio = new Audio(`data:${res.mimeType || "audio/mpeg"};base64,${res.audioBase64}`);
    dictTtsTestAudio = audio;
    audio.addEventListener("ended", () => {
      if (dictTtsTestAudio === audio) dictTtsTestAudio = null;
    });
    await audio.play();
    setDictTtsStatus(t("dictTtsTestSuccess"), false, true);
  } catch (err) {
    setDictTtsStatus(err?.message || "TTS playback failed.", true);
  } finally {
    if (btnEl) {
      btnEl.disabled = false;
      btnEl.textContent = t("dictTtsTestBtn");
    }
  }
}

const UNIFIED_SETTINGS_TABS = ["general", "dictionary", "voice", "todo", "system"];
let cachedTodoDisabledHosts = [];

async function applyLanguageChange(nextLang) {
  if (nextLang !== "en" && nextLang !== "ja") return;
  setLanguage(nextLang);
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem("powerless_toy_lang", nextLang);
    } catch {}
  }
  if (typeof chrome !== "undefined" && chrome.storage?.local) {
    try {
      await chrome.storage.local.set({ powerless_toy_lang: nextLang });
    } catch {}
  }
  updateI18nLabels();
  renderAll(false);
  if (state.isUnifiedSettingsOpen) {
    await refreshSettingsShortcutStatus();
  }
}

function updateUnifiedSettingsI18n() {
  const lang = getLanguage();
  if (elements.unifiedSettingsTitle) elements.unifiedSettingsTitle.textContent = t("unifiedSettingsTitle");
  if (elements.unifiedSettingsCloseBtn) {
    elements.unifiedSettingsCloseBtn.setAttribute("aria-label", t("settingsCloseAria"));
    elements.unifiedSettingsCloseBtn.title = t("settingsCloseAria");
  }
  if (elements.unifiedSettingsDoneBtn) elements.unifiedSettingsDoneBtn.textContent = t("settingsDoneBtn");
  if (elements.unifiedSettingsTabs) {
    elements.unifiedSettingsTabs.setAttribute("aria-label", t("settingsSidebarAria"));
  }

  const tabLabels = {
    general: t("settingsTabGeneral"),
    dictionary: t("settingsTabDictionary"),
    voice: t("settingsTabVoice"),
    todo: t("settingsTabTodo"),
    system: t("settingsTabSystem")
  };
  for (const [id, label] of Object.entries(tabLabels)) {
    const labelEl = el(`settingsTabLabel-${id}`);
    if (labelEl) labelEl.textContent = label;
  }

  // General & Appearance
  if (elements.settingsSectionLanguageTitle) elements.settingsSectionLanguageTitle.textContent = t("settingsSectionLanguage");
  if (elements.settingsLanguageLabel) elements.settingsLanguageLabel.textContent = t("settingsLanguageLabel");
  if (elements.settingsLanguageDesc) elements.settingsLanguageDesc.textContent = t("settingsLanguageDesc");
  if (elements.settingsLangControl) elements.settingsLangControl.setAttribute("aria-label", t("settingsLanguageLabel"));
  if (elements.settingsLangEnBtn) {
    elements.settingsLangEnBtn.textContent = t("settingsLangEn");
    elements.settingsLangEnBtn.classList.toggle("is-active", lang === "en");
    elements.settingsLangEnBtn.setAttribute("aria-pressed", String(lang === "en"));
  }
  if (elements.settingsLangJaBtn) {
    elements.settingsLangJaBtn.textContent = t("settingsLangJa");
    elements.settingsLangJaBtn.classList.toggle("is-active", lang === "ja");
    elements.settingsLangJaBtn.setAttribute("aria-pressed", String(lang === "ja"));
  }

  if (elements.settingsSectionAppearanceTitle) elements.settingsSectionAppearanceTitle.textContent = t("settingsSectionAppearance");
  if (elements.settingsThemeModeLabel) elements.settingsThemeModeLabel.textContent = t("settingsThemeModeLabel");
  if (elements.settingsThemeModeDesc) elements.settingsThemeModeDesc.textContent = t("settingsThemeModeDesc");
  if (elements.settingsThemeModeControl) elements.settingsThemeModeControl.setAttribute("aria-label", t("settingsThemeModeLabel"));
  if (elements.settingsThemeSystemBtn) elements.settingsThemeSystemBtn.textContent = t("themeSystem");
  if (elements.settingsThemeLightBtn) elements.settingsThemeLightBtn.textContent = t("themeLight");
  if (elements.settingsThemeDarkBtn) elements.settingsThemeDarkBtn.textContent = t("themeDark");
  if (elements.settingsThemeAutoBtn) elements.settingsThemeAutoBtn.textContent = t("settingsThemeAutoOption");
  if (elements.settingsLightThemeTitle) elements.settingsLightThemeTitle.textContent = t("lightThemeSectionTitle");
  if (elements.settingsLightThemeHint) elements.settingsLightThemeHint.textContent = t("lightThemeSectionHint");
  renderSettingsLightThemeGrid();
  if (elements.settingsDarkThemeTitle) elements.settingsDarkThemeTitle.textContent = t("darkThemeSectionTitle");
  if (elements.settingsDarkThemeHint) elements.settingsDarkThemeHint.textContent = t("darkThemeSectionHint");
  renderSettingsDarkThemeGrid();

  if (elements.settingsGroupLayoutLabel) elements.settingsGroupLayoutLabel.textContent = t("settingsGroupLayoutLabel");
  if (elements.settingsGroupLayoutDesc) elements.settingsGroupLayoutDesc.textContent = t("settingsGroupLayoutDesc");
  if (elements.settingsGroupLayoutControl) elements.settingsGroupLayoutControl.setAttribute("aria-label", t("settingsGroupLayoutLabel"));
  if (elements.settingsLayoutGridBtn) elements.settingsLayoutGridBtn.textContent = t("settingsLayoutGrid");
  if (elements.settingsLayoutRowsBtn) elements.settingsLayoutRowsBtn.textContent = t("settingsLayoutRows");
  applyGroupLayoutUI(state.groupLayout);

  if (elements.settingsSectionBackgroundTitle) elements.settingsSectionBackgroundTitle.textContent = t("settingsSectionBackground");
  if (elements.settingsBgEnableLabel) elements.settingsBgEnableLabel.textContent = t("settingsBgEnableLabel");
  if (elements.settingsBgEnableDesc) elements.settingsBgEnableDesc.textContent = t("bgEnableDesc");
  if (elements.settingsOpenBgPickerText) elements.settingsOpenBgPickerText.textContent = t("settingsBgPickerBtn");

  // To-Do & Focus
  if (elements.settingsTodoBehaviorHeader) elements.settingsTodoBehaviorHeader.textContent = t("settingsTodoBehaviorHeader");
  if (elements.settingsTodoHoverOpenLabel) elements.settingsTodoHoverOpenLabel.textContent = t("settingsTodoHoverOpenLabel");
  if (elements.settingsTodoHoverOpenDesc) elements.settingsTodoHoverOpenDesc.textContent = t("settingsTodoHoverOpenDesc");
  if (elements.settingsTodoEdgeLabel) elements.settingsTodoEdgeLabel.textContent = t("settingsTodoEdgeLabel");
  if (elements.settingsTodoEdgeDesc) elements.settingsTodoEdgeDesc.textContent = t("settingsTodoEdgeDesc");
  if (elements.settingsTodoEdgeControl) elements.settingsTodoEdgeControl.setAttribute("aria-label", t("settingsTodoEdgeLabel"));
  if (elements.settingsTodoEdgeTopBtn) elements.settingsTodoEdgeTopBtn.textContent = t("settingsTodoEdgeTop");
  if (elements.settingsTodoEdgeBottomBtn) elements.settingsTodoEdgeBottomBtn.textContent = t("settingsTodoEdgeBottom");
  if (elements.settingsTodoEdgeLeftBtn) elements.settingsTodoEdgeLeftBtn.textContent = t("settingsTodoEdgeLeft");
  if (elements.settingsTodoEdgeRightBtn) elements.settingsTodoEdgeRightBtn.textContent = t("settingsTodoEdgeRight");
  if (elements.settingsTodoPinnedLabel) elements.settingsTodoPinnedLabel.textContent = t("settingsTodoPinnedLabel");
  if (elements.settingsTodoPinnedDesc) elements.settingsTodoPinnedDesc.textContent = t("settingsTodoPinnedDesc");
  if (elements.settingsTodoFocusHeader) elements.settingsTodoFocusHeader.textContent = t("settingsTodoFocusHeader");
  if (elements.settingsTodoSoundLabel) elements.settingsTodoSoundLabel.textContent = t("settingsTodoSoundLabel");
  if (elements.settingsTodoSoundDesc) elements.settingsTodoSoundDesc.textContent = t("settingsTodoSoundDesc");
  if (elements.settingsTodoDurationLabel) elements.settingsTodoDurationLabel.textContent = t("settingsTodoDurationLabel");
  if (elements.settingsTodoDurationDesc) elements.settingsTodoDurationDesc.textContent = t("settingsTodoDurationDesc");
  if (elements.settingsTodoDurationControl) elements.settingsTodoDurationControl.setAttribute("aria-label", t("settingsTodoDurationLabel"));
  if (elements.settingsTodoHiddenSitesHeader) elements.settingsTodoHiddenSitesHeader.textContent = t("settingsTodoHiddenSitesHeader");
  if (elements.settingsTodoHiddenSitesDesc) elements.settingsTodoHiddenSitesDesc.textContent = t("settingsTodoHiddenSitesDesc");
  if (elements.settingsOpenTodoDrawerText) elements.settingsOpenTodoDrawerText.textContent = t("settingsTodoOpenDrawerBtn");
  renderSettingsTodoDisabledHosts(cachedTodoDisabledHosts);

  // Data, Shortcuts & About
  if (elements.settingsSystemDataHeader) elements.settingsSystemDataHeader.textContent = t("settingsSystemDataHeader");
  if (elements.settingsSystemDataDesc) elements.settingsSystemDataDesc.textContent = t("settingsSystemDataDesc");
  if (elements.settingsImportBtnText) elements.settingsImportBtnText.textContent = t("importBtn");
  if (elements.settingsExportBtnText) elements.settingsExportBtnText.textContent = t("exportBtn");
  if (elements.settingsSystemShortcutsHeader) elements.settingsSystemShortcutsHeader.textContent = t("settingsSystemShortcutsHeader");
  if (elements.settingsSystemShortcutsDesc) elements.settingsSystemShortcutsDesc.textContent = t("settingsSystemShortcutsDesc");
  if (elements.settingsShortcutSearchLabel) elements.settingsShortcutSearchLabel.textContent = t("settingsShortcutSearchLabel");
  if (elements.settingsShortcutPaletteLabel) elements.settingsShortcutPaletteLabel.textContent = t("settingsShortcutPaletteLabel");
  if (elements.settingsShortcutDictLabel) elements.settingsShortcutDictLabel.textContent = t("settingsShortcutDictLabel");
  if (elements.settingsShortcutTodoLabel) elements.settingsShortcutTodoLabel.textContent = t("settingsShortcutTodoLabel");
  if (elements.settingsShortcutEnvLabel) elements.settingsShortcutEnvLabel.textContent = t("settingsShortcutEnvLabel");
  if (elements.settingsConfigureShortcutsBtn) elements.settingsConfigureShortcutsBtn.textContent = t("settingsConfigureShortcutsBtn");
  if (elements.settingsSystemAboutHeader) elements.settingsSystemAboutHeader.textContent = t("settingsSystemAboutHeader");
  if (elements.settingsAboutAppName) elements.settingsAboutAppName.textContent = t("settingsAboutAppName");
  if (elements.settingsAboutVersionLabel) elements.settingsAboutVersionLabel.textContent = t("settingsAboutVersionLabel");
  if (elements.settingsAboutBuildLabel) elements.settingsAboutBuildLabel.textContent = t("settingsAboutBuildLabel");
  if (elements.settingsAboutDictDbLabel) elements.settingsAboutDictDbLabel.textContent = t("settingsAboutDictDbLabel");
  if (elements.settingsAboutDictManifestLabel) elements.settingsAboutDictManifestLabel.textContent = t("settingsAboutDictManifestLabel");

  syncSettingsAppearanceUI();
}

function renderSettingsLightThemeGrid() {
  const grid = elements.settingsLightThemeGrid;
  if (!grid || typeof document === "undefined") return;
  const currentLight = getLightTheme();
  grid.replaceChildren();

  for (const preset of LIGHT_THEME_PALETTE_OPTIONS) {
    const isSelected = currentLight === preset.key;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `theme-palette-card ${isSelected ? "selected" : ""}`;
    card.setAttribute("aria-pressed", isSelected ? "true" : "false");
    card.setAttribute("data-light-preset", preset.key);

    const swatchRow = document.createElement("div");
    swatchRow.className = "theme-swatch-row";
    swatchRow.setAttribute("aria-hidden", "true");
    for (const color of preset.swatches) {
      const dot = document.createElement("span");
      dot.className = "theme-swatch-dot";
      dot.style.backgroundColor = color;
      swatchRow.appendChild(dot);
    }
    card.appendChild(swatchRow);

    const nameEl = document.createElement("span");
    nameEl.className = "theme-palette-name";
    nameEl.textContent = t(preset.titleKey);
    card.appendChild(nameEl);

    const descEl = document.createElement("span");
    descEl.className = "theme-palette-desc";
    descEl.textContent = t(preset.descKey);
    card.appendChild(descEl);

    card.addEventListener("click", async () => {
      await setLightTheme(preset.key);
      updateThemeButtonUI();
      syncSettingsAppearanceUI();
    });

    grid.appendChild(card);
  }
}

function renderSettingsDarkThemeGrid() {
  const grid = elements.settingsDarkThemeGrid;
  if (!grid || typeof document === "undefined") return;
  const currentDark = getDarkTheme();
  grid.replaceChildren();

  for (const preset of DARK_THEME_PALETTE_OPTIONS) {
    const isSelected = currentDark === preset.key;
    const card = document.createElement("button");
    card.type = "button";
    card.className = `theme-palette-card ${isSelected ? "selected" : ""}`;
    card.setAttribute("aria-pressed", isSelected ? "true" : "false");
    card.setAttribute("data-dark-preset", preset.key);

    const swatchRow = document.createElement("div");
    swatchRow.className = "theme-swatch-row";
    swatchRow.setAttribute("aria-hidden", "true");
    for (const color of preset.swatches) {
      const dot = document.createElement("span");
      dot.className = "theme-swatch-dot";
      dot.style.backgroundColor = color;
      swatchRow.appendChild(dot);
    }
    card.appendChild(swatchRow);

    const nameEl = document.createElement("span");
    nameEl.className = "theme-palette-name";
    nameEl.textContent = t(preset.titleKey);
    card.appendChild(nameEl);

    const descEl = document.createElement("span");
    descEl.className = "theme-palette-desc";
    descEl.textContent = t(preset.descKey);
    card.appendChild(descEl);

    card.addEventListener("click", async () => {
      await setDarkTheme(preset.key);
      updateThemeButtonUI();
      syncSettingsAppearanceUI();
    });

    grid.appendChild(card);
  }
}

function syncSettingsAppearanceUI() {
  const lang = getLanguage();
  if (elements.settingsLangEnBtn) {
    elements.settingsLangEnBtn.classList.toggle("is-active", lang === "en");
    elements.settingsLangEnBtn.setAttribute("aria-pressed", String(lang === "en"));
  }
  if (elements.settingsLangJaBtn) {
    elements.settingsLangJaBtn.classList.toggle("is-active", lang === "ja");
    elements.settingsLangJaBtn.setAttribute("aria-pressed", String(lang === "ja"));
  }

  const mode = getThemeMode();
  if (elements.settingsThemeModeControl) {
    const modeBtns = elements.settingsThemeModeControl.querySelectorAll("[data-theme-mode]");
    modeBtns.forEach((btn) => {
      const isMatch = btn.dataset.themeMode === mode;
      btn.classList.toggle("is-active", isMatch);
      btn.setAttribute("aria-pressed", String(isMatch));
    });
  }

  if (elements.settingsThemeAutoStatus) {
    const autoInfo = getAutoInfo();
    if (mode === "auto" && autoInfo) {
      const schemeText = autoInfo.resolvedTheme === "dark" ? t("themeDark") : t("themeLight");
      const transType = autoInfo.isDay ? t("sunsetText") : t("sunriseText");
      const timeStr = autoInfo.nextTransitionTimeStr ||
        (autoInfo.nextTransitionDate instanceof Date
          ? autoInfo.nextTransitionDate.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : "");
      elements.settingsThemeAutoStatus.textContent = timeStr
        ? `${t("themeAuto")}: ${schemeText} · ${t("nextTransitionLabel", transType, timeStr)}`
        : `${t("themeAuto")}: ${schemeText}`;
      elements.settingsThemeAutoStatus.style.display = "block";
    } else {
      elements.settingsThemeAutoStatus.style.display = "none";
      elements.settingsThemeAutoStatus.textContent = "";
    }
  }

  const activeLight = getLightTheme();
  if (elements.settingsLightThemeGrid) {
    const cards = elements.settingsLightThemeGrid.querySelectorAll("[data-light-preset]");
    cards.forEach((card) => {
      const isMatch = card.dataset.lightPreset === activeLight;
      card.classList.toggle("selected", isMatch);
      card.setAttribute("aria-pressed", String(isMatch));
    });
  }

  const activeDark = getDarkTheme();
  if (elements.settingsDarkThemeGrid) {
    const cards = elements.settingsDarkThemeGrid.querySelectorAll("[data-dark-preset]");
    cards.forEach((card) => {
      const isMatch = card.dataset.darkPreset === activeDark;
      card.classList.toggle("selected", isMatch);
      card.setAttribute("aria-pressed", String(isMatch));
    });
  }

  applyGroupLayoutUI(state.groupLayout);
}

function syncSettingsTodoEdgeUI(edge) {
  if (!elements.settingsTodoEdgeControl) return;
  const buttons = elements.settingsTodoEdgeControl.querySelectorAll("[data-todo-edge]");
  buttons.forEach((btn) => {
    const isMatch = btn.dataset.todoEdge === edge;
    btn.classList.toggle("is-active", isMatch);
    btn.setAttribute("aria-pressed", String(isMatch));
  });
}

function syncSettingsTodoDurationUI(durationMin) {
  if (!elements.settingsTodoDurationControl) return;
  const durStr = String(durationMin || 25);
  const buttons = elements.settingsTodoDurationControl.querySelectorAll("[data-todo-duration]");
  buttons.forEach((btn) => {
    const isMatch = btn.dataset.todoDuration === durStr;
    btn.classList.toggle("is-active", isMatch);
    btn.setAttribute("aria-pressed", String(isMatch));
  });
}

function renderSettingsTodoDisabledHosts(hosts = []) {
  cachedTodoDisabledHosts = Array.isArray(hosts) ? [...hosts] : [];
  const listEl = elements.settingsTodoDisabledHostsList;
  if (!listEl || typeof document === "undefined") return;
  listEl.replaceChildren();

  if (cachedTodoDisabledHosts.length === 0) {
    const empty = document.createElement("div");
    empty.className = "settings-hidden-hosts-empty";
    empty.textContent = t("settingsTodoNoHiddenSites");
    listEl.appendChild(empty);
    return;
  }

  for (const host of cachedTodoDisabledHosts) {
    const row = document.createElement("div");
    row.className = "settings-hidden-host-item";

    const hostSpan = document.createElement("span");
    hostSpan.className = "settings-hidden-host-name";
    hostSpan.textContent = host;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "btn btn-ghost btn-sm";
    removeBtn.textContent = t("settingsTodoRemoveSiteBtn");
    removeBtn.addEventListener("click", async () => {
      const current = await loadTodoSettings();
      const nextHosts = (current.disabledHosts || []).filter((h) => h !== host);
      const updated = await saveTodoSettings({ disabledHosts: nextHosts });
      renderSettingsTodoDisabledHosts(updated.disabledHosts || []);
    });

    row.appendChild(hostSpan);
    row.appendChild(removeBtn);
    listEl.appendChild(row);
  }
}

async function hydrateGeneralSettings() {
  renderSettingsLightThemeGrid();
  syncSettingsAppearanceUI();
  try {
    const bgConfig = await getBgConfig();
    if (elements.settingsBgEnabledToggle) {
      elements.settingsBgEnabledToggle.checked = Boolean(bgConfig?.enabled);
    }
  } catch {}
}

async function hydrateTodoSettings() {
  try {
    const [todoSettings, todoTimer] = await Promise.all([
      loadTodoSettings(),
      loadTodoTimer()
    ]);
    if (elements.settingsTodoHoverOpenToggle) {
      elements.settingsTodoHoverOpenToggle.checked = todoSettings.hoverOpen !== false;
    }
    syncSettingsTodoEdgeUI(todoSettings.edge || "right");
    if (elements.settingsTodoPinnedToggle) {
      elements.settingsTodoPinnedToggle.checked = Boolean(todoSettings.pinned);
    }
    if (elements.settingsTodoSoundToggle) {
      elements.settingsTodoSoundToggle.checked = todoTimer.soundEnabled !== false;
    }
    syncSettingsTodoDurationUI(todoTimer.durationMin || 25);
    renderSettingsTodoDisabledHosts(todoSettings.disabledHosts || []);
  } catch {}
}

async function refreshSettingsShortcutStatus() {
  const statusEl = elements.settingsShortcutStatusText;
  if (!statusEl) return;

  let shortcutText = "";
  let hasApi = false;
  if (typeof chrome !== "undefined" && chrome.commands?.getAll) {
    try {
      hasApi = true;
      const commands = await chrome.commands.getAll();
      const cmd = Array.isArray(commands)
        ? commands.find((c) => c.name === "open-bookmark-search")
        : null;
      shortcutText = cmd?.shortcut || "";
    } catch {
      hasApi = false;
    }
  }

  if (shortcutText) {
    statusEl.textContent = t("settingsShortcutStatusBound", shortcutText);
    statusEl.style.display = "block";
  } else if (hasApi) {
    statusEl.textContent = t("settingsShortcutStatusUnbound");
    statusEl.style.display = "block";
  } else {
    statusEl.style.display = "none";
  }
}

async function hydrateSystemSettings() {
  const manifest = typeof chrome !== "undefined" && chrome.runtime?.getManifest
    ? chrome.runtime.getManifest()
    : null;
  const version = manifest?.version || "0.7.0";
  const buildVal = manifest?.version_name || `v${version}`;
  if (elements.settingsAboutVersionVal) elements.settingsAboutVersionVal.textContent = version;
  if (elements.settingsAboutBuildVal) elements.settingsAboutBuildVal.textContent = buildVal;
  if (elements.settingsShortcutFirefoxHint) {
    elements.settingsShortcutFirefoxHint.style.display = "none";
    elements.settingsShortcutFirefoxHint.textContent = "";
  }
  await refreshSettingsShortcutStatus();
}

function handleConfigureShortcutsFromSettings() {
  const isFirefox =
    typeof navigator !== "undefined" && /firefox/i.test(navigator.userAgent || "");

  if (typeof chrome !== "undefined" && chrome.runtime?.sendMessage) {
    try {
      chrome.runtime.sendMessage({ type: "OPEN_SHORTCUTS_SETTINGS" }, (resp) => {
        if (chrome.runtime?.lastError) {
          openExtensionShortcutSettings();
          return;
        }
        if (resp && resp.isFirefox) {
          if (elements.settingsShortcutFirefoxHint) {
            elements.settingsShortcutFirefoxHint.textContent = t("settingsFirefoxShortcutHint");
            elements.settingsShortcutFirefoxHint.style.display = "block";
          }
        }
      });
      return;
    } catch {}
  }

  if (isFirefox && elements.settingsShortcutFirefoxHint) {
    elements.settingsShortcutFirefoxHint.textContent = t("settingsFirefoxShortcutHint");
    elements.settingsShortcutFirefoxHint.style.display = "block";
    return;
  }

  openExtensionShortcutSettings();
}

function switchUnifiedSettingsTab(tabId = "general", { focusPanel = false } = {}) {
  const nextTab = UNIFIED_SETTINGS_TABS.includes(tabId) ? tabId : "general";
  state.activeSettingsTab = nextTab;

  for (const id of UNIFIED_SETTINGS_TABS) {
    const isMatch = id === nextTab;
    const tabBtn = el(`settingsTab-${id}`);
    const panelEl = el(`settingsPanel-${id}`);

    if (tabBtn) {
      tabBtn.classList.toggle("is-active", isMatch);
      tabBtn.setAttribute("aria-selected", isMatch ? "true" : "false");
      tabBtn.setAttribute("tabindex", isMatch ? "0" : "-1");
    }
    if (panelEl) {
      panelEl.classList.toggle("is-active", isMatch);
      panelEl.style.display = isMatch ? "flex" : "none";
    }
  }

  if (elements.unifiedSettingsContent) {
    elements.unifiedSettingsContent.scrollTop = 0;
  }

  if (focusPanel) {
    const activePanel = el(`settingsPanel-${nextTab}`);
    if (activePanel && typeof activePanel.focus === "function") {
      activePanel.focus();
    }
  }
}

async function hydrateDictAndTtsSettings() {
  const [settings, keyStatus, installedPacks] = await Promise.all([
    getDictSettings(),
    getAiApiKeyStatus().catch(() => ({ hasKey: false })),
    getInstalledPacks().catch(() => [])
  ]);

  const provider = settings.aiProvider || "gemini";
  const cachedModels = await getCachedAiModels(provider).catch(() => []);

  if (elements.dictMasterToggle) {
    elements.dictMasterToggle.checked = Boolean(settings.enabled);
  }

  const jaInstalled = installedPacks.some((p) => p.language === "ja" || p.packId === "ja_jmdict");
  const enInstalled = installedPacks.some((p) => p.language === "en" || p.packId === "en_wordnet");

  updatePackUI("ja", jaInstalled);
  updatePackUI("en", enInstalled);

  if (elements.dictDefaultLangSelect) {
    elements.dictDefaultLangSelect.value = settings.defaultSourceLang || "auto";
  }

  if (elements.dictContextMenuToggle) {
    elements.dictContextMenuToggle.checked = Boolean(settings.contextMenuEnabled);
  }

  if (elements.dictTooltipToggle) {
    elements.dictTooltipToggle.checked = settings.tooltipEnabled !== false;
  }

  if (elements.dictSelectionShortcutToggle) {
    elements.dictSelectionShortcutToggle.checked = settings.selectionShortcutEnabled !== false;
  }

  const ttsEngine = settings.ttsEngine === "server" ? "server" : "browser";
  if (elements.dictTtsEngineSelect) {
    elements.dictTtsEngineSelect.value = ttsEngine;
  }
  updateTtsEngineVisibility(ttsEngine);
  populateBrowserVoiceDropdowns(settings.ttsBrowserVoiceEn || "", settings.ttsBrowserVoiceJa || "");
  if (elements.dictTtsServerUrlInput) {
    elements.dictTtsServerUrlInput.value = settings.ttsServerUrl || "http://192.168.0.200:8880";
  }
  if (elements.dictTtsServerModelInput) {
    elements.dictTtsServerModelInput.value = settings.ttsServerModel || "kokoro";
  }
  populateServerVoiceDropdowns(settings.ttsServerVoiceEn || "af_heart", settings.ttsServerVoiceJa || "jf_alpha");
  if (elements.dictTtsSpeedSelect) {
    const speedStr = String(Number(settings.ttsSpeed ?? 1.0));
    const hasSpeedOpt = Array.from(elements.dictTtsSpeedSelect.options).some((opt) => opt.value === speedStr);
    elements.dictTtsSpeedSelect.value = hasSpeedOpt ? speedStr : "1";
  }
  setDictTtsStatus("");

  if (elements.dictAiToggle) {
    elements.dictAiToggle.checked = Boolean(settings.aiEnabled);
  }

  if (elements.dictAiSettingsFields) {
    elements.dictAiSettingsFields.style.display = settings.aiEnabled ? "flex" : "none";
  }

  if (elements.dictTranslateToggle) {
    elements.dictTranslateToggle.checked = settings.translateEnabled !== false;
  }

  if (elements.dictTranslateTargetSelect) {
    elements.dictTranslateTargetSelect.value = settings.translateTargetLang || "ja";
  }

  if (elements.dictAiProviderSelect) {
    elements.dictAiProviderSelect.value = provider;
  }

  if (elements.dictAiModelInput) {
    elements.dictAiModelInput.value = settings.aiModel || (provider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash");
  }

  if (elements.dictTranslateModelInput) {
    elements.dictTranslateModelInput.value = settings.translateModel || (provider === "openai" ? "gpt-4o-mini" : "gemini-2.5-flash-lite");
  }

  dictCurrentTierFilter = ["all", "free", "paid"].includes(settings.modelTierFilter) ? settings.modelTierFilter : "all";
  updateTierFilterButtons(dictCurrentTierFilter);
  dictFetchedModelsCache = Array.isArray(cachedModels) ? cachedModels : [];
  refreshDictModelDropdowns();

  if (elements.dictAiModelsStatus) {
    elements.dictAiModelsStatus.textContent = "";
    elements.dictAiModelsStatus.style.display = "none";
  }

  if (elements.dictAiApiKeyInput) {
    elements.dictAiApiKeyInput.value = "";
    elements.dictAiApiKeyInput.placeholder = keyStatus?.hasKey
      ? t("dictAiKeyReplacePlaceholder")
      : t("dictAiKeyInputPlaceholder");
  }

  if (elements.dictAiKeyStatus) {
    elements.dictAiKeyStatus.style.display = keyStatus?.hasKey ? "block" : "none";
    elements.dictAiKeyStatus.textContent = keyStatus?.hasKey
      ? t("dictAiKeyConfigured")
      : "";
  }
}

async function openUnifiedSettingsModal(tabId = "general", triggerEl = null) {
  const backdrop = elements.unifiedSettingsBackdrop || elements.dictModalBackdrop;
  if (!backdrop) return;

  state.settingsTriggerElement =
    triggerEl ||
    (typeof document !== "undefined" ? document.activeElement : null) ||
    elements.openSettingsBtn;
  state.isUnifiedSettingsOpen = true;
  if (elements.openSettingsBtn) {
    elements.openSettingsBtn.setAttribute("aria-expanded", "true");
  }

  backdrop.style.display = "flex";
  updateUnifiedSettingsI18n();
  switchUnifiedSettingsTab(tabId, { focusPanel: false });

  await Promise.all([
    hydrateGeneralSettings(),
    hydrateDictAndTtsSettings(),
    hydrateTodoSettings(),
    hydrateSystemSettings()
  ]);

  const activeTabBtn = el(`settingsTab-${state.activeSettingsTab}`);
  if (activeTabBtn && typeof activeTabBtn.focus === "function") {
    activeTabBtn.focus();
  }
}

function closeUnifiedSettingsModal({ restoreFocus = true } = {}) {
  stopDictTtsTestPlayback();
  const backdrop = elements.unifiedSettingsBackdrop || elements.dictModalBackdrop;
  if (backdrop) {
    backdrop.style.display = "none";
  }
  state.isUnifiedSettingsOpen = false;
  if (elements.openSettingsBtn) {
    elements.openSettingsBtn.setAttribute("aria-expanded", "false");
  }
  const prevTrigger = state.settingsTriggerElement;
  state.settingsTriggerElement = null;
  if (restoreFocus && prevTrigger && typeof prevTrigger.focus === "function") {
    prevTrigger.focus();
  }
}

async function openDictSettingsModal() {
  return openUnifiedSettingsModal("dictionary");
}

function updatePackUI(lang, isInstalled) {
  const statusEl = lang === "ja" ? elements.dictPackJaStatus : elements.dictPackEnStatus;
  const installBtn = lang === "ja" ? elements.dictInstallJaBtn : elements.dictInstallEnBtn;
  const uninstallBtn = lang === "ja" ? elements.dictUninstallJaBtn : elements.dictUninstallEnBtn;

  if (statusEl) {
    statusEl.textContent = isInstalled ? t("dictPackInstalled") : t("dictPackNotInstalled");
    statusEl.classList.toggle("is-installed", isInstalled);
  }

  if (installBtn) {
    installBtn.textContent = isInstalled ? t("dictReinstallBtn") : t("dictInstallBtn");
  }

  if (uninstallBtn) {
    uninstallBtn.style.display = isInstalled ? "inline-block" : "none";
  }
}

function closeDictSettingsModal() {
  closeUnifiedSettingsModal();
}

async function handleInstallPack(packId) {
  const lang = packId === "ja_jmdict" ? "ja" : "en";
  const btn = lang === "ja" ? elements.dictInstallJaBtn : elements.dictInstallEnBtn;
  const progressWrap = lang === "ja" ? elements.dictPackJaProgress : elements.dictPackEnProgress;
  const progressFill = lang === "ja" ? elements.dictPackJaProgressFill : elements.dictPackEnProgressFill;
  const progressText = lang === "ja" ? elements.dictPackJaProgressText : elements.dictPackEnProgressText;

  if (btn) {
    btn.disabled = true;
    btn.textContent = t("dictInstalling");
  }
  if (progressWrap) progressWrap.style.display = "flex";
  if (progressFill) progressFill.style.width = "0%";
  if (progressText) progressText.textContent = "0%";

  try {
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
    }, {
      onProgress: (current, total) => {
        const safeTotal = Math.max(1, Number(total) || 1);
        const pct = Math.min(100, Math.round((current / safeTotal) * 100));
        if (progressFill) progressFill.style.width = `${pct}%`;
        if (progressText) progressText.textContent = `${pct}% (${current}/${total})`;
        if (btn) {
          btn.textContent = `${t("dictInstalling")} (${pct}%)`;
        }
      }
    });

    const settings = await getDictSettings();
    await saveDictSettings({
      installedPacks: { ...settings.installedPacks, [packId]: true }
    });
    updatePackUI(lang, true);
  } catch (err) {
    const installedPacks = await getInstalledPacks().catch(() => []);
    const stillInstalled = installedPacks.some((p) => p.packId === packId);
    if (stillInstalled) {
      alert(`Pack update failed: ${err.message}\nPrevious installed version is still active and usable.`);
    } else {
      alert(`Pack install failed: ${err.message}`);
    }
  } finally {
    const installedPacks = await getInstalledPacks().catch(() => []);
    const isInstalled = installedPacks.some((p) => p.packId === packId);
    updatePackUI(lang, isInstalled);
    if (progressWrap) progressWrap.style.display = "none";
    if (progressFill) progressFill.style.width = "0%";
    if (btn) {
      btn.disabled = false;
      btn.textContent = isInstalled ? (t("dictReinstallBtn") || "Reinstall") : (t("dictInstallBtn") || "Install Pack");
    }
  }
}

async function handleUninstallPack(packId) {
  const lang = packId === "ja_jmdict" ? "ja" : "en";
  try {
    await uninstallPack(packId);
    const settings = await getDictSettings();
    await saveDictSettings({
      installedPacks: { ...settings.installedPacks, [packId]: false }
    });
    updatePackUI(lang, false);
  } catch (err) {
    alert(`Uninstall failed: ${err.message}`);
  }
}

function renderDictMessageCard(listbox, message) {
  listbox.replaceChildren();
  const card = document.createElement("div");
  card.className = "dict-result-card";
  card.textContent = message;
  listbox.appendChild(card);
}

async function renderDictionaryInSpotlight(query, reqId) {
  const listbox = elements.searchResultsListbox;
  if (!listbox) return;

  listbox.replaceChildren();
  listbox.style.display = "block";
  if (elements.searchEmptyState) elements.searchEmptyState.style.display = "none";
  if (elements.searchSectionLabel) elements.searchSectionLabel.textContent = "Dictionary";

  try {
    const res = await searchDictionary(query);
    if (reqId !== searchRequestSeq) return;

    if (!res || !res.isEnabled) {
      renderDictMessageCard(listbox, res?.message || "Dictionary is disabled.");
      return;
    }

    if (!res.supported || !res.packInstalled) {
      renderDictMessageCard(listbox, res.message || "");
      return;
    }

    const entries = res.entries || [];
    if (entries.length === 0) {
      renderDictMessageCard(listbox, t("dictNoDefinitionsFound"));
      return;
    }

    listbox.replaceChildren();
    for (const entry of entries) {
      const card = document.createElement("div");
      card.className = "dict-result-card";

      const header = document.createElement("div");
      header.className = "dict-result-header";

      const wordSpan = document.createElement("span");
      wordSpan.className = "dict-result-word";
      wordSpan.textContent = entry.word;
      header.appendChild(wordSpan);

      if (entry.reading && entry.reading !== entry.word) {
        const rSpan = document.createElement("span");
        rSpan.className = "dict-result-reading";
        rSpan.textContent = `[${entry.reading}]`;
        header.appendChild(rSpan);
      }

      if (Array.isArray(entry.pos)) {
        for (const p of entry.pos) {
          const posSpan = document.createElement("span");
          posSpan.className = "dict-result-pos";
          posSpan.textContent = p;
          header.appendChild(posSpan);
        }
      }
      card.appendChild(header);

      const sensesDiv = document.createElement("div");
      sensesDiv.className = "dict-result-senses";

      const allDefs = [];
      (entry.senses || []).forEach((s, idx) => {
        const item = document.createElement("div");
        item.className = "dict-result-sense-item";

        const num = document.createElement("span");
        num.className = "dict-result-sense-num";
        num.textContent = `${idx + 1}.`;
        item.appendChild(num);

        const def = s.definition || (s.glosses ? s.glosses.join(", ") : "");
        allDefs.push(def);

        const txt = document.createElement("span");
        txt.textContent = def;
        item.appendChild(txt);

        if (s.synonyms && s.synonyms.length > 0) {
          const syn = document.createElement("span");
          syn.style.color = "var(--text-muted)";
          syn.style.fontSize = "11.5px";
          syn.textContent = ` (syn: ${s.synonyms.join(", ")})`;
          item.appendChild(syn);
        }
        sensesDiv.appendChild(item);
      });
      card.appendChild(sensesDiv);

      const footer = document.createElement("div");
      footer.className = "dict-result-footer";

      const attr = document.createElement("span");
      attr.className = "dict-pack-source";
      attr.textContent = res.packInfo?.name ? `${res.packInfo.name} · ${res.packInfo.license}` : "";
      footer.appendChild(attr);

      const aiBtn = document.createElement("button");
      aiBtn.type = "button";
      aiBtn.className = "dict-result-ai-btn";
      aiBtn.textContent = t("dictExplainWithAiBtn");

      const aiBox = document.createElement("div");
      aiBox.style.display = "none";

      aiBtn.addEventListener("click", async () => {
        aiBtn.disabled = true;
        aiBtn.textContent = t("dictAiExplaining");

        try {
          const aiRes = await explainWithAi({
            word: entry.word,
            language: res.detectedLang,
            definitions: allDefs
          });

          if (aiRes?.text) {
            aiBox.className = "dict-result-ai-box";
            aiBox.style.display = "block";
            aiBox.innerHTML = "";

            const title = document.createElement("strong");
            title.textContent = `${t("dictAiExplanationTitle")} (${aiRes.provider})`;
            aiBox.appendChild(title);

            const contentDiv = document.createElement("div");
            contentDiv.style.marginTop = "4px";
            contentDiv.textContent = aiRes.text;
            aiBox.appendChild(contentDiv);

            aiBtn.style.display = "none";
          }
        } catch (err) {
          aiBtn.disabled = false;
          aiBtn.textContent = err.message;
        }
      });

      footer.appendChild(aiBtn);
      card.appendChild(footer);
      card.appendChild(aiBox);

      listbox.appendChild(card);
    }
  } catch (err) {
    renderDictMessageCard(listbox, `Dictionary lookup failed: ${err.message}`);
  }
}

async function refreshSearchResults() {
  if (!state.data) return [];
  const reqId = ++searchRequestSeq;

  const trimmedSearchQuery = (state.searchQuery || "").trim();
  if (/^(?:dict[\s:]|辞書|辞书)/i.test(trimmedSearchQuery)) {
    renderDictionaryInSpotlight(trimmedSearchQuery, reqId);
    return [];
  }

  const [linkMetricsMap, groupMetricsMap] = await Promise.all([
    getLinkMetricsMap().catch(() => new Map()),
    getGroupMetricsMap().catch(() => new Map())
  ]);

  if (reqId !== searchRequestSeq) {
    return state.searchResults;
  }

  const searchOut = searchBookmarks(state.data, state.searchQuery, {
    linkMetricsMap,
    groupMetricsMap,
    includeHidden: Boolean(state.showHiddenBookmarks)
  });

  state.searchResults = searchOut.results;
  if (state.searchSelectedIndex >= state.searchResults.length) {
    state.searchSelectedIndex = Math.max(0, state.searchResults.length - 1);
  }
  if (state.searchSelectedIndex < 0) {
    state.searchSelectedIndex = 0;
  }

  renderSearchResultsDOM(searchOut);
  return state.searchResults;
}

function renderSearchResultsDOM(searchOut) {
  const listbox = elements.searchResultsListbox;
  if (!listbox) return;

  listbox.innerHTML = "";

  const results = searchOut.results || [];
  const tokens = searchOut.tokens || [];

  if (elements.searchSectionLabel) {
    if (searchOut.isEmptyQuery) {
      const hasPinned = (searchOut.pinnedResults?.length || 0) > 0;
      const hasRecent = (searchOut.recentResults?.length || 0) > 0;
      if (hasPinned && hasRecent) {
        elements.searchSectionLabel.textContent = `${t("searchSectionPinned")} & ${t("searchSectionRecent")}`;
      } else if (hasPinned) {
        elements.searchSectionLabel.textContent = t("searchSectionPinned");
      } else if (hasRecent) {
        elements.searchSectionLabel.textContent = t("searchSectionRecent");
      } else {
        elements.searchSectionLabel.textContent = "";
      }
    } else {
      elements.searchSectionLabel.textContent = t("searchSectionResults", results.length);
    }
  }

  if (results.length === 0) {
    listbox.style.display = "none";
    if (elements.searchEmptyState) {
      elements.searchEmptyState.style.display = "block";
    }
    if (elements.searchEmptyTitle) {
      elements.searchEmptyTitle.textContent = searchOut.isEmptyQuery
        ? t("searchEmptyWorkspace")
        : t("searchNoResultsTitle");
    }
    if (elements.searchEmptyDesc) {
      elements.searchEmptyDesc.textContent = searchOut.isEmptyQuery
        ? ""
        : t("searchNoResultsDesc", (state.searchQuery || "").trim());
    }
    if (elements.searchInput) {
      elements.searchInput.setAttribute("aria-activedescendant", "");
    }
    return;
  }

  listbox.style.display = "flex";
  if (elements.searchEmptyState) {
    elements.searchEmptyState.style.display = "none";
  }

  results.forEach((item, index) => {
    const optionId = `search-option-${index}`;
    const isSelected = index === state.searchSelectedIndex;

    const option = document.createElement("div");
    option.id = optionId;
    option.className = `search-result-option ${isSelected ? "is-active" : ""} ${item.link.hidden === true ? "is-hidden-bookmark" : ""}`.trim();
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", isSelected ? "true" : "false");
    option.dataset.index = String(index);
    option.dataset.linkId = item.link.id;

    // Left: Favicon + Title + Domain
    const left = document.createElement("div");
    left.className = "search-result-left";

    const faviconContainer = document.createElement("div");
    faviconContainer.className = "link-favicon-container";
    const placeholder = document.createElement("div");
    placeholder.className = "link-favicon-placeholder";
    placeholder.textContent = getDomainInitial(item.hostname || item.link.url);
    faviconContainer.appendChild(placeholder);
    left.appendChild(faviconContainer);

    const textCol = document.createElement("div");
    textCol.className = "search-result-text";

    const titleRow = document.createElement("div");
    titleRow.className = "search-result-title-row";

    const titleSpan = document.createElement("span");
    titleSpan.className = "search-result-title";
    appendHighlightedText(titleSpan, item.title, tokens);
    titleRow.appendChild(titleSpan);

    if (item.link.pinned) {
      const pinTag = document.createElement("span");
      pinTag.className = "search-result-pin-tag";
      pinTag.textContent = t("searchSectionPinned");
      titleRow.appendChild(pinTag);
    }

    if (item.link.isTemp) {
      const tempPill = createTempExpiryBadge(item.link);
      if (tempPill) titleRow.appendChild(tempPill);
    }

    if (item.link.hidden === true) {
      titleRow.appendChild(createHiddenIndicatorBadge());
    }

    textCol.appendChild(titleRow);

    const domainSpan = document.createElement("span");
    domainSpan.className = "search-result-domain";
    const displayHostAndPath = item.urlPath
      ? `${item.hostname}${item.urlPath}`
      : item.hostname;
    appendHighlightedText(domainSpan, displayHostAndPath, tokens);
    textCol.appendChild(domainSpan);

    left.appendChild(textCol);
    option.appendChild(left);

    // Right: Badge + Category / Group
    const right = document.createElement("div");
    right.className = "search-result-right";

    if (item.badge) {
      const badgeSpan = document.createElement("span");
      const lowerBadge = item.badge.toLowerCase();
      const isStandardBadge = ["local", "dev", "test", "prod"].includes(lowerBadge);
      badgeSpan.className = `link-badge search-result-badge ${isStandardBadge ? `badge-${lowerBadge}` : "badge-custom"}`;
      appendHighlightedText(badgeSpan, item.badge, tokens);
      right.appendChild(badgeSpan);
    }

    const breadcrumb = document.createElement("span");
    breadcrumb.className = "search-result-breadcrumb";

    const catSpan = document.createElement("span");
    catSpan.className = "search-result-category";
    appendHighlightedText(catSpan, item.categoryName, tokens);
    breadcrumb.appendChild(catSpan);

    const sep = document.createElement("span");
    sep.className = "search-result-sep";
    sep.textContent = "/";
    breadcrumb.appendChild(sep);

    const grpSpan = document.createElement("span");
    grpSpan.className = "search-result-group";
    appendHighlightedText(grpSpan, item.groupName, tokens);
    breadcrumb.appendChild(grpSpan);

    right.appendChild(breadcrumb);
    option.appendChild(right);

    option.addEventListener("mouseenter", () => {
      updateSearchActiveIndex(index, false);
    });

    option.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      openSearchResult(item, Boolean(e.ctrlKey || e.metaKey));
    });

    loadFaviconOnDemand(option, item.link.url);
    listbox.appendChild(option);
  });

  if (elements.searchInput) {
    elements.searchInput.setAttribute(
      "aria-activedescendant",
      `search-option-${state.searchSelectedIndex}`
    );
  }
}

function updateSearchActiveIndex(newIndex, scrollIntoView = true) {
  const count = state.searchResults.length;
  if (count === 0) {
    state.searchSelectedIndex = 0;
    elements.searchInput?.setAttribute("aria-activedescendant", "");
    return;
  }

  const normalized = ((newIndex % count) + count) % count;
  state.searchSelectedIndex = normalized;

  const listbox = elements.searchResultsListbox;
  if (listbox) {
    const options = listbox.querySelectorAll(".search-result-option");
    options.forEach((opt, idx) => {
      const active = idx === normalized;
      opt.classList.toggle("is-active", active);
      opt.setAttribute("aria-selected", active ? "true" : "false");
      if (active && scrollIntoView && typeof opt.scrollIntoView === "function") {
        opt.scrollIntoView({ block: "nearest" });
      }
    });
  }

  elements.searchInput?.setAttribute("aria-activedescendant", `search-option-${normalized}`);
}

function openSearchResult(item, openInNewTab = false) {
  if (!item || !item.link) return;
  const link = item.link;
  const groupId = item.group?.id || link.groupId;

  if (groupId) {
    recordGroupClick(groupId).catch(() => {});
  }
  recordLinkClick(link.id).catch(() => {});

  closeSearchModal();

  if (openInNewTab) {
    if (typeof chrome !== "undefined" && chrome.tabs?.create) {
      chrome.tabs.create({ url: link.url, active: false });
    } else if (typeof window !== "undefined" && typeof window.open === "function") {
      window.open(link.url, "_blank");
    }
    return;
  }

  if (typeof window !== "undefined" && window.location) {
    window.location.href = link.url;
  }
}

function handleSearchDialogKeydown(e) {
  if (!state.isSearchOpen) return;

  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeSearchModal();
    return;
  }

  if (e.key === "ArrowDown") {
    e.preventDefault();
    e.stopPropagation();
    updateSearchActiveIndex(state.searchSelectedIndex + 1, true);
    return;
  }

  if (e.key === "ArrowUp") {
    e.preventDefault();
    e.stopPropagation();
    updateSearchActiveIndex(state.searchSelectedIndex - 1, true);
    return;
  }

  if (e.key === "Enter") {
    // Do not intercept Enter if focus is explicitly on the close or shortcut settings button
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (
      activeEl &&
      activeEl !== elements.searchInput &&
      String(activeEl.tagName || "").toUpperCase() === "BUTTON"
    ) {
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const selected = state.searchResults[state.searchSelectedIndex];
    if (selected) {
      openSearchResult(selected, Boolean(e.ctrlKey || e.metaKey));
    }
    return;
  }

  if (e.key === "Tab" && elements.searchDialog) {
    const focusables = Array.from(
      elements.searchDialog.querySelectorAll("input, button")
    ).filter((node) => !node.disabled);
    if (focusables.length > 0) {
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = typeof document !== "undefined" ? document.activeElement : null;
      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }
}

function handleGlobalSearchKeydown(e) {
  if (state.isUnifiedSettingsOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeUnifiedSettingsModal();
    }
    return;
  }

  if (state.isSearchOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeSearchModal();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key?.toLowerCase() === "k") {
      e.preventDefault();
      elements.searchInput?.focus();
    }
    return;
  }

  const activeEl = typeof document !== "undefined" ? document.activeElement : null;
  const hasOpenPopover = elements.bgPopoverContainer?.style?.display === "block";
  const hasBlockingModal = Boolean(state.activeModal || state.isUnifiedSettingsOpen || hasOpenPopover);

  const decision = evaluateSearchShortcut(e, {
    activeElement: activeEl,
    hasBlockingModal
  });

  if (decision.shouldOpen) {
    if (decision.preventDefault && typeof e.preventDefault === "function") {
      e.preventDefault();
    }
    openSearchModal("", activeEl);
    return;
  }

  const envDecision = evaluateEnvFilterShortcut(e, {
    activeElement: activeEl,
    hasBlockingModal,
    isSearchOpen: Boolean(state.isSearchOpen)
  });

  if (envDecision.shouldCycle) {
    if (envDecision.preventDefault && typeof e.preventDefault === "function") {
      e.preventDefault();
    }
    cycleEnvFilter();
  }
}

function openExtensionShortcutSettings() {
  const isFirefox =
    typeof navigator !== "undefined" && /firefox/i.test(navigator.userAgent || "");
  const targetUrl = isFirefox ? "about:addons" : "chrome://extensions/shortcuts";

  if (typeof chrome !== "undefined" && chrome.tabs?.create) {
    chrome.tabs.create({ url: targetUrl }).catch(() => {
      alert(
        isFirefox
          ? "Open about:addons and click the Gear icon -> Manage Extension Shortcuts to customize shortcuts."
          : "Open chrome://extensions/shortcuts in your address bar to customize extension shortcuts."
      );
    });
  } else {
    alert(
      `To customize extension shortcuts, open ${targetUrl} in your browser.`
    );
  }
}

export {
  state,
  elements,
  getDomainInitial,
  loadFaviconOnDemand,
  createGroupCard,
  createLinkItem,
  createPinnedCard,
  renderPinnedShelf,
  renderGroups,
  renderCategoryTabs,
  renderCategoryContent,
  switchCategory,
  parseSearchHash,
  clearLinkDragState,
  cycleEnvFilter,
  setEnvFilter,
  setShowHiddenBookmarks,
  toggleHiddenBookmarksVisibility,
  isLinkVisibleInCurrentView,
  openAddLinkModal,
  openEditLinkModal,
  updateGroupLinksExpandState,
  openSearchModal,
  closeSearchModal,
  openUnifiedSettingsModal,
  closeUnifiedSettingsModal,
  switchUnifiedSettingsTab,
  refreshSearchResults,
  handleSearchDialogKeydown,
  handleGlobalSearchKeydown,
  computeTabScrollOverflow,
  setGroupLayout,
  handleCleanExpiredTempLinks,
  initWorkbench
};
