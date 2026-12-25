import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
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
