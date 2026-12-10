// 插件层清单：应用入口（App.tsx）把它交给 createDomain({ plugins })。内核不 import 本目录（D3）。
// 生产构建包含正式内置插件；开发构建额外挂一个 dev-sample 样例插件作契约验收件。
import type { Plugin } from "../kernel/api";
import { devSample } from "./dev-sample";
import { taskBoard } from "./task-board";

export const builtinPlugins: readonly Plugin[] = import.meta.env.DEV
  ? [taskBoard, devSample]
  : [taskBoard];
