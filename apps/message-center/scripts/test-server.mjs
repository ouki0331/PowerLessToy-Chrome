import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = Number(process.env.PORT) || 8080;
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

const SAMPLE_SOURCES = [
  { source: "nginx-gateway", pathPrefix: "/mnt/wsl/docker/nginx/logs/error.log" },
  { source: "php-fpm-app", pathPrefix: "/mnt/wsl/docker/php-app/storage/logs/laravel.log" },
  { source: "php-worker-01", pathPrefix: "/mnt/wsl/docker/php-worker/var/log/worker.log" },
  { source: "mysql-primary", pathPrefix: "/mnt/wsl/docker/mysql/logs/mysqld-error.log" },
  { source: "redis-cache", pathPrefix: "/mnt/wsl/docker/redis/logs/redis.log" },
  { source: "order-service", pathPrefix: "/mnt/wsl/docker/order-api/logs/app-error.log" }
];

const SAMPLE_TEMPLATES = [
  {
    level: "critical",
    title: "Container OOM Exit (Exit 137)",
    messages: [
      "Container exited with code 137 (SIGKILL - Out of Memory).",
      "PHP-FPM master process terminated unexpectedly; upstream unavailable."
    ]
  },
  {
    level: "error",
    title: "PHP Fatal Error",
    messages: [
      "Uncaught PDOException: SQLSTATE[HY000] [2002] Connection refused in /var/www/html/db.php:88",
      "Uncaught TypeError: Cannot access offset of type string on string in OrderController.php:214",
      "Allowed memory size of 134217728 bytes exhausted (tried to allocate 20480 bytes)"
    ]
  },
  {
    level: "error",
    title: "Nginx 502 Bad Gateway",
    messages: [
      "connect() failed (111: Connection refused) while connecting to upstream fastcgi://php-fpm:9000",
      "upstream timed out (110: Connection timed out) while reading response header from upstream"
    ]
  },
  {
    level: "warning",
    title: "Slow Query / Latency Warning",
    messages: [
      "Slow query detected (3.82s): SELECT * FROM audit_logs WHERE created_at > ...",
      "Upstream response time exceeded threshold: 2.94s (limit 1.5s)",
      "Queue backlog growing: 428 pending jobs in default queue"
    ]
  },
  {
    level: "info",
    title: "Container Health Status Changed",
    messages: [
      "Container restarted automatically and passed healthcheck.",
      "Log rotation completed; switched to new log file descriptor."
    ]
  }
];

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function generateRandomLog(overrides = {}) {
  const src = pick(SAMPLE_SOURCES);
  const tpl = pick(SAMPLE_TEMPLATES);
  const lineNum = Math.floor(Math.random() * 900) + 10;
  return {
    type: "notify",
    level: overrides.level || tpl.level,
    source: overrides.source || src.source,
    title: overrides.title || tpl.title,
    message: overrides.message || pick(tpl.messages),
    path: overrides.path !== undefined ? overrides.path : `${src.pathPrefix}:${lineNum}`,
    timestamp: Date.now()
  };
}

// ---------------------------------------------------------------------------
// Zero-dependency RFC 6455 WebSocket Frame Encoder / Decoder
// ---------------------------------------------------------------------------
function encodeFrame(payloadBuf, opcode = 0x1) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

function sendWsText(socket, text) {
  if (socket.destroyed || !socket.writable) return false;
  try {
    socket.write(encodeFrame(Buffer.from(text, "utf8"), 0x1));
    return true;
  } catch {
    return false;
  }
}

