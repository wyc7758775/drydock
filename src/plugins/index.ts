// 插件层清单：应用入口（App.tsx）把它交给 createDomain({ plugins })。内核不 import 本目录（D3）。
// 这里只放正式内置插件；开发期的样板插件已按本人要求全部删除（2026-12-13），不要再加回来。
import type { Plugin } from "../kernel/api";
import { taskBoard } from "./task-board";

export const builtinPlugins: readonly Plugin[] = [taskBoard];
