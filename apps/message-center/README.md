# PowerLessToy Message Center

Cross-browser (Chrome & Firefox MV3) WebSocket alert & log notification center.  
バックエンドのログ監視サーバーから WebSocket 経由でアラートを受信し、ブラウザのフォーカス状態に応じてページ内 Toast または OS ネイティブ通知（Linux / Windows / macOS）へ自動ルーティングします。

## Features / 主な機能

- **Focus-Aware Routing / フォーカス連動ルーティング**
  - **Browser Focused**: injects a Shadow DOM-isolated Toast into **only the single active tab** of the focused window, with one-click log `path` copy and hover-to-pause timer.
  - **Browser Unfocused / Restricted Tab**: automatically falls back to native OS notifications via `notifications.create`.
- **Anti-Flood Protection / フラッド抑制**
  - Coalesces identical alerts within a 3-second window (`×N` badge), caps visible in-page toasts at 5 with overflow folding, and throttles OS notification bursts (1.5s batching).
- **7-Day IndexedDB Log Archive & Dashboard / 7日間ログ保存と監視パネル**
  - Stores logs in IndexedDB with configurable retention (1–30 days, default 7 days; safety cap 20,000 records) and automatic pruning.
  - Full-page Log Dashboard (`src/options/index.html`) with keyword search, level/source/time-range filtering, pagination, JSON export, and one-click `path` copy.
- **Bilingual UI (JA / EN) / 日本語・英語切替対応**
  - Built-in `JA / EN` toggle in both Popup and Log Dashboard.
- **Resilient Keep-Alive / 常駐保活と自動再接続**
  - Bidirectional 20s `ping`/`pong` heartbeat, 65s pong timeout detection, exponential backoff reconnect, and 1-minute `alarms` watchdog.

## Message Schema (JSON)

```json
{
  "type": "notify",
  "id": "optional-dedup-key",
  "level": "info | warning | error | critical",
  "source": "nginx-gateway",
  "title": "Nginx 502 Bad Gateway",
  "message": "connect() failed while connecting to upstream fastcgi://php-fpm:9000",
  "path": "/mnt/wsl/docker/nginx/logs/error.log:214",
  "timestamp": 1766667984000
}
```

## Build & Load / ビルドと読み込み

```bash
cd apps/message-center
npm run build
```

- **Chrome**: open `chrome://extensions` → Developer Mode → Load unpacked → select `apps/message-center/dist/chrome` (or `apps/message-center`).
- **Firefox**: open `about:debugging#/runtime/this-firefox` → Load Temporary Add-on → select `apps/message-center/dist/firefox/manifest.json`.

## Zero-Dependency Test Server / テストサーバー起動

```bash
cd apps/message-center
npm run test-server
```

Open `http://localhost:8080` to test continuous random streams, duplicate/random bursts, and 4-second delayed unfocused OS notifications. You can also push directly via HTTP:

```bash
curl -X POST http://localhost:8080/notify \
  -H 'Content-Type: application/json' \
  -d '{"level":"error","source":"php-fpm","title":"PHP Fatal Error","message":"Connection refused","path":"/mnt/wsl/docker/php-app/storage/logs/laravel.log:88"}'
```
