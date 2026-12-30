#!/usr/bin/env node
/*
 * 生成 Tauri v2 自动更新所需的 latest.json。
 * 用法: node scripts/make-latest.js --tag v1.0.1 [--dist src-tauri/target/release/bundle/nsis] [--repo Steve-pixel-cpu/lyra]
 */
const fs = require("fs");
const path = require("path");

const args = process.argv.slice(2);
function argOf(name, fallback) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

const root = path.resolve(__dirname, "..");
const dist = path.resolve(argOf("--dist", path.join(root, "src-tauri", "target", "release", "bundle", "nsis")));
const tag = argOf("--tag");
const repo = argOf("--repo", "Steve-pixel-cpu/lyra");

if (!tag) {
  console.error("[make-latest] 缺少 --tag 参数 (例如 --tag v1.0.1)");
  process.exit(1);
}

const version = tag.replace(/^v/, "");
const conf = JSON.parse(fs.readFileSync(path.join(root, "src-tauri", "tauri.conf.json"), "utf8"));
const productName = conf.productName || "Lyra";

const exeName = `${productName}_${version}_x64-setup.exe`;
const exePath = path.join(dist, exeName);
const sigPath = `${exePath}.sig`;

if (!fs.existsSync(exePath) || !fs.existsSync(sigPath)) {
  console.error(`[make-latest] 找不到带签名的安装包: ${exePath} / ${sigPath}`);
  process.exit(1);
}

const manifest = {
  version,
  notes: `${productName} v${version}`,
  pub_date: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
  platforms: {
    "windows-x86_64": {
      signature: fs.readFileSync(sigPath, "utf8").trim(),
      url: `https://github.com/${repo}/releases/download/${tag}/${exeName}`,
    },
  },
};

const outPath = path.join(dist, "latest.json");
fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
console.log(`[make-latest] wrote ${outPath} (${exeName})`);
