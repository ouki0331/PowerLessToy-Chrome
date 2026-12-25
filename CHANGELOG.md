# Changelog

All notable changes to **PowerLessToy** (`apps/bookmark-organizer`) are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

---

## [0.10.0] - 2026-12-25

### Added
- **Peer-Level Floating Scratchpad (Temporary Text Relay)**:
  - Upgraded the draggable 4-edge-snapping floating dock with two distinct peer buttons: **To-Do** and **Notes (Scratchpad)**, allowing one-hover/one-click access to either panel without nesting Notes inside To-Do tabs.
  - Lightweight slot pills (`#1`, `#2`, `#3`, up to 8 slots with inline double-click rename and delete), auto-saving textarea (200ms debounce, isolated `powerless_toy_scratchpad_v1` storage with real-time cross-tab sync), and an offline utility bar (**Copy**, **JSON 2-space pretty-print**, **Mono** font toggle, **Clear** with 5-second **Undo**, and line/char stats).
  - Terminal quick-append in `Ctrl+Shift+K` / `Cmd+Shift+K` via `n <text>` / `note <text>` (or `note` to open Scratchpad directly), plus a peer **Scratchpad** entry in the New Tab More Menu.

---

## [0.9.0] - 2026-12-25

### Added
- **5 Dark Theme Presets**:
  - Added `Midnight Slate`, `Tokyo Night`, `Nord Frost`, `Everforest Dark`, and `Warm Espresso` dark theme presets with zero-FOUC initialization (`theme-init.js`), available in Unified Settings → General and the appearance dock (100% excluded from bookmark JSON export).
- **Temporary Bookmark Stash (`Temp Stash`)**:
  - Added one-click **Save to Temp Stash** (`30d` / `60d` TTL) in `Ctrl+Shift+K` Quick Capture with expiry badges (`Xd left` / `Expired`), one-click **Clean Expired** sweep, and automatic promotion to permanent bookmark when dragged/moved into any regular group.
- **Ctrl+Shift+K Environment Filter**:
  - Added an `ALL / LOCAL / DEV / TEST / PROD` filter pill bar inside the Spotlight overlay with `Ctrl+E` (macOS, avoiding Option+E dead-key accents) / `Alt+E` (Windows/Linux) cycling and inline `@prod` / `env:dev` token filtering.
- **To-Do Quality-of-Life Enhancements**:
  - Pasting multi-line text into the To-Do composer automatically splits lines into individual tasks (stripping common Markdown/bullet prefixes).
  - Completing a task automatically removes it from Focus and unbinds it from the Focus Timer bar.

### Fixed
- **Single-Tab Reuse on `chrome://newtab/`**: Recognized normal-window `chrome://newtab/` and `edge://newtab/` as existing Bookmark Organizer tabs so pressing `Ctrl+Shift+K` reuses the single open tab instead of opening duplicates.
- **Incognito Mode Window Isolation**: Prevented Incognito shortcuts and link launches from stealing focus to normal windows (using `chrome.action.openPopup()` on Incognito restricted pages and preserving `windowId` for opened links).

---

## [0.8.1] - 2026-12-17

### Added
- **Unlock Copy & Selection Command**:
  - Added an on-demand **Unlock Copy & Selection** toggle command in `Ctrl+Shift+K` / `Cmd+Shift+K` (`unlock` / `copy`) that injects into the active page's `MAIN` world via existing `scripting` + `activeTab` permissions (zero new permissions) to bypass `user-select: none`, `copy`, `selectstart`, and `contextmenu` restrictions on the current page.

