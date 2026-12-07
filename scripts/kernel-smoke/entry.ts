// 插件宿主生命周期冒烟测试。运行：npm run check:kernel（scripts/check-kernel.mjs）
// 覆盖：激活 / 崩溃隔离 / 启停 / 逆序释放 / 激活途中被停用 / 非法插件 / 自有事件 / 设置保留键 /
//       注册表语义 / 插件配置校验 / Home 全局唯一。
import { createDomain } from "../../src/kernel/composition";
import { appContext } from "../../src/kernel/app-context";
import { HOST_API, type Plugin, type PluginContext } from "../../src/kernel/api";
import { openInWorkspace } from "../../src/kernel/workspace-open";
import { Registry } from "../../src/kernel/registry";
import { normalize } from "../../src/domain/preferences";

const tick = () => new Promise<void>((r) => setTimeout(r, 0));
let passed = 0;
function ok(cond: unknown, msg: string) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  passed++;
}
function eq(a: unknown, b: unknown, msg: string) {
  if (a !== b) throw new Error(`FAIL: ${msg}（得到 ${JSON.stringify(a)}，期望 ${JSON.stringify(b)}）`);
  passed++;
}

// 宿主对"预期内的失败"会 console.error / console.warn，测试里静音以免刷屏
const noisy = { error: console.error, warn: console.warn };
console.error = () => {};
console.warn = () => {};

const calls: string[] = [];
const manifest = (id: string) => ({ id, name: id.toUpperCase(), version: "1.0.0", hostApi: HOST_API });
let ctxA: PluginContext | null = null;

const a: Plugin = {
  manifest: manifest("a"),
  async activate(ctx) {
    calls.push("a:activate:start");
    await tick();
    calls.push("a:activate:end");
    ctxA = ctx;
    ctx.ui.registerSettingsSection({ id: "s", title: () => "S", component: () => null });
    ctx.events.on("noteCreated", () => calls.push("a:noteCreated"));
    ctx.settings.set("k", 1);
  },
  deactivate() {
    calls.push("a:deactivate");
  },
};
const b: Plugin = {
  manifest: manifest("b"),
  activate(ctx) {
    calls.push("b:activate");
    ctx.ui.registerButton({ id: "x", zone: "sidebar-bottom", title: () => "x", component: () => null });
    ctx.events.onOwn(["plugin:c:boom"], (e) => calls.push(`b:got-own:${JSON.stringify(e.payload)}`));
  },
  deactivate() {
    calls.push("b:deactivate");
  },
};
const c: Plugin = {
  manifest: manifest("c"),
  activate(ctx) {
    ctx.events.emitOwn("boom", { n: 1 });
    throw new Error("c exploded");
  },
  deactivate() {
    calls.push("c:deactivate");
  },
};
const dup: Plugin = { manifest: manifest("a"), activate() {} };
const badApi: Plugin = { manifest: { ...manifest("z"), hostApi: 99 as typeof HOST_API }, activate() {} };
const badId: Plugin = { manifest: { ...manifest("Bad Id"), hostApi: HOST_API }, activate() {} };

// ---------- 1. 激活 + 崩溃隔离 ----------
const domain = createDomain({ plugins: [a, b, c, dup, badApi, badId] });
await tick();
await tick();
const host = domain.plugins;
const state = (id: string) => host.states().find((s) => s.id === id)!;

ok(!!ctxA, "a 拿到了 ctx");
eq(state("a").status, "active", "a 激活成功");
eq(state("b").status, "active", "b 激活成功");
eq(state("c").status, "error", "c 激活失败 → error");
eq(state("c").error, "c exploded", "c 的错误原因被记下");
ok(calls.includes("c:deactivate"), "c 激活失败后仍走了 deactivate 收尾");
eq(host.states().length, 3, "重复 id 与非法 manifest 的插件都被忽略，只剩 a / b / c");
eq(host.ui.settings.all().length, 1, "a 登记的设置分区在注册表里");
eq(host.ui.buttonsIn("sidebar-bottom").length, 1, "b 登记的底栏按钮在注册表里");
eq(host.ui.settings.get("a:s")?.pluginId, "a", "注册表键带插件前缀");
ok(calls.includes("b:got-own:{\"n\":1}"), "c 发的自有事件被 b 收到（即使 c 随后激活失败）");

// ---------- 2. ctx 的各个命名空间 ----------
ok(!!ctxA, "ctx");
const got: unknown[] = [];
got.push(await ctxA!.vault.tree());
domain.bus.emit({ type: "noteCreated", name: "n", path: "n.md" });
eq((got[0] as unknown[]).length, 1, "ctx.vault.tree() 读到假后端的树");
ok(calls.includes("a:noteCreated"), "ctx.events.on 收到内核领域事件");
eq(appContext.prefs.get().plugins.a?.k, 1, "ctx.settings.set 写进了偏好 plugins.<id>");
eq(ctxA!.settings.get("k", 0), 1, "ctx.settings.get 读回");
eq(ctxA!.settings.get("missing", "fb"), "fb", "没有的键返回 fallback");
let reserved = false;
try {
  ctxA!.settings.set("enabled", false);
} catch {
  reserved = true;
}
ok(reserved, "settings.set(\"enabled\") 是保留键，会抛错");
let badZone = false;
try {
  ctxA!.ui.registerButton({ id: "y", zone: "nowhere" as never, title: () => "y", component: () => null });
} catch {
  badZone = true;
}
ok(badZone, "常驻按钮落点不合法会抛错");
let badId2 = false;
try {
  ctxA!.ui.registerSidebarTab({ id: "bad id", title: () => "t", icon: null, component: () => null });
} catch {
  badId2 = true;
}
ok(badId2, "入口 id 不合法会抛错");

