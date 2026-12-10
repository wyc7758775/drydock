// 内置主区视图注册（UI 层装配，不在 src/kernel/ 里——内核不认识任何具体视图，见 D2/D3）。
// Workflowy 大纲与未来的插件主区视图走同一张 views 注册表，不再在 PaneView/PaneTabs/Sidebar 写死特权 if。
import { Suspense, lazy } from "react";
import type { Domain, ViewComponentProps } from "../kernel";
import { currentLang, translate } from "../i18n";
import { RESET_HOME_EVENT } from "../outline/home-bus";
import { I } from "./icons";

export const BUILTIN_HOME_VIEW_ID = "builtin:home";

const HomeView = lazy(() => import("./home/HomeView"));

function BuiltinHomeView({ active, nav }: ViewComponentProps) {
  return (
    <Suspense fallback={null}>
      <HomeView
        active={active}
        canBack={nav?.canBack ?? false}
        canForward={nav?.canForward ?? false}
        onBack={() => nav?.back()}
        onForward={() => nav?.forward()}
      />
    </Suspense>
  );
}

/** 往领域容器的视图注册表登记内置主区视图（与插件视图共用同一套插槽） */
export function registerBuiltinViews(domain: Domain): void {
  domain.plugins.ui.views.add({
    id: BUILTIN_HOME_VIEW_ID,
    pluginId: "builtin",
    title: () => "Workflowy",
    tooltip: () => translate(currentLang(), "homeOpenEntry"),
    icon: I.home,
    singleton: true,
    navEntry: true,
    canBeHome: true,
    order: 0,
    onReopen: () => window.dispatchEvent(new CustomEvent(RESET_HOME_EVENT)),
    component: BuiltinHomeView,
  });
}