function parseFrames(buffer) {
  const frames = [];
  let offset = 0;

  while (offset + 2 <= buffer.length) {
    const firstByte = buffer[offset];
    const secondByte = buffer[offset + 1];
    const opcode = firstByte & 0x0f;
    const masked = (secondByte & 0x80) !== 0;
    let payloadLen = secondByte & 0x7f;
    let cursor = offset + 2;

    if (payloadLen === 126) {
      if (cursor + 2 > buffer.length) break;
      payloadLen = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (payloadLen === 127) {
      if (cursor + 8 > buffer.length) break;
      payloadLen = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }

    const maskLen = masked ? 4 : 0;
    if (cursor + maskLen + payloadLen > buffer.length) break;

    let payload = buffer.subarray(cursor + maskLen, cursor + maskLen + payloadLen);
    if (masked) {
      const mask = buffer.subarray(cursor, cursor + 4);
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ mask[i % 4];
      }
      payload = unmasked;
    }

    frames.push({ opcode, payload });
    offset = cursor + maskLen + payloadLen;
  }

  return { frames, remaining: buffer.subarray(offset) };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 1024 * 1024) reject(new Error("Body too large"));
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*"
  });
  res.end(JSON.stringify(data));
}

export function createTestServer({ port = DEFAULT_PORT, quiet = false } = {}) {
  const clients = new Set();
  let streamTimer = null;
  let streamIntervalMs = 1500;
  let totalSent = 0;
  const recentSent = [];

  const log = (...args) => {
    if (!quiet) console.log(...args);
  };

  function broadcast(payload) {
    const normalized = {
      type: "notify",
      level: payload.level || "info",
      source: payload.source || "test-server",
      title: payload.title || "Test Alert",
      message: payload.message || "",
      path: payload.path || "",
      id: payload.id || undefined,
      timestamp: payload.timestamp || Date.now()
    };

    const json = JSON.stringify(normalized);
    let delivered = 0;
    for (const sock of clients) {
      if (sendWsText(sock, json)) delivered++;
    }

    totalSent++;
    recentSent.unshift({ ...normalized, delivered });
    if (recentSent.length > 50) recentSent.length = 50;
    log(`[Broadcast -> ${delivered} client(s)] [${normalized.level}] [${normalized.source}] ${normalized.title}`);
    return { delivered, payload: normalized };
  }

  function startStream(intervalMs) {
    stopStream();
    streamIntervalMs = Math.max(150, Math.min(30000, Number(intervalMs) || 1500));
    streamTimer = setInterval(() => {
      broadcast(generateRandomLog());
    }, streamIntervalMs);
    log(`[Stream] Started continuous random stream every ${streamIntervalMs}ms`);
  }

  function stopStream() {
    if (streamTimer) {
      clearInterval(streamTimer);
      streamTimer = null;
      log("[Stream] Stopped");
    }
  }

  function runBurst({ mode = "random", count = 20, durationMs = 1500 }) {
    const safeCount = Math.max(1, Math.min(100, Number(count) || 20));
    const safeDuration = Math.max(200, Math.min(10000, Number(durationMs) || 1500));
    const stepMs = Math.floor(safeDuration / safeCount);
    const fixedSrc = pick(SAMPLE_SOURCES);
    const fixedTitle = "Nginx 502 Bad Gateway (Burst Alert)";

    for (let i = 0; i < safeCount; i++) {
      setTimeout(() => {
        if (mode === "duplicate") {
          broadcast(
            generateRandomLog({
              level: "error",
              source: fixedSrc.source,
              title: fixedTitle,
              message: `Attempt ${i + 1}/${safeCount}: upstream fastcgi://php-fpm:9000 connection refused`,
              path: `${fixedSrc.pathPrefix}:${120 + i}`
            })
          );
        } else {
          broadcast(generateRandomLog());
        }
      }, i * stepMs);
    }
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url, `http://localhost:${port}`);

    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      res.end();
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(buildConsoleHtml(port));
      return;
    }

    if (req.method === "GET" && reqUrl.pathname === "/api/status") {
      sendJson(res, 200, {
        clients: clients.size,
        streamRunning: Boolean(streamTimer),
        streamIntervalMs,
        totalSent,
        recentSent: recentSent.slice(0, 20)
      });
      return;
    }

    try {
      if (req.method === "POST" && (reqUrl.pathname === "/notify" || reqUrl.pathname === "/api/send")) {
        const body = await readJsonBody(req);
        const delayMs = Math.max(0, Math.min(15000, Number(body.delayMs) || 0));
        const payload = body.random ? generateRandomLog(body) : body;
        if (delayMs > 0) {
          setTimeout(() => broadcast(payload), delayMs);
          sendJson(res, 202, { ok: true, scheduledInMs: delayMs });
        } else {
          const result = broadcast(payload);
          sendJson(res, 200, { ok: true, ...result });
        }
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/stream/start") {
        const body = await readJsonBody(req);
        startStream(body.intervalMs);
        sendJson(res, 200, { ok: true, streamRunning: true, streamIntervalMs });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/stream/stop") {
        stopStream();
        sendJson(res, 200, { ok: true, streamRunning: false });
        return;
      }

      if (req.method === "POST" && reqUrl.pathname === "/api/burst") {
        const body = await readJsonBody(req);
        const delayMs = Math.max(0, Math.min(15000, Number(body.delayMs) || 0));
        if (delayMs > 0) {
          setTimeout(() => runBurst(body), delayMs);
        } else {
          runBurst(body);
        }
        sendJson(res, 200, { ok: true, started: true, delayMs });
        return;
      }
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
      return;
    }

    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not Found");
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (!key) {
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        ""
      ].join("\r\n")
    );

    clients.add(socket);
    log(`[WS] Extension connected (total: ${clients.size})`);

    sendWsText(
      socket,
      JSON.stringify({
        type: "notify",
        level: "info",
        source: "message-center-server",
        title: "WebSocket Connected",
        message: `Connected to local test server at ws://localhost:${port}`,
        path: "",
        timestamp: Date.now()
      })
    );

    let rxBuf = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      rxBuf = Buffer.concat([rxBuf, chunk]);
      const { frames, remaining } = parseFrames(rxBuf);
      rxBuf = remaining;

      for (const frame of frames) {
        if (frame.opcode === 0x8) {
          try {
            socket.write(encodeFrame(Buffer.alloc(0), 0x8));
          } catch {}
          socket.end();
          return;
        }
        if (frame.opcode === 0x9) {
          try {
            socket.write(encodeFrame(frame.payload, 0xa));
          } catch {}
          continue;
        }
        if (frame.opcode === 0x1) {
          const text = frame.payload.toString("utf8");
          try {
            const parsed = JSON.parse(text);
            if (parsed.type === "ping") {
              sendWsText(socket, JSON.stringify({ type: "pong", ts: Date.now() }));
            }
          } catch {
            // ignore non-JSON
          }
        }
      }
    });

    const cleanup = () => {
      if (clients.delete(socket)) {
        log(`[WS] Extension disconnected (total: ${clients.size})`);
      }
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
  });

  function close() {
    stopStream();
    for (const sock of clients) {
      try {
        sock.destroy();
      } catch {}
    }
    clients.clear();
    return new Promise((resolve) => server.close(resolve));
  }

  return { server, broadcast, startStream, stopStream, runBurst, close };
}

