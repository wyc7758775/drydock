// 插件宿主生命周期冒烟测试。运行：npm run check:kernel（scripts/check-kernel.mjs）
// 覆盖：激活 / 崩溃隔离 / 启停 / 逆序释放 / 激活途中被停用 / 非法插件 / 自有事件 / 设置保留键 /
//       注册表语义 / 插件配置校验 / Home 全局唯一。
import { createDomain } from "../../src/kernel/composition";
import { appContext } from "../../src/kernel/app-context";
import { HOST_API, isoDate, localDateOf as hostLocalDateOf, type Plugin, type PluginContext } from "../../src/kernel/api";
import { openInWorkspace, openViewInWorkspace } from "../../src/kernel/workspace-open";
import { Registry } from "../../src/kernel/registry";
import { DEFAULT_HOME_VIEW, normalize } from "../../src/domain/preferences";
import { NoteDirectory } from "../../src/domain/directory";
import { visibleTree } from "../../src/domain/visibility";
import { patchFrontmatter } from "../../src/lib/frontmatter";
import { parseEntityMarkdown } from "../../src/plugins/task-board/frontmatter";
import { localDateOf, taskProgress } from "../../src/plugins/task-board/model";
import { notes as fakeNotes } from "./fake-backend.mjs";
import yaml from "js-yaml";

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
    ctx.ui.registerView({
      id: "board",
      title: () => "Board",
      icon: null,
      singleton: true,
      navEntry: true,
      canBeHome: true,
      order: 10,
      onReopen: () => calls.push("b:reopen"),
      component: () => null,
    });
    ctx.events.on("noteContentSaved", (e) => {
      if (e.type === "noteContentSaved") calls.push(`b:saved:${e.path}`);
    });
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

// ---------- 3. M2 主区视图插槽 / 单例规则 / noteContentSaved ----------
host.ui.views.add({
  id: "builtin:home",
  pluginId: "builtin",
  title: () => "Workflowy",
  icon: null,
  singleton: true,
  navEntry: true,
  canBeHome: true,
  order: 0,
  onReopen: () => calls.push("home:reopen"),
  component: () => null,
});
eq(host.ui.navViews().map((v) => v.id).join(","), "builtin:home,b:board", "navViews 按 order 稳定排序");
eq(host.ui.homeCandidates().map((v) => v.id).join(","), "builtin:home,b:board", "homeCandidates 列出全部候选主页");

openViewInWorkspace(domain.workspace, host.ui.views, "builtin:home");
openViewInWorkspace(domain.workspace, host.ui.views, "builtin:home");
eq(domain.workspace.active.tabs.length, 1, "singleton 视图开两次只有一个标签");
ok(calls.includes("home:reopen"), "再次打开已开 singleton 视图触发 onReopen");
eq(domain.workspace.activeViewId, "builtin:home", "activeViewId 指向当前视图");
eq(domain.workspace.activePath, null, "活动标签是视图时 activePath 为 null");

openInWorkspace(domain.workspace, "a.md", { newTab: true });
eq(domain.workspace.active.tabs.length, 2, "newTab 追加文件标签");
eq(domain.workspace.activePath, "a.md", "新文件标签成为活动标签");
eq(ctxA!.workspace.activePath(), "a.md", "ctx.workspace.activePath 同步");
ctxA!.workspace.openView("b:board", { newTab: true });
eq(domain.workspace.activeViewId, "b:board", "ctx.workspace.openView 打开插件主区视图");
eq(ctxA!.workspace.activeViewId(), "b:board", "ctx.workspace.activeViewId 同步");
eq(domain.workspace.active.tabs.length, 3, "此时共有 3 个标签");
ctxA!.workspace.openView("b:board", { newTab: true });
eq(domain.workspace.active.tabs.length, 3, "插件 singleton 视图再次打开不重复建标签");
ok(calls.includes("b:reopen"), "插件 singleton 视图再次打开触发 onReopen");

await ctxA!.notes.saveContent("tasks/T-1.md", "---\ntype: task\n---\nbody");
ok(calls.includes("b:saved:tasks/T-1.md"), "notes.saveContent 广播 noteContentSaved");

