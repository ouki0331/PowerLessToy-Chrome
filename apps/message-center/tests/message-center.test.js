import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildTarget } from "../scripts/build-extension.js";
import { createTestServer } from "../scripts/test-server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, "..");

test("builds clean Chrome and Firefox MV3 manifests", () => {
  const chromeBuild = buildTarget("chrome");
  assert.equal(chromeBuild.manifest.manifest_version, 3);
  assert.equal(chromeBuild.manifest.background.service_worker, "src/background/index.js");
  assert.equal(chromeBuild.manifest.background.scripts, undefined);
  assert.equal(chromeBuild.manifest.browser_specific_settings, undefined);
  assert.equal(chromeBuild.manifest.options_ui.page, "src/options/index.html");
  assert.equal(fs.existsSync(path.join(chromeBuild.outDir, "assets/icons/icon-128.png")), true);
  assert.equal(fs.existsSync(path.join(chromeBuild.outDir, "src/common/i18n.js")), true);
  assert.equal(fs.existsSync(path.join(chromeBuild.outDir, "src/common/log-db.js")), true);
  assert.equal(fs.existsSync(path.join(chromeBuild.outDir, "src/options/index.html")), true);

  const firefoxBuild = buildTarget("firefox");
  assert.equal(firefoxBuild.manifest.manifest_version, 3);
  assert.deepEqual(firefoxBuild.manifest.background.scripts, [
    "src/common/i18n.js",
    "src/common/log-db.js",
    "src/background/index.js"
  ]);
  assert.equal(firefoxBuild.manifest.background.service_worker, undefined);
  assert.equal(firefoxBuild.manifest.browser_specific_settings.gecko.id, "message-center@powerless-toy.local");
});

test("zero-dependency test server handles WebSocket ping/pong and HTTP /notify broadcast", async () => {
  const port = 18981;
  const instance = createTestServer({ port, quiet: true });
  await new Promise((resolve) => instance.server.listen(port, resolve));

  try {
    const htmlRes = await fetch(`http://localhost:${port}/`);
    assert.equal(htmlRes.status, 200);

    const ws = new WebSocket(`ws://localhost:${port}`);
    const received = [];

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("WebSocket handshake/ping timeout")), 4000);
      ws.addEventListener("open", () => {
        ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
      });
      ws.addEventListener("message", (event) => {
        received.push(JSON.parse(event.data));
        if (received.some((m) => m.type === "pong") && received.some((m) => m.type === "notify")) {
          clearTimeout(timer);
          resolve();
        }
      });
      ws.addEventListener("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });

    const postRes = await fetch(`http://localhost:${port}/notify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        level: "error",
        source: "nginx-gateway",
        title: "Unit Test Alert",
        message: "Connection refused",
        path: "/var/log/nginx/error.log:42"
      })
    });
    const postJson = await postRes.json();
    assert.equal(postJson.ok, true);
    assert.equal(postJson.delivered, 1);

    ws.close();
  } finally {
    await instance.close();
  }
});

test("LogDB fallback supports upsert, query filtering, stats, and pruning", async () => {
  const mem = {};
  const sandbox = {
    console,
    Date,
    Math,
    chrome: {
      storage: {
        local: {
          async get(key) {
            return { [key]: mem[key] };
          },
          async set(obj) {
            Object.assign(mem, obj);
          }
        }
      }
    }
  };
  sandbox.globalThis = sandbox;
  const code = fs.readFileSync(path.join(appDir, "src/common/log-db.js"), "utf8");
  vm.runInNewContext(code, sandbox);

  const now = Date.now();
  await sandbox.LogDB.upsertLog({
    historyId: "h1",
    level: "error",
    source: "nginx-gateway",
    title: "502 Bad Gateway",
    message: "upstream refused",
    path: "/var/log/nginx/error.log:10",
    timestamp: now - 1000
  });
  await sandbox.LogDB.upsertLog({
    historyId: "h2",
    level: "warning",
    source: "php-fpm",
    title: "Slow Query",
    message: "took 3.2s",
    path: "/var/log/php/slow.log:22",
    timestamp: now - 10 * 24 * 60 * 60 * 1000
  });

  const statsBefore = await sandbox.LogDB.getStats();
  assert.equal(statsBefore.counts.total, 2);
  assert.equal(statsBefore.counts.error, 1);
  assert.deepEqual(Array.from(statsBefore.sources), ["nginx-gateway", "php-fpm"]);

  const filtered = await sandbox.LogDB.queryLogs({ level: "error_group", keyword: "502" });
  assert.equal(filtered.totalMatched, 1);
  assert.equal(filtered.items[0].historyId, "h1");

  const pruned = await sandbox.LogDB.pruneLogs({ retentionDays: 7 });
  assert.equal(pruned.deleted, 1);

  const afterPrune = await sandbox.LogDB.queryLogs({});
  assert.equal(afterPrune.totalMatched, 1);
  assert.equal(afterPrune.items[0].historyId, "h1");
});