### Fixed
- **Shadow DOM Keyboard Leakage on Hotkey-Heavy Sites (GitHub, YouTube, Gmail, Jira)**:
  - Stopped `keydown`, `keyup`, and `keypress` propagation at the Shadow DOM boundaries in both `src/content/overlay.js` and `src/content/todo-drawer.js`, preventing host pages from stealing focus (such as GitHub's `s` / `/` search shortcuts) while typing inside the Spotlight overlay or To-Do drawer.

---

## [0.8.0] - 2026-12-16

### Added
- **Unified Settings Center**:
  - Consolidated all scattered preferences into a single macOS-style two-column Settings overlay opened from a dedicated header gear button (`#openSettingsBtn`), while slimming the More Actions (`...`) menu down to operational actions only.
  - Organized into 5 clear tabs (`General`, `Dictionary & AI`, `Voice & TTS`, `To-Do & Focus`, and `Data & Shortcuts`) supporting keyboard navigation and full adaptation to light, dark, and all 7 pastel/botanical light themes.
- **AI Model Live Quota Verification & Automatic 429/404 Fallback**:
  - Added a one-click **Verify Working** probe in Dictionary & AI Settings to test candidate Gemini free-tier models with minimal 1-token pings, marking verified working models (`✓`) at the top and hiding zero-quota models in Free Tier mode.
  - Added automatic runtime fallback on HTTP `429`/`404` across up to 4 candidate models for both AI Translation and AI Context Explanation, remembering working models and displaying a subtle `Auto: <model>` badge in the popover.

---

## [0.7.0] - 2026-12-14

### Added
- **Single-Task Focus Timer (Integrated into Floating To-Do Drawer)**:
  - Compact Focus Timer bar inside the Tasks view (`15m` / `25m` / `45m` presets, Start/Pause/Resume/Reset, mute toggle) plus per-task quick-start buttons on active items.
  - Subtle remaining-time countdown indicator on the floating edge handle (`25m`, or `00:45` under 1 minute) synchronized in real time across all open tabs with zero extra manifest permissions.
  - Gentle offline Web Audio two-tone completion chime and automatic `Focused` session logging in the **Log** tab (deduplicated across tabs by `sessionId`).
  - Terminal quick-start in `Ctrl+Shift+K` / `Cmd+Shift+K` via `focus`, `focus 15`, or `focus 25 <task>`.
- **Dual-Engine Offline & Self-Hosted TTS Pronunciation**:
  - **Browser Offline Voices**: Select and preview separate English and Japanese system voices (`speechSynthesis`) with adjustable playback speed (`0.8x`–`1.25x`).
  - **Local / Self-Hosted TTS Server**: OpenAI-compatible `/v1/audio/speech` & `/v1/audio/voices` support (tested with Kokoro-FastAPI CPU) proxied via the Background Service Worker with on-demand `optional_host_permissions` and automatic silent fallback to browser TTS when the server is unreachable.

---

## [0.6.0] - 2026-12-13

### Added
- **Floating Snap-to-Edge To-Do Drawer (100% Local & Isolated)**:
  - Unobtrusive, translucent floating handle (`0.3` idle opacity, `0.95` on hover) that can be dragged anywhere in the viewport and automatically snaps to the nearest of all 4 edges (`top`, `bottom`, `left`, `right`), syncing its docked edge and offset ratio across all tabs.
  - Hover-to-open (configurable delay, default `220ms`), click-to-toggle, click-outside auto-hide (bypassed when Pinned), and `Escape` to close.
  - Calm ADHD-friendly Tasks view (quick single-line composer, `!` prefix or star for Focus pinning, optional current-page link attachment, inline editing, collapsible Completed list) plus a chronological **Log** view recording created & completed timestamps.
  - Terminal-like quick-add inside `Ctrl+Shift+K` / `Cmd+Shift+K` (`t <task>`, `t !<task>`, `todo`) and global `Alt+Shift+T` shortcut toggle, plus a **To-Do Drawer** entry in the New Tab More Menu.
- **Firefox AMO Publishing Readiness**:
  - Updated Gecko extension ID to `powerlesstoy@ouki0331.github.io`, added top-level `icons` for `about:addons` / AMO, and updated extension description to be cross-browser.
  - Added `npm run lint:firefox` (`--warnings-as-errors`) and `npm run package:firefox` (`web-ext build`) scripts to generate AMO-ready `.zip` artifacts.

### Fixed
- Eliminated all 8 `web-ext lint` `UNSAFE_VAR_ASSIGNMENT` warnings in `src/content/overlay.js` and `src/newtab/app.js` by replacing dynamic `innerHTML` assignments with safe DOM construction (`0 errors, 0 warnings`).
- Handled `OPEN_SHORTCUTS_SETTINGS` gracefully on Firefox (avoiding `chrome://extensions/shortcuts` navigation errors).

---

## [0.5.1] - 2026-12-11

### Added
- **Local Browser & HTML Bookmark Importer (100% Offline)**:
  - Two-option import dialog: **JSON Backup** and **Import from Browser**.
  - Direct read of the current browser's bookmarks via `chrome.bookmarks.getTree()` as well as local Netscape Bookmark HTML file import with browser-specific export hints.
  - Four flattening strategies for deeply nested bookmark folders (`Breadcrumb`, `Flatten 2-Level`, `Single Group`, and `Auto-Group by Domain`) with live preview before import.
- **Dynamic Category Tab Paging (`<` / `>`)**:
  - Smooth horizontal tab scrolling with dynamic left/right paging arrows when category tabs overflow the viewport, mouse-wheel horizontal scroll, and automatic scroll-into-view for the active tab.
- **Group Layout Switcher (`Grid` vs `Rows`)**:
  - Toggle between multi-column masonry grid (`grid`) and full-width stacked rows (`rows`) so groups with uneven bookmark counts stay visually balanced.
- **3-State Toolbar Action Icon**:
  - Emerald Green icon when the exact current page URL is bookmarked.
  - Amber Gold icon when the current domain is bookmarked (with match count in tooltip) while the exact page is not.
  - Default Indigo icon when neither the page nor its domain is saved.
- **Hover More Menu**:
  - The top-right More Actions (`...`) dropdown now opens on mouse hover with a smooth close delay, while remaining keyboard-accessible.

### Fixed
- Fixed Chrome MV3 Service Worker `chrome.action.setIcon()` failing silently due to relative icon paths without a leading `/` (switched all toolbar icon maps to root-relative `/assets/icons/...` paths and added immediate active-tab icon sync on service worker wake).

---

## [0.5.0] - 2026-12-11

### Added
- **Offline EN → JA Reverse Dictionary**:
  - Indexed JMdict English glosses (`en:` keys) in IndexedDB so looking up English words offline returns Japanese translations alongside EN-EN definitions.
- **Model Tier Filtering & Split AI Configuration**:
  - Separate model selectors for **AI Dictionary Explanation** (`aiModel`) and **AI Quick Translation** (`translateModel`), with tier filtering (`All`, `Free Tier`, `Paid / Pro`).
  - Inline model dropdown selectors directly inside the Translation and Dictionary Explanation popovers for quick switching without opening Settings.
- **Gemini Model Auto-Detection & Quick AI Translation**:
  - Automatic available-model discovery via the Gemini API (`gemini-2.5-flash` default) with one-click translation from the text-selection tooltip and right-click context menu.
- **Dictionary v2 Selection Popover & Quick Lookup**:
  - Shadow DOM floating selection tooltip with one-click **Look up** and **Translate** actions, inline result popover, and `Alt+Shift+D` quick-lookup shortcut (each independently toggleable in Settings).
  - Improved lemmatization/prefix lookup and live dictionary pack installation progress.
- **7 Pastel & Botanical Light Theme Presets**:
  - Added `Dreamy Mist`, `Sky Porcelain`, `Sakura Milk`, `Wisteria Bento`, `Matcha Washi`, `Caramel Latte`, and `Sage Bento` presets with full EN/JA localization.
- **Workflow & Drag-and-Drop Enhancements**:
  - `Ctrl+Shift+K` / `Cmd+Shift+K` reuses an existing Bookmark Organizer tab instead of opening duplicates.
  - Quick Capture workspace tab selector + searchable Group combobox with automatic creation of new groups (removed 15-group display cap).
  - Drag-and-drop bookmarks between groups and across category tabs (in Manage Mode or via `Shift+Drag`), with automatic cleanup of empty source groups during drag moves.

---

## [0.4.0] - 2026-11-11

### Added
- **Offline Multi-Language Dictionary Engine**:
  - Local IndexedDB dictionary storage (`v2`) supporting verified official packs (EN-EN and JA-EN JMdict) with zero runtime network dependency.
- **BYOK AI Context Explanation**:
  - Bring-Your-Own-Key (OpenAI / Gemini) contextual word explanations with local response caching.
- **Group Combobox Improvements**:
  - Searchable group picker in Quick Capture with recent-usage sorting.

### Fixed
- Hardened dictionary database migration, chunked pack installation, and source verification.
- Stabilized in-page overlay injection after MV3 Service Worker restarts.

---

## [0.3.1] - 2026-11-10

### Added
- In-page command palette overlay (`Ctrl+Shift+K` / `Cmd+Shift+K`) injected on demand via `activeTab` + `scripting`.
- Unified single-stream search across bookmarks and dictionary entries.

### Fixed
- Fixed MV3 Service Worker ES module registration, New Tab priority routing, and cross-tab language synchronization.

---

## [0.3.0] - 2026-11-09

### Added
- Global Spotlight search palette (`Ctrl/Cmd+K` or `/`) with keyboard navigation.
- Quick Capture modal for saving the active browser tab into any category/group.
- Header action consolidation into the More Actions dropdown menu.
- Selective JSON export by category/group.

---

## [0.2.0] - 2026-11-06

### Added
- Environment badge filter cycling (`ALL → LOCAL → DEV → TEST → PROD`) via `E` shortcut or toolbar pill.
- Private bookmark visibility toggle and category-scoped Pinned Shelf.
- Expanded 50px bookmark row hit targets with isolated action buttons.
- Keyless Wikimedia Commons Background Gallery with local image upload (isolated IndexedDB store), opacity/scrim controls, and floating dock.
- Group sorting, drag-reordering, usage metrics, and NOAA solar sunrise/sunset automatic theme switching.
- Firefox Desktop Manifest V3 support alongside Chrome.

---

## [0.1.0] - 2026-10-18

### Added
- Initial monorepo scaffold and Bookmark Organizer MVP.
- New Tab Workbench with Category → Group → Link hierarchy, IndexedDB storage with optimistic concurrency control (`revision`), safe append/merge JSON import/export with pre-import snapshots and undo, expandable link details, and EN/JA bilingual UI.