// ---------- 4. 停用：入口与打开的主区视图标签消失、设置持久化、再启用 ----------
await host.setEnabled("b", false);
eq(host.ui.buttonsIn("sidebar-bottom").length, 0, "b 停用后底栏按钮消失");
eq(host.ui.views.get("b:board"), undefined, "b 停用后主区视图从注册表移除");
eq(domain.workspace.findView("b:board"), null, "b 停用后工作台里打开的该视图标签自动关闭");
eq(state("b").status, "disabled", "b 状态 = disabled");
eq(appContext.prefs.get().plugins.b?.enabled, false, "开关写进了偏好");
ok(calls.includes("b:deactivate"), "b 停用前调用了 deactivate");
await host.setEnabled("b", true);
eq(host.ui.buttonsIn("sidebar-bottom").length, 1, "b 重新启用后按钮回来");
ok(!!host.ui.views.get("b:board"), "b 重新启用后主区视图回来");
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
eq(normalize({}).homeView, DEFAULT_HOME_VIEW, "默认主页缺省为 builtin:home");
eq(normalize({ homeView: "" }).homeView, "", "空白欢迎页允许为空串");
eq(normalize({ homeView: "task-board:main" }).homeView, "task-board:main", "合法插件视图 id 可存为默认主页");
eq(normalize({ homeView: "../bad" }).homeView, DEFAULT_HOME_VIEW, "非法 homeView 回退默认");

// ---------- 9. 无损 frontmatter 写回（lib/frontmatter）与看板实体投影 ----------
const bodyKeep = "\r\n# 蓝牙配网重试\r\n\r\n- 手写记录：不要动这里的 [[双链]] 与 `代码`！\r\n";
const sampleMd = `---\r\ntype: linear\r\nkind: task\r\nid: BLE-001\r\ntitle: 重试文案\r\nproject: BLE\r\nrequirement: REQ-001\r\nphase: in_progress\r\npriority: high\r\nmirror:\r\n  status: Jira In Progress\r\n---\r\n${bodyKeep}`;
const patched = patchFrontmatter(sampleMd, { phase: "to_test", updated: "2026-12-08" });
ok(patched.endsWith(bodyKeep), "patchFrontmatter 逐字节保留原始正文与 CRLF");
const parsed = parseEntityMarkdown("tasks/BLE-001.md", patched);
ok(parsed?.kind === "task", "解析出 task 实体");
if (parsed?.kind === "task") {
  eq(parsed.phase, "to_test", "phase 已更新");
  eq(parsed.mirrorStatus, "Jira In Progress", "保留原有未知/mirror 字段");
  eq(parsed.project, "BLE", "保留 project 指针");
  eq(parsed.requirement, "REQ-001", "保留 requirement 指针");
  const prog = taskProgress([
    parsed,
    { ...parsed, path: "tasks/2.md", id: "BLE-002", phase: "done" },
    { ...parsed, path: "tasks/3.md", id: "BLE-003", phase: "canceled" },
  ]);
  eq(prog.total, 2, "进度分母剔除 canceled");
  eq(prog.done, 1, "进度分子统计 completed 大类");
  eq(prog.active, 1, "started 大类计入活跃数");
}

// 逐行外科手术：除被点名的键以外，frontmatter 与正文逐字节不变
const fm = [
  "---",
  "# 顶部注释：必须保留",
  "type: task",
  "created: 2026-12-07",
  "title: '单引号标题'",
  "phase: in_progress",
  "owner:",
  "  name: 张三",
  "  roles:",
  "    - dev",
  "",
  "  note: 块里的空行后续行",
  "tags: [a, b]",
  "updated: 2026-12-07",
  "---",
  "",
  "正文 # 不是注释",
  "---",
  "分割线后的正文",
];
const hand = fm.join("\r\n") + "\r\n";
const expected = fm.map((l) =>
  l === "phase: in_progress"
    ? "phase: to_test"
    : l === "updated: 2026-12-07"
      ? 'updated: "2026-12-08"\r\nblocked: "等测试板: 到位"'
      : l
).join("\r\n") + "\r\n";
eq(
  patchFrontmatter(hand, { phase: "to_test", updated: "2026-12-08", blocked: "等测试板: 到位" }),
  expected,
  "写回只改被点名的键：注释、不带引号的日期、引号风格、嵌套键、列表、空行、CRLF 全部逐字节保留"
);
const deleted = patchFrontmatter(hand, { owner: "李四", updated: undefined });
ok(!deleted.includes("张三") && !deleted.includes("roles:") && deleted.includes("owner: 李四"), "嵌套键被改写成标量时整段替换");
ok(!deleted.includes("updated:") && deleted.includes("tags: [a, b]"), "undefined 值删除该键，邻近键不受影响");
const nested = patchFrontmatter(hand, {
  contexts: [
    { kind: "note", target: "[[蓝牙配网架构]]", purpose: "改前必读" },
    { kind: "link", title: "飞书文档", url: "https://x.example.com/doc" },
  ],
});
const nestedData = (() => {
  const r = nested.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return r ? (yaml.load(r[1]) as Record<string, unknown>) : null;
})();
ok(
  JSON.stringify(nestedData?.contexts) ===
    JSON.stringify([
      { kind: "note", target: "[[蓝牙配网架构]]", purpose: "改前必读" },
      { kind: "link", title: "飞书文档", url: "https://x.example.com/doc" },
    ]),
  "数组字段以块风格写回且可被 YAML 重新解析"
);
ok(nested.endsWith("正文 # 不是注释\r\n---\r\n分割线后的正文\r\n"), "数组写回后正文逐字节不变");
const noFm = patchFrontmatter("# 没有头部的笔记\r\n\r\n正文\r\n", { type: "linear", phase: "todo" });
ok(
  noFm === '---\r\ntype: linear\r\nphase: todo\r\n---\r\n\r\n# 没有头部的笔记\r\n\r\n正文\r\n',
  "没有 frontmatter 的文件在顶部补一块"
);
const bom = patchFrontmatter("\uFEFF---\nid: x\n---\n\n正文\n", { phase: "done" });
ok(bom.startsWith("\uFEFF---\nid: x\nphase: done\n---\n\n正文\n"), "BOM 与 LF 文件原样保留");
eq(parseEntityMarkdown("tasks/X.md", "---\ntype: task\n---\n"), null, "旧写法 type: task 已废止：不再被看板索引");