// ---------- 3. Home 全局唯一 + 打开规则 ----------
openInWorkspace(domain.workspace, "Home.md");
openInWorkspace(domain.workspace, "Home.md");
eq(domain.workspace.active.tabs.length, 1, "Home 开两次只有一个标签");
openInWorkspace(domain.workspace, "a.md", { newTab: true });
eq(domain.workspace.active.tabs.length, 2, "newTab 追加标签");
eq(domain.workspace.activePath, "a.md", "新标签成为活动标签");
eq(ctxA!.workspace.activePath(), "a.md", "ctx.workspace.activePath 同步");
openInWorkspace(domain.workspace, "Home.md");
eq(domain.workspace.activePath, "Home.md", "再开 Home → 激活已有的那个");
eq(domain.workspace.active.tabs.length, 2, "仍然只有两个标签");

// ---------- 4. 停用：入口消失、设置持久化、再启用 ----------
await host.setEnabled("b", false);
eq(host.ui.buttonsIn("sidebar-bottom").length, 0, "b 停用后底栏按钮消失");
eq(state("b").status, "disabled", "b 状态 = disabled");
eq(appContext.prefs.get().plugins.b?.enabled, false, "开关写进了偏好");
ok(calls.includes("b:deactivate"), "b 停用前调用了 deactivate");
await host.setEnabled("b", true);
eq(host.ui.buttonsIn("sidebar-bottom").length, 1, "b 重新启用后按钮回来");
eq(state("b").status, "active", "b 状态 = active");
eq(appContext.prefs.get().plugins.b?.enabled, true, "开关写回 true");

// ---------- 5. 激活途中被停用 ----------
let release!: () => void;
const gate = new Promise<void>((r) => (release = r));
const calls2: string[] = [];
const slow: Plugin = {
  manifest: manifest("slow"),
  async activate(ctx) {
    calls2.push("slow:start");
    await gate;
    calls2.push("slow:end");
    ctx.ui.registerSidebarTab({ id: "t", title: () => "t", icon: null, component: () => null });
  },
  deactivate() {
    calls2.push("slow:deactivate");
  },
};
const d2 = createDomain({ plugins: [slow] });
const disabling = d2.plugins.setEnabled("slow", false);
eq(d2.plugins.states()[0].status, "disabled", "停用立即生效");
release();
await disabling;
await tick();
eq(calls2.filter((x) => x === "slow:deactivate").length, 1, "途中被停用：deactivate 只调一次");
eq(d2.plugins.ui.sidebarTabs.all().length, 0, "途中被停用：它后来登记的入口没有留下");
eq(d2.plugins.states()[0].status, "disabled", "最终状态是 disabled，不是 active");

// ---------- 6. 关仓库：逆序停用 ----------
calls.length = 0;
domain.dispose();
// c 的收尾在它激活失败时已经做过一次（不重复 deactivate），所以这里只剩 b、a，且后登记的先停
eq(calls.join(","), "b:deactivate,a:deactivate", "逆序停用：后登记的先停；失败过的插件不重复收尾");
eq(host.ui.settings.all().length, 0, "关仓库后注册表清空");
eq(host.states().map((s) => s.status).join(","), "inactive,inactive,inactive", "关仓库后全部 inactive");
eq(appContext.prefs.get().plugins.a?.k, 1, "插件配置不随仓库关闭丢失");

// ---------- 7. 注册表语义 ----------
const reg = new Registry<{ id: string; v: number }>();
let version = 0;
reg.subscribe(() => version++);
const dispose1 = reg.add({ id: "x", v: 1 });
eq(version, 1, "登记 bump 一次");
const dispose2 = reg.add({ id: "x", v: 2 }); // 同 id 顶替
eq(reg.all().length, 1, "同 id 再登记：顶替");
eq(reg.get("x")?.v, 2, "后登记的生效");
eq(version, 2, "顶替只 bump 一次（不抖两次渲染）");
dispose1();
eq(reg.all().length, 1, "被顶替者的释放函数是空操作：不会把顶替者摘掉");
eq(reg.get("x")?.v, 2, "顶替者还在");
dispose2();
eq(reg.all().length, 0, "顶替者的释放函数移除它自己");
dispose2();
eq(reg.all().length, 0, "释放函数幂等");
eq(version, 3, "增 / 替 / 删各 bump 一次");

// ---------- 8. 插件配置校验（进领域的唯一入口） ----------
const norm = normalize({
  plugins: {
    ok: { a: 1, s: "x", l: [1, { q: true }], nil: null, u: undefined, f: () => 1, inf: Infinity },
    "bad id!": { a: 1 },
    arr: [1],
    "../x": {},
    "": {},
  },
});
eq(Object.keys(norm.plugins).join(","), "ok", "非法插件 id 被丢弃");
eq(JSON.stringify(norm.plugins.ok), '{"a":1,"s":"x","l":[1,{"q":true}],"nil":null}', "只留能往返 JSON 的值");
eq(Object.keys(normalize({}).plugins).length, 0, "没有插件配置时是空表");

console.error = noisy.error;
console.warn = noisy.warn;
console.log(`✓ 内核冒烟测试通过：${passed} 条断言（宿主生命周期 / 桥接层 / 注册表 / 插件配置校验）`);
