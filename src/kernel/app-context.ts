// 应用级上下文：与仓库无关的单例在这里装配（语言、字号、主题等偏好）。
// 放在内核是因为桥接层（ctx.settings）和界面词典（i18n.tsx）都要用它，而内核不能 import 界面模块。
import { createPreferencesContext } from "../application/preferences-service";

export const appContext = createPreferencesContext();
