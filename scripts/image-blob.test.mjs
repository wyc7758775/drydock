// 图片字节的识别与整理（src/lib/imageBlob.ts）：原样保留只看文件头，声明的 MIME 类型不能让不是图片的内容蒙混过关。
// 做法：esbuild 把这个纯模块打成一个包再导入（与 check-kernel 同一套做法），在 Node 里跑断言。
// Node 里没有 createImageBitmap，解码一栏用桩代替——这里只验证「走哪条路」，真正的解码在浏览器里验。
// 它抓到过一个真 bug：按扩展名选进来的文件都自称 image/png，一个改名成 .png 的文本文件被原样存进了附件。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "drydock-image-blob-"));
const outfile = path.join(outDir, "imageBlob.mjs");
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "lib", "imageBlob.ts")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile,
  absWorkingDir: ROOT,
  logLevel: "error",
});
const { sniffImageMime, normalizeImage, base64ToBytes, dataUrlToBlob } = await import(pathToFileURL(outfile).href);
fs.rmSync(outDir, { recursive: true, force: true });

const bytes = (...n) => new Uint8Array(n);
const PNG = bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52);
const JPG = bytes(0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46);
const BMP = bytes(0x42, 0x4d, 0, 0, 0, 0, 0, 0, 0, 0, 0x36);
const TEXT = new TextEncoder().encode("this is not an image at all");

test("sniffImageMime：按文件头认格式，认不出返回 null", () => {
  assert.equal(sniffImageMime(PNG), "image/png");
  assert.equal(sniffImageMime(JPG), "image/jpeg");
  assert.equal(sniffImageMime(BMP), "image/bmp");
  assert.equal(sniffImageMime(new TextEncoder().encode('  <svg xmlns="http://www.w3.org/2000/svg">')), "image/svg+xml");
  assert.equal(sniffImageMime(TEXT), null);
});

test("normalizeImage：认得出文件头的原样保留，声明类型不参与", async () => {
  const png = new Blob([PNG], { type: "application/octet-stream" });
  const kept = await normalizeImage(png);
  assert.equal(kept.ext, "png");
  assert.equal(kept.blob, png);
  assert.equal((await normalizeImage(new Blob([JPG], { type: "image/png" }))).ext, "jpg");
});

test("normalizeImage：自称图片但文件头认不出的，只能交给解码验证，不许原样放行", async () => {
  const tried = [];
  globalThis.createImageBitmap = async (blob) => {
    tried.push(blob);
    throw new Error("decode-stopped");
  };
  try {
    // 回归点：改之前这一条按声明的 image/png 原样保留，文本文件就这样进了附件目录
    await assert.rejects(normalizeImage(new Blob([TEXT], { type: "image/png" })), /decode-stopped/);
    assert.equal(tried.length, 1);
    // 后端存不下的 bmp 同样交给解码
    await assert.rejects(normalizeImage(new Blob([BMP], { type: "image/bmp" })), /decode-stopped/);
    assert.equal(tried.length, 2);
    // 既认不出文件头、也没自称图片：直接判不是图片，不去解码
    await assert.rejects(normalizeImage(new Blob([TEXT])), /不是图片/);
    await assert.rejects(normalizeImage(new Blob([TEXT], { type: "text/plain" })), /不是图片/);
    assert.equal(tried.length, 2);
  } finally {
    delete globalThis.createImageBitmap;
  }
});

test("base64 与 data: 地址转字节", () => {
  assert.deepEqual([...base64ToBytes("AQID")], [1, 2, 3]);
  const blob = dataUrlToBlob("data:image/png;base64,AQID");
  assert.equal(blob.type, "image/png");
  assert.equal(blob.size, 3);
  assert.throws(() => dataUrlToBlob("https://example.com/a.png"), /不是内联图片/);
});
