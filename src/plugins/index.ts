// 插件层清单：应用入口（App.tsx）把它交给 createDomain({ plugins })。内核不 import 本目录（D3）。
// 生产构建里现在是空清单——第一个正式插件是同步插件（产品日记 产品TODO.md 第一节 S 系列）。
// 开发构建多一个样例插件：它是桥接层契约的验收件，只在开发时注册。
import type { Plugin } from "../kernel/api";
import { devSample } from "./dev-sample";

export const builtinPlugins: readonly Plugin[] = import.meta.env.DEV ? [devSample] : [];
