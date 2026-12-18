// 用 Node 下载指定 SDK 组件 zip（Windows 版），再用 tar 解压到本地 SDK 目录
// 用法: node fetch-sdk.mjs <sdkRoot> <packagePath=zipName> ...
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const TAR = "C:\\Windows\\System32\\tar.exe";
const sdkRoot = path.resolve(process.argv[2]);
const specs = process.argv.slice(3).map((s) => {
  const i = s.indexOf("=");
  return i < 0 ? { pkg: s, zip: null } : { pkg: s.slice(0, i), zip: s.slice(i + 1) };
});
const CACHE = path.join(sdkRoot, ".cache");
fs.mkdirSync(CACHE, { recursive: true });

async function get(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { redirect: "follow" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return Buffer.from(await r.arrayBuffer());
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
    }
  }
}

for (const { pkg, zip } of specs) {
  if (!zip) { console.error("NOZIP " + pkg); process.exitCode = 1; continue; }
  const out = path.join(CACHE, zip);
  if (fs.existsSync(out) && fs.statSync(out).size > 0) {
    console.log("[cache] " + zip + " " + (fs.statSync(out).size / 1048576).toFixed(1) + " MB");
  } else {
    const buf = await get("https://dl.google.com/android/repository/" + zip);
    fs.writeFileSync(out, buf);
    console.log("[dl] " + zip + " " + (buf.length / 1048576).toFixed(1) + " MB");
  }
  const dest = path.join(sdkRoot, pkg.replace(/;.*$/, ""));
  fs.mkdirSync(dest, { recursive: true });
  execFileSync(TAR, ["-xf", out, "-C", dest, "--strip-components=1"], { stdio: "inherit" });
  const sp = path.join(dest, "source.properties");
  const info = fs.existsSync(sp) ? fs.readFileSync(sp, "utf8").trim().replace(/\r?\n/g, " | ") : "(no source.properties)";
  console.log("[ok] " + pkg + " -> " + info);
}
console.log("DONE");
