// 内核冒烟测试（质量门禁之一）：插件宿主生命周期 + 桥接层 + 注册表 + 插件配置校验。
// 做法：esbuild 把 scripts/kernel-smoke/entry.ts 连同 src/kernel 打成一个包（后端换成假实现），
// 在 Node 里跑断言。不依赖浏览器，也不碰任何真实仓库。
// 它抓到过两个真 bug：激活途中被停用后"迟到"的入口没人回收；同 id 顶替后被顶替者的释放函数误删顶替者。
import * as esbuild from "esbuild";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FAKE_BACKEND = path.join(ROOT, "scripts", "kernel-smoke", "fake-backend.mjs");
const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "drydock-kernel-smoke-"));
const outfile = path.join(outDir, "bundle.mjs");

try {
  await esbuild.build({
    entryPoints: [path.join(ROOT, "scripts", "kernel-smoke", "entry.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    absWorkingDir: ROOT,
    jsx: "automatic",
    logLevel: "error",
    plugins: [
      {
        name: "fake-backend",
        setup(build) {
          // 只有 src/ 里的 "../backend" 换成假后端；脚本自己的相对导入不受影响
          build.onResolve({ filter: /(^|\/)backend$/ }, (args) =>
            args.importer.replaceAll("\\", "/").includes("/src/") ? { path: FAKE_BACKEND } : undefined
          );
        },
      },
    ],
  });
  await import(pathToFileURL(outfile).href);
} catch (e) {
  // 直接写 stderr：entry.ts 为了静音宿主的预期报错把 console.error 换成了空函数，
  // 用 console.error 报失败会一个字都看不到，只剩一个退出码
  process.stderr.write(`✗ 内核冒烟测试未通过：${e?.stack ?? e?.message ?? e}\n`);
  process.exitCode = 1;
} finally {
  fs.rmSync(outDir, { recursive: true, force: true });
}
