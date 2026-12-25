# PowerLessToy

**PowerLessToy** started as a focused bookmark organizer for Chrome's New Tab page and has evolved into a lightweight, **all-in-one browser productivity hub**.

Instead of splitting every everyday browser utility into separate repositories and extensions, PowerLessToy brings the tools you actually reach for during daily browsing and development into one quiet, local-first workbench:

- **Bookmark & Environment Workbench**: Organize project links, dev/test/prod environments, and everyday sites by Workspace Tab and Group, with global search (`Ctrl/Cmd+K`), quick capture (`Ctrl/Cmd+Shift+K`), drag-and-drop reorganization, local browser/HTML/JSON import, 3-state toolbar bookmark indicator, and customizable themes & backgrounds.
- **Offline Dictionary & Quick AI Translate**: Select any word or phrase on any web page for instant offline EN-EN / JA-EN / EN-JA lookup (powered by local IndexedDB packs) or Bring-Your-Own-Key (BYOK) Gemini/OpenAI translation and contextual explanation.

See [`CHANGELOG.md`](CHANGELOG.md) for the full release history.

## Extensions

| Extension | Directory | Purpose | Status |
| --- | --- | --- | --- |
| Bookmark Organizer (Productivity Hub) | `apps/bookmark-organizer` | All-in-one New Tab bookmark workbench, offline dictionary & TTS, BYOK AI translation, floating To-Do/Focus Timer, and Scratchpad (`v0.10.0`) | Active (`v0.10.0`) |
| Element Remover | `apps/element-remover` | Select and remove designated elements from any web page | Skeleton |
| Message Center | `apps/message-center` | Receive, store, and display notifications | Skeleton |

## Repository Structure

```text
.
├── apps/                       # Independent Chrome extensions
│   ├── bookmark-organizer/
│   ├── element-remover/
│   └── message-center/
├── packages/
│   └── shared/                 # Reusable types, utilities, and UI (reserved)
├── docs/
│   ├── architecture.md         # Architecture conventions
│   └── product/                # Product specifications & design guidelines
└── scripts/
    └── validate-workspace.mjs  # Workspace consistency checks
```

Each extension follows Manifest V3 with the standard directory layers:

- `src/background`: Service Worker and browser-level events
- `src/content`: Content scripts injected into web pages
- `src/popup`: Toolbar action popup interface
- `src/options`: Persistent settings and options page
- `assets/icons`: Extension icons and store artwork
- `tests`: Unit and integration tests

All new extensions follow the directory layout, naming rules, permission principles, and checklists defined in [`apps/README.md`](apps/README.md).

## Agent Work Instructions

- [ブックマーク整理・インポート JSON 生成 Agent 指示書（日本語）](docs/agent-prompts/bookmark-classification-ja.md)

## Local Verification

Run workspace consistency checks:

```bash
node scripts/validate-workspace.mjs
```

Run test suite:

```bash
node --test apps/*/tests/*.test.js
```

## Release & Git Tag Rules (Agent Policy)

For every completed, verified, deliverable batch of changes in `apps/bookmark-organizer`:

1. Update version in `apps/bookmark-organizer/manifest.json` (and `package.json`) according to Semantic Versioning:
   - Patch (`0.2.x`): bug fixes
   - Minor (`0.x.0`): backward-compatible new features
   - Major (`x.0.0`): breaking changes
2. Inspect `git status` and `git diff` to ensure `test-data/`, temporary files, and personal bookmark data are never staged.
3. Commit with a clear message and push to `origin/main`.
4. Create an annotated Git tag `bookmark-organizer-vX.Y.Z` summarizing user-visible changes and push the tag to `origin`.
5. Never tag incomplete, unverified, or debug-only commits.

## Current Status

- [x] Monorepo workspace skeleton with 3 extension directories
- [x] Manifest V3 baseline manifests (Chrome & Firefox)
- [x] Automated workspace structure verification
- [x] Bookmark Organizer workbench, themes, drag-and-drop, and 3-state toolbar icon
- [x] Local JSON, HTML, and direct browser bookmark import with flattening preview
- [x] Offline EN-EN / JA-EN / EN-JA dictionary & BYOK AI translation/explanation
- [ ] Element Remover selection and removal functionality
- [ ] Message Center receiving and display functionality