// ---------- 10. 笔记属性原子化：经 ctx 读写 / 只换正文 / 显隐事件 / 属性面板入口 / 渲染 / 隐藏推导 ----------
const head = ["---", "# 保留我", 'title: "原标题"', "type: linear", "kind: task", "created: 2026-12-05"];
fakeNotes.set("tasks/T-1.md", [...head, "---", "", "正文 **不改**"].join("\r\n") + "\r\n");
await ctxA!.notes.patchProperties("tasks/T-1.md", { phase: "to_test", updated: "2026-12-11" });
eq(
  fakeNotes.get("tasks/T-1.md"),
  [...head, "phase: to_test", 'updated: "2026-12-11"', "---", "", "正文 **不改**"].join("\r\n") + "\r\n",
  "ctx.notes.patchProperties 无损：注释、引号、裸日期、正文逐字节不变，只追加被点名的键"
);
const props = await ctxA!.notes.getProperties("tasks/T-1.md");
eq(props.phase, "to_test", "ctx.notes.getProperties 读回字符串");
eq(props.kind, "task", "读回 kind");
ok(props.created instanceof Date, "裸日期读回是 Date（宿主不替插件改写取值）");

await ctxA!.notes.saveBody("tasks/T-1.md", "新正文\n第二行\n");
const savedBody = fakeNotes.get("tasks/T-1.md")!;
const headToUpdated = [...head, "phase: to_test", 'updated: "'].join("\r\n");
ok(savedBody.startsWith(headToUpdated), "ctx.notes.saveBody 只换正文：属性区除了 updated 全部逐字节保留");
const stampedTail = savedBody.slice(headToUpdated.length);
ok(
  /^\d{4}-\d{2}-\d{2}"\r\n---\r\n\r\n新正文\r\n第二行\r\n$/.test(stampedTail) && stampedTail.startsWith(isoDate()),
  "正文换成新内容并沿用 CRLF，updated 刷新成当天的 ISO 日期 YYYY-MM-DD（本地时区）"
);

await ctxA!.notes.saveBody("tasks/T-1.md", "第三版正文\n", "2026-12-11");
const dayStamped = fakeNotes.get("tasks/T-1.md")!;
ok(
  dayStamped === headToUpdated + '2026-12-11"\r\n---\r\n\r\n第三版正文\r\n',
  "saveBody 的 updated 写法由调用方指定：插件只写到日时照写（日期串带引号，读回仍是字符串）"
);
const stamped = await ctxA!.notes.getProperties("tasks/T-1.md");
eq(stamped.updated, "2026-12-11", "写到日的 updated 读回是字符串，不是 Date");

let vis: unknown = null;
const offVis = domain.bus.on("noteVisibilityChanged", (e) => {
  vis = e;
});
await ctxA!.notes.patchProperties("tasks/T-1.md", { hidden: true });
eq(JSON.stringify(vis), JSON.stringify({ type: "noteVisibilityChanged", path: "tasks/T-1.md", hidden: true }), "hidden 由无到有 → 发 noteVisibilityChanged");
vis = null;
await ctxA!.notes.patchProperties("tasks/T-1.md", { hidden: false });
eq(JSON.stringify(vis), JSON.stringify({ type: "noteVisibilityChanged", path: "tasks/T-1.md", hidden: false }), "hidden 由有到无 → 也发");
vis = null;
await ctxA!.notes.patchProperties("tasks/T-1.md", { phase: "done" });
eq(vis, null, "没动 hidden 不发显隐事件");
offVis();

