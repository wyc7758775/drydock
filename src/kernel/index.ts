// 内核公共出口：界面层与应用入口只从这里 import。插件不用它——插件只认 api.ts（lint 闸门）。
export {
  HOST_API,
  type NoteInit,
  type NoteMeta,
  type OpenOptions,
  type ViewComponentProps,
  type ViewContribution,
  type ViewNav,
} from "./api";
export { createDomain, type Domain, type DomainOptions } from "./composition";
export {
  DomainProvider,
  useDomain,
  useDirectoryVersion,
  useWorkspaceVersion,
  useOutlineVersion,
} from "./domain-ctx";
export { PluginBoundary, PluginIcon, safeText, useRegistryVersion } from "./ui";
export { openInWorkspace, openViewInWorkspace } from "./workspace-open";
export type { PluginState, PluginStatus } from "./plugin-host";
export type { ViewEntry } from "./registries";
