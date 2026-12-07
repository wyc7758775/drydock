// 内核的三个入口注册表：设置分区 / 侧栏页签 / 常驻按钮。
// 只建眼下有使用者的（"空注册表是负债"）；标签内容视图（registerView）、菜单、斜杠命令等
// 等到有插件需要时再加，那一步才牵涉 Tab.content（plugin-architecture 的 M2）。
import type {
  ChromeButtonContribution,
  ChromeZone,
  SettingsSectionContribution,
  SidebarTabContribution,
} from "./api";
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

export class UiRegistries {
  readonly settings = new Registry<SettingsSectionEntry>();
  readonly sidebarTabs = new Registry<SidebarTabEntry>();
  readonly buttons = new Registry<ChromeButtonEntry>();

  /** 某个落点上的常驻按钮（按登记顺序） */
  buttonsIn(zone: ChromeZone): readonly ChromeButtonEntry[] {
    return this.buttons.all().filter((b) => b.zone === zone);
  }
}
