// 开发期样例插件：只为验证桥接层契约（M1 的验收件），生产构建不注册（见 ../index.ts）。
// 把 ctx 的每个命名空间各用一次：读树、订阅事件、写设置、四个入口注册表、词典、日志、崩溃隔离。
// 它是"第二个作者"之前的第一个作者：契约哪里别扭，先在这里暴露。
import { useEffect, useState } from "react";
import { HOST_API, type Plugin, type PluginContext, type TreeNode } from "../../kernel/api";
import { zh, en } from "./i18n";

// 插件画图标 / 按钮的约定：用全局样式类（.chrome-icon 定尺寸，.app-icon 让 SVG 跟随 currentColor），
// 不 import 宿主的图标模块——插件只认桥接层。
const pluginIcon = (
  <svg viewBox="0 0 16 16" fill="none">
    <rect x="2.5" y="2.5" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
    <rect x="9" y="2.5" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
    <rect x="2.5" y="9" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
    <rect x="9" y="9" width="4.5" height="4.5" rx="1" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

function countNotes(nodes: readonly TreeNode[]): number {
  let n = 0;
  for (const node of nodes) {
    if (node.kind === "note") n++;
    else if (node.kind === "folder") n += countNotes(node.children ?? []);
  }
  return n;
}

export const devSample: Plugin = {
  manifest: {
    id: "dev-sample",
    name: "样例插件（仅开发构建）",
    version: "0.0.0",
    hostApi: HOST_API,
    description: "验证桥接层契约，生产构建不注册",
  },

  activate(ctx: PluginContext) {
    const log = ctx.log;

    /** 故意抛错的组件：验证宿主的崩溃隔离（PluginBoundary） */
    function Bomb(): never {
      throw new Error("dev-sample: boom");
    }

    /** 侧栏页签与设置分区共用：读树 + 订阅内核事件 + 自有事件 + 工作台 + 设置读写 */
    function SamplePanel() {
      const t = ctx.i18n.useT();
      const [notes, setNotes] = useState<number | null>(null);
      const [created, setCreated] = useState(0);
      const [counter, setCounter] = useState(() => ctx.settings.get("counter", 0));
      const [active, setActive] = useState(() => ctx.workspace.activePath());
      const [lastEvent, setLastEvent] = useState("—");
      const [boom, setBoom] = useState(false);

      useEffect(() => {
        let alive = true;
        void ctx.vault.tree().then((tree) => {
          if (alive) setNotes(countNotes(tree));
        });
        const offs = [
          ctx.events.on("noteCreated", () => {
            if (!alive) return;
            setNotes((n) => (n === null ? n : n + 1));
            setCreated((c) => c + 1);
          }),
          ctx.events.onOwn(["plugin:dev-sample:ping"], (e) => {
            if (alive) setLastEvent(JSON.stringify(e.payload));
          }),
          ctx.workspace.subscribe(() => {
            if (alive) setActive(ctx.workspace.activePath());
          }),
        ];
        log.info("panel mounted; subscribed", offs.length);
        return () => {
          alive = false;
          offs.forEach((off) => off());
        };
      }, []);

      const row = "flex items-center justify-between gap-2";
      const btn = "btn-outline text-[0.8rem]";
      return (
        <div className="flex flex-col gap-2 text-[0.833rem] text-ink">
          <div className={row}>
            <span>{t("noteCount", { n: notes ?? "…" })}</span>
            <span>{t("createdSince", { n: created })}</span>
          </div>
          <div className={row}>
            <span className="truncate">{t("activePath", { p: active ?? "—" })}</span>
          </div>
          <div className={row}>
            <span>{t("counter", { n: counter })}</span>
            <button
              className={btn}
              onClick={() => {
                const next = ctx.settings.get("counter", 0) + 1;
                ctx.settings.set("counter", next);
                setCounter(next);
              }}
            >
              {t("addOne")}
            </button>
          </div>
          <div className={row}>
            <button
              className={btn}
              onClick={async () => {
                const path = await ctx.notes.create("dev-sample 建的笔记");
                if (path) ctx.workspace.openTab(path, { newTab: true });
              }}
            >
              {t("newNote")}
            </button>
            <button className={btn} onClick={() => ctx.events.emitOwn("ping", { at: Date.now() })}>
              {t("emit")}
            </button>
            <button className={btn} onClick={() => setBoom(true)}>
              {t("crash")}
            </button>
          </div>
          <div className={row}>
            <span className="truncate text-faint">{t("lastEvent", { e: lastEvent })}</span>
          </div>
          <p className="m-0 text-[0.767rem] text-faint">{t("hint")}</p>
          {boom && <Bomb />}
        </div>
      );
    }

    /** 侧栏底栏按钮：角标 = 激活后新建的笔记数；点击发一条自有事件 */
    function BadgeButton() {
      const t = ctx.i18n.useT();
      const [n, setN] = useState(0);
      useEffect(() => ctx.events.on("noteCreated", () => setN((v) => v + 1)), []);
      return (
        <button data-tip={t("badgeTitle")} onClick={() => ctx.events.emitOwn("ping", { from: "badge" })}>
          <span className="app-icon chrome-icon">{pluginIcon}</span>
          <span className="text-[0.733rem] tabular-nums">{n}</span>
        </button>
      );
    }

    /** 标题栏右端按钮 */
    function TitleMark() {
      const t = ctx.i18n.useT();
      return <button data-tip={t("markTitle")}>S</button>;
    }

    ctx.i18n.register({ zh, en });
    ctx.ui.registerSettingsSection({
      id: "main",
      title: () => ctx.i18n.t("sectionTitle"),
      description: () => ctx.i18n.t("sectionDesc"),
      icon: pluginIcon,
      component: SamplePanel,
    });
    ctx.ui.registerSidebarTab({
      id: "main",
      title: () => ctx.i18n.t("tabTitle"),
      icon: pluginIcon,
      component: SamplePanel,
    });
    ctx.ui.registerButton({
      id: "badge",
      zone: "sidebar-bottom",
      title: () => ctx.i18n.t("badgeTitle"),
      component: BadgeButton,
    });
    /** 主区视图：验证视图插槽的崩溃隔离（宿主在 PaneView 外包了 PluginBoundary，崩了只塌这一页） */
    function CrashView() {
      const t = ctx.i18n.useT();
      const [boom, setBoom] = useState(false);
      return (
        <div className="flex flex-col gap-3 p-4 text-[0.833rem] text-ink">
          <p className="m-0">{t("viewHint")}</p>
          <div>
            <button className="btn-outline text-[0.8rem]" onClick={() => setBoom(true)}>
              {t("viewCrash")}
            </button>
          </div>
          {boom && <Bomb />}
        </div>
      );
    }

    ctx.ui.registerButton({
      id: "mark",
      zone: "title-right",
      title: () => ctx.i18n.t("markTitle"),
      component: TitleMark,
    });
    ctx.ui.registerView({
      id: "view",
      title: () => ctx.i18n.t("viewTitle"),
      tooltip: () => ctx.i18n.t("viewTooltip"),
      icon: pluginIcon,
      singleton: true,
      navEntry: true,
      order: 20,
      component: CrashView,
    });
    log.info("activated, hostApi", HOST_API);
  },

  deactivate() {
    console.info("[plugin dev-sample] deactivated");
  },
};