function buildConsoleHtml(port) {
  return `<!DOCTYPE html>
<html lang="ja">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>PowerLessToy Message Center · Test Console</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      background: #0b1120;
      color: #e2e8f0;
      font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      padding: 24px;
      max-width: 960px;
      margin: 0 auto;
      line-height: 1.5;
    }
    h1 { font-size: 20px; margin-bottom: 6px; color: #f8fafc; }
    .subtitle { font-size: 13px; color: #94a3b8; margin-bottom: 20px; }
    .stats {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 12px;
      margin-bottom: 20px;
    }
    .stat-card {
      background: #111c34;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 14px 16px;
    }
    .stat-label { font-size: 12px; color: #94a3b8; }
    .stat-value { font-size: 22px; font-weight: 700; color: #f8fafc; margin-top: 4px; }
    .stat-value.ok { color: #4ade80; }
    .stat-value.warn { color: #fbbf24; }
    .grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
      margin-bottom: 20px;
    }
    @media (max-width: 760px) { .grid { grid-template-columns: 1fr; } }
    .panel {
      background: #111c34;
      border: 1px solid #1e293b;
      border-radius: 10px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .panel h2 { font-size: 15px; color: #f8fafc; }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .field label { font-size: 12px; color: #94a3b8; }
    input, select, textarea {
      background: #0b1120;
      border: 1px solid #334155;
      border-radius: 6px;
      padding: 8px 10px;
      color: #f8fafc;
      font-size: 13px;
      font-family: inherit;
    }
    textarea { resize: vertical; min-height: 60px; }
    .row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
    button {
      background: #1e293b;
      border: 1px solid #334155;
      color: #f8fafc;
      padding: 8px 14px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
      font-weight: 500;
    }
    button:hover { background: #334155; }
    button.primary { background: #2563eb; border-color: #3b82f6; }
    button.primary:hover { background: #1d4ed8; }
    button.danger { background: #b91c1c; border-color: #ef4444; }
    button.danger:hover { background: #991b1b; }
    button.warning { background: #b45309; border-color: #f59e0b; }
    button.warning:hover { background: #92400e; }
    .hint { font-size: 12px; color: #94a3b8; }
    .feed {
      background: #0b1120;
      border: 1px solid #1e293b;
      border-radius: 8px;
      padding: 10px;
      max-height: 260px;
      overflow-y: auto;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .feed-item {
      padding: 6px 8px;
      border-radius: 5px;
      background: #111c34;
      border-left: 3px solid #38bdf8;
    }
    .feed-item.error { border-left-color: #ef4444; }
    .feed-item.critical { border-left-color: #f43f5e; }
    .feed-item.warning { border-left-color: #f59e0b; }
  </style>
</head>
<body>
  <h1>PowerLessToy Message Center · Test Console / テストコンソール</h1>
  <p class="subtitle">WebSocket: ws://localhost:${port} · HTTP API: POST http://localhost:${port}/notify</p>

  <div class="stats">
    <div class="stat-card">
      <div class="stat-label">Connected Clients / 接続中クライアント</div>
      <div id="stat-clients" class="stat-value">0</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Stream Status / 連続送信状態</div>
      <div id="stat-stream" class="stat-value">Stopped</div>
    </div>
    <div class="stat-card">
      <div class="stat-label">Total Sent / 累計送信数</div>
      <div id="stat-total" class="stat-value">0</div>
    </div>
  </div>

  <div class="grid">
    <div class="panel">
      <h2>1. Stream &amp; Burst Tests / 連続・バースト送信テスト</h2>
      <div class="row">
        <label style="font-size:12px;color:#94a3b8;">Interval:</label>
        <select id="stream-interval">
          <option value="300">300ms (Ultra High)</option>
          <option value="800">800ms (High)</option>
          <option value="1500" selected>1.5s (Normal)</option>
          <option value="4000">4.0s (Low)</option>
        </select>
        <button id="btn-stream-start" class="primary">Start Stream / 連続送信開始</button>
        <button id="btn-stream-stop" class="danger">Stop / 停止</button>
      </div>

      <div class="row">
        <button id="btn-burst-dup" class="warning">Duplicate Burst (15 / 1s)</button>
        <button id="btn-burst-rand" class="danger">Random Burst (25 / 2s)</button>
      </div>
      <p class="hint">
        • <b>Duplicate Burst</b>: verifies 3s dedup merging (×N badge).<br />
        • <b>Random Burst</b>: verifies max 5 visible toasts and overflow folding.
      </p>

      <div class="row">
        <button id="btn-delay-single">Delayed Single (4s · Unfocused OS Test)</button>
        <button id="btn-delay-burst">Delayed Burst (4s · OS Throttle Test)</button>
      </div>
      <p class="hint">Click and switch focus to a terminal/desktop within 4 seconds to test OS notifications.</p>
    </div>

    <div class="panel">
      <h2>2. Custom Single Alert / カスタム単発送信</h2>
      <div class="row">
        <div class="field" style="flex:1;">
          <label>Level</label>
          <select id="f-level">
            <option value="error">error</option>
            <option value="critical">critical</option>
            <option value="warning">warning</option>
            <option value="info">info</option>
          </select>
        </div>
        <div class="field" style="flex:1;">
          <label>Source</label>
          <input id="f-source" value="php-fpm-app" />
        </div>
      </div>
      <div class="field">
        <label>Title</label>
        <input id="f-title" value="PHP Fatal Error" />
      </div>
      <div class="field">
        <label>Message</label>
        <textarea id="f-message">Uncaught PDOException: SQLSTATE[HY000] [2002] Connection refused</textarea>
      </div>
      <div class="field">
        <label>Log Path</label>
        <input id="f-path" value="/mnt/wsl/docker/php-app/storage/logs/laravel.log:214" />
      </div>
      <div class="row">
        <button id="btn-send-custom" class="primary">Send Custom / 送信</button>
        <button id="btn-send-random">Send Random / ランダム1件</button>
      </div>
    </div>
  </div>

  <div class="panel">
    <h2>Recent Dispatched Logs (Server View) / サーバー送信履歴</h2>
    <div id="feed" class="feed"></div>
  </div>

  <script>
    async function post(path, body = {}) {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      return res.json();
    }

    async function refreshStatus() {
      try {
        const res = await fetch('/api/status');
        const data = await res.json();
        const cEl = document.getElementById('stat-clients');
        cEl.textContent = data.clients;
        cEl.className = 'stat-value ' + (data.clients > 0 ? 'ok' : 'warn');

        const sEl = document.getElementById('stat-stream');
        sEl.textContent = data.streamRunning ? ('Running (' + data.streamIntervalMs + 'ms)') : 'Stopped';
        sEl.className = 'stat-value ' + (data.streamRunning ? 'ok' : '');

        document.getElementById('stat-total').textContent = data.totalSent;

        const feed = document.getElementById('feed');
        feed.textContent = '';
        for (const item of data.recentSent || []) {
          const div = document.createElement('div');
          div.className = 'feed-item ' + (item.level || 'info');
          const time = new Date(item.timestamp).toLocaleTimeString();
          div.textContent = '[' + time + '] [' + item.level.toUpperCase() + '] [' + item.source + '] ' + item.title + ' — ' + item.message + (item.path ? ' (' + item.path + ')' : '');
          feed.appendChild(div);
        }
      } catch {}
    }

    document.getElementById('btn-stream-start').addEventListener('click', async () => {
      const intervalMs = Number(document.getElementById('stream-interval').value);
      await post('/api/stream/start', { intervalMs });
      refreshStatus();
    });

    document.getElementById('btn-stream-stop').addEventListener('click', async () => {
      await post('/api/stream/stop');
      refreshStatus();
    });

    document.getElementById('btn-burst-dup').addEventListener('click', async () => {
      await post('/api/burst', { mode: 'duplicate', count: 15, durationMs: 1000 });
    });

    document.getElementById('btn-burst-rand').addEventListener('click', async () => {
      await post('/api/burst', { mode: 'random', count: 25, durationMs: 2000 });
    });

    document.getElementById('btn-delay-single').addEventListener('click', async () => {
      await post('/api/send', { random: true, delayMs: 4000 });
    });

    document.getElementById('btn-delay-burst').addEventListener('click', async () => {
      await post('/api/burst', { mode: 'random', count: 15, durationMs: 1500, delayMs: 4000 });
    });

    document.getElementById('btn-send-custom').addEventListener('click', async () => {
      await post('/api/send', {
        level: document.getElementById('f-level').value,
        source: document.getElementById('f-source').value,
        title: document.getElementById('f-title').value,
        message: document.getElementById('f-message').value,
        path: document.getElementById('f-path').value
      });
      refreshStatus();
    });

    document.getElementById('btn-send-random').addEventListener('click', async () => {
      await post('/api/send', { random: true });
      refreshStatus();
    });

    refreshStatus();
    setInterval(refreshStatus, 1000);
  </script>
</body>
</html>`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const instance = createTestServer({ port: DEFAULT_PORT });
  instance.server.listen(DEFAULT_PORT, () => {
    console.log("PowerLessToy Message Center Test Server running:");
    console.log(`  - WebSocket:    ws://localhost:${DEFAULT_PORT}`);
    console.log(`  - Test Console: http://localhost:${DEFAULT_PORT}`);
    console.log(`  - HTTP Notify:  POST http://localhost:${DEFAULT_PORT}/notify`);
  });
}