const evts: string[] = [];
const offCreate = domain.bus.on(["noteCreated", "noteVisibilityChanged"], (e) => evts.push(e.type));
const createdPath = await ctxA!.notes.create("LIN-001", "tasks", {
  properties: { type: "linear", kind: "task", hidden: true },
  body: "## 执行记录\n",
});
eq(createdPath, "tasks/LIN-001.md", "带属性新建返回路径");
eq(fakeNotes.get(createdPath), "---\ntype: linear\nkind: task\nhidden: true\n---\n\n## 执行记录\n", "首版内容由宿主按「属性 + 正文」写好");
eq(evts.join(","), "noteCreated,noteVisibilityChanged", "带 hidden 的新笔记：先发 noteCreated 再发 noteVisibilityChanged，文件树据此不列出它");
offCreate();
eq(parseEntityMarkdown(createdPath, fakeNotes.get(createdPath)!)?.kind, "task", "新写法 type: linear + kind: task 被看板索引");

// 全库属性索引：属性名下拉 / 标签多选的数据源；隐藏笔记不进索引
fakeNotes.set("notes/n1.md", "---\ntags:\n  - 蓝牙\n  - \"配网 篇\"\nstatus: todo\n---\n正文\n");
fakeNotes.set("notes/n2.md", "---\ntags: [蓝牙, retry]\nstatus: doing\n---\n");
const idxKeys = await ctxA!.notes.propertyKeys();
const idxTags = await ctxA!.notes.tags();
eq(idxKeys.filter((k) => k.key === "status").map((k) => k.count).join(","), "2", "ctx.notes.propertyKeys：每个属性名数的是用到它的笔记数");
eq(idxKeys.find((k) => k.key === "kind")?.count, 1, "隐藏笔记（LIN-001 也写了 kind: task）不计入：只有看得见的 T-1 算一篇");
const tagRank = idxTags.map((x) => `${x.tag}×${x.count}`);
eq(tagRank[0], "蓝牙×2", "ctx.notes.tags：块序列和行内写法都收，用得多的排前面");
eq(
  [...tagRank.slice(1)].sort().join(","),
  "retry×1,配网 篇×1",
  "并列的标签都在（先后跟系统语言排序有关，不写死）；带空格的标签去了引号"
);
ok(hostLocalDateOf === localDateOf, "插件用的 localDateOf 就是宿主那一份，日期算法不分叉");

eq(ctxA!.ui.openProperties("x.md"), false, "界面还没登记属性面板时 ctx.ui.openProperties 返回 false");
const opened: string[] = [];
const offProps = host.ui.host.registerOpenProperties((p) => opened.push(p));
eq(ctxA!.ui.openProperties(createdPath), true, "界面登记后转发给宿主");
eq(opened.join(","), createdPath, "打开的是同一篇笔记的属性面板");
offProps();
ok(ctxA!.ui.markdownToHtml("**粗体**").includes("<strong>粗体</strong>"), "ctx.ui.markdownToHtml 用宿主同一套渲染器");

const tree = [
  {
    name: "tasks",
    path: "tasks",
    kind: "folder",
    children: [{ name: "a.md", path: "tasks/a.md", kind: "note", meta: { type: "linear", hidden: true } }],
  },
  {
    name: "mixed",
    path: "mixed",
    kind: "folder",
    children: [
      { name: "h.md", path: "mixed/h.md", kind: "note", meta: { hidden: true } },
      { name: "v.md", path: "mixed/v.md", kind: "note" },
    ],
  },
  { name: "empty", path: "empty", kind: "folder", children: [] },
  { name: "top.md", path: "top.md", kind: "note", meta: { type: "linear" } },
  { name: "hide.md", path: "hide.md", kind: "note", meta: { hidden: true } },
];
eq(
  visibleTree(tree as never)
    .map((n) => n.path)
    .join(","),
  "mixed,empty,top.md",
  "文件树过滤：隐藏笔记不显示、只剩隐藏笔记的文件夹不显示、本来就空的文件夹照常显示"
);
const dir = new NoteDirectory(domain.bus);
dir.syncFromTree(tree as never);
eq(dir.all().length, 5, "名录保留全部笔记：[[链接]] 仍解析得到隐藏笔记");
eq(
  dir.visible()
    .map((d) => d.path)
    .join(","),
  "mixed/v.md,top.md",
  "[[ 候选不含隐藏笔记"
);
eq(dir.resolve("hide").kind, "resolved", "隐藏笔记仍可被 [[链接]] 解析到");
dir.dispose();

eq(localDateOf("2026-12-11"), "2026-12-11", "只有日期的串原样用");
eq(
  localDateOf(new Date(2026, 11, 11, 0, 30).toISOString()),
  "2026-12-11",
  "带时间的换算到本地日期：本地凌晨 00:30 不再被算成昨天"
);

console.error = noisy.error;
console.warn = noisy.warn;
console.log(`✓ 内核冒烟测试通过：${passed} 条断言（宿主生命周期 / M2 视图插槽 / 桥接层 / 注册表 / 无损 frontmatter / 笔记属性与隐藏）`);
