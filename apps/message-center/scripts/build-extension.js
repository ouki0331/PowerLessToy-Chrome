/**
 * Browser-Specific Extension Build Script for Message Center
 *
 * Builds clean, lint-compliant extensions for Chrome and Firefox from a single codebase:
 * - Chrome: MV3 Service Worker (no background.scripts, no gecko settings)
 * - Firefox: MV3 Background Scripts (no service_worker, retains gecko id and min_version)
 * - Output: dist/chrome and dist/firefox
 */

import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const appDir = path.resolve(__dirname, "..");
const distDir = path.resolve(appDir, "dist");

function getGitCommitHash() {
  try {
    return execSync("git rev-parse --short HEAD", {
      cwd: appDir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"]
    }).trim();
  } catch {
    return "dev";
  }
}

export function buildTarget(target) {
  const baseManifestPath = path.join(appDir, "manifest.base.json");
  const targetManifestPath = path.join(appDir, `manifest.${target}.json`);

  const baseManifest = JSON.parse(fs.readFileSync(baseManifestPath, "utf8"));
  const targetManifest = JSON.parse(fs.readFileSync(targetManifestPath, "utf8"));

  const manifest = {
    ...baseManifest,
    ...targetManifest,
    background: {
      ...baseManifest.background,
      ...targetManifest.background
    }
  };

  if (target === "chrome") {
    delete manifest.background.scripts;
    delete manifest.browser_specific_settings;
  } else if (target === "firefox") {
    delete manifest.background.service_worker;
  }

  const outDir = path.join(distDir, target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });

  fs.writeFileSync(
    path.join(outDir, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );

  fs.cpSync(path.join(appDir, "src"), path.join(outDir, "src"), { recursive: true });
  fs.cpSync(path.join(appDir, "assets"), path.join(outDir, "assets"), { recursive: true });

  const commitHash = getGitCommitHash();
  const buildInfo = {
    target,
    version: manifest.version,
    commit: commitHash,
    builtAt: new Date().toISOString()
  };
  fs.writeFileSync(
    path.join(outDir, "src", "build-info.json"),
    JSON.stringify(buildInfo, null, 2) + "\n",
    "utf8"
  );

  if (target === "chrome") {
    fs.writeFileSync(
      path.join(appDir, "manifest.json"),
      JSON.stringify(manifest, null, 2) + "\n",
      "utf8"
    );
  }

  console.log(`[build] Built ${target.toUpperCase()} extension -> ${outDir} (${commitHash})`);
  return { outDir, manifest, buildInfo };
}

export function buildAll() {
  buildTarget("chrome");
  buildTarget("firefox");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const targetArg = process.argv.slice(2).find((a) => a.startsWith("--target="));
  const target = targetArg ? targetArg.split("=")[1].toLowerCase() : null;

  try {
    if (target) {
      if (!["chrome", "firefox"].includes(target)) {
        throw new Error(`Unknown build target: "${target}". Expected "chrome" or "firefox".`);
      }
      buildTarget(target);
    } else {
      buildAll();
    }
  } catch (err) {
    console.error("[build] Failed:", err.message);
    process.exit(1);
  }
}
