// Linear 风格需求任务看板插件（第一个正式主区视图插件）：
// 只 import 桥接层 kernel/api、react、js-yaml 与本目录文件，零直连 IO，受四道 ESLint 闸门约束。
import { useEffect, useReducer, useState } from "react";
import { HOST_API, type Plugin, type PluginContext } from "../../kernel/api";
import { zh, en } from "./i18n";
import { BoardLogoIcon } from "./icons";
import { DisplayControls } from "./overlays";
import { BoardStore } from "./store";
import { createBoardComponent, loadDisplay } from "./views";

/**
 * 插件配置分区（设置弹窗左栏「任务看板」）：新建默认目录 + 看板显示偏好。
 * 显示偏好与顶栏「显示」浮层改的是同一份 preferences.plugins.<id>.display，
 * 这里订阅偏好变化重读，两处永远显示同一份。
 */
function createSettingsPanel(ctx: PluginContext) {
  return function TaskBoardSettings() {
    const t = ctx.i18n.useT();
    const [, bump] = useReducer((n: number) => n + 1, 0);
    useEffect(() => ctx.settings.onChange(bump), []);
    const display = loadDisplay(ctx);

    const defaults = { folderTasks: "tasks", folderReqs: "requirements", folderProjs: "projects" } as const;
    // 目录名允许带空格：输入框留本地草稿，落盘时才去首尾空白（留空 = 建在仓库根目录）
    const [drafts, setDrafts] = useState<Record<keyof typeof defaults, string>>({
      folderTasks: ctx.settings.get("folderTasks", defaults.folderTasks),
      folderReqs: ctx.settings.get("folderReqs", defaults.folderReqs),
      folderProjs: ctx.settings.get("folderProjs", defaults.folderProjs),
    });

    const folderField = (label: string, key: keyof typeof defaults) => (
      <label className="tb-field">
        <span>{label}</span>
        <input
          className="tb-input"
          value={drafts[key]}
          onChange={(e) => {
            const value = e.target.value;
            setDrafts((d) => ({ ...d, [key]: value }));
            ctx.settings.set(key, value.trim());
          }}
        />
      </label>
    );

    return (
      <div className="tb-settings">
        <section className="tb-set-section">
          <div className="tb-set-section-head">{t("settingsFoldersTitle")}</div>
          {folderField(t("settingsFolderTasks"), "folderTasks")}
          {folderField(t("settingsFolderReqs"), "folderReqs")}
          {folderField(t("settingsFolderProjs"), "folderProjs")}
          <p className="settings-hint">{t("settingsFolderHint")}</p>
        </section>

        <section className="tb-set-section">
          <div className="tb-set-section-head">{t("settingsDisplay")}</div>
          <DisplayControls
            display={display}
            onChange={(next) => ctx.settings.set("display", next)}
            t={t}
            variant="panel"
          />
        </section>
      </div>
    );
  };
}

export const taskBoard: Plugin = {
  manifest: {
    id: "task-board",
    name: "需求任务看板",
    version: "0.2.0",
    hostApi: HOST_API,
    description: "Linear 风格需求任务看板（Project 上下文 / Requirement / Task MR 三层投影）",
  },

  activate(ctx: PluginContext) {
    ctx.i18n.register({ zh, en });
    const store = new BoardStore(ctx);
    const stopStore = store.start();
    const BoardView = createBoardComponent(ctx, store);
    const SettingsPanel = createSettingsPanel(ctx);

    ctx.ui.registerView({
      id: "main",
      title: () => ctx.i18n.t("viewTitle"),
      tooltip: () => ctx.i18n.t("viewTooltip"),
      icon: <BoardLogoIcon />,
      singleton: true,
      navEntry: true,
      canBeHome: true,
      order: 10,
      component: BoardView,
    });

    ctx.ui.registerSettingsSection({
      id: "settings",
      title: () => ctx.i18n.t("settingsTitle"),
      description: () => ctx.i18n.t("settingsDesc"),
      icon: <BoardLogoIcon />,
      component: SettingsPanel,
    });

    // 停用时由宿主逆序释放所有订阅；把 store 停止函数存在模块弱引用里给 deactivate 调用
    activeStops.set(ctx.manifest.id, stopStore);
  },

  deactivate() {
    const stop = activeStops.get("task-board");
    activeStops.delete("task-board");
    stop?.();
  },
};

const activeStops = new Map<string, () => void>();
