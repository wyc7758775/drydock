// 内核的入口注册表：设置分区 / 侧栏页签 / 常驻按钮 / 主区视图（M2）。
// 内置视图与插件视图共用同一个 views 注册表，内核不认识任何具体视图。
import type {
  ChromeButtonContribution,
  ChromeZone,
  SettingsSectionContribution,
  SidebarTabContribution,
  ViewContribution,
} from "./api";
import { HostUi } from "./host-ui";
import { Registry } from "./registry";

export interface SettingsSectionEntry extends SettingsSectionContribution {
  /** 注册表键：<插件 id>:<入口 id> */
  id: string;
  pluginId: string;
}

export interface SidebarTabEntry extends SidebarTabContribution {
  id: string;
  pluginId: string;
}

export interface ChromeButtonEntry extends ChromeButtonContribution {
  id: string;
  pluginId: string;
}

export interface ViewEntry extends ViewContribution {
  /** 注册表键：<插件 id 或 builtin>:<视图 id> */
  id: string;
  pluginId: string;
}

const byOrder = (a: ViewEntry, b: ViewEntry) => (a.order ?? 100) - (b.order ?? 100);

export class UiRegistries {
  readonly settings = new Registry<SettingsSectionEntry>();
  readonly sidebarTabs = new Registry<SidebarTabEntry>();
  readonly buttons = new Registry<ChromeButtonEntry>();
  readonly views = new Registry<ViewEntry>();
  /** 界面层登记进来的宿主能力（目前：打开属性面板） */
  readonly host = new HostUi();

  /** 某个落点上的常驻按钮（按登记顺序） */
  buttonsIn(zone: ChromeZone): readonly ChromeButtonEntry[] {
    return this.buttons.all().filter((b) => b.zone === zone);
  }

  /** 挂在左侧栏顶部图标条的主区视图入口（按 order 稳定排序） */
  navViews(): readonly ViewEntry[] {
    return this.views.all().filter((v) => v.navEntry).sort(byOrder);
  }

  /** 可作为启动默认主页的视图候选（按 order 稳定排序） */
  homeCandidates(): readonly ViewEntry[] {
    return this.views.all().filter((v) => v.canBeHome).sort(byOrder);
  }
}
