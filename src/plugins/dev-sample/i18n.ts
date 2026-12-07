// 样例插件的词典：中英两侧 key 必须对齐——scripts/check-i18n.mjs 对 src/plugins/* 同样检查，
// 且插件代码引用的词条先在本词典里找，找不到再落到应用词典。
export const zh = {
  tabTitle: "样例插件",
  sectionTitle: "样例插件",
  sectionDesc: "验证桥接层契约：读树、订阅事件、写设置、三个入口、崩溃隔离",
  badgeTitle: "样例：激活后新建的笔记数",
  markTitle: "样例插件（标题栏右端）",
  noteCount: "笔记数：{n}",
  createdSince: "激活后新建：{n}",
  counter: "设置里的计数：{n}",
  activePath: "当前标签：{p}",
  lastEvent: "最近的自有事件：{e}",
  newNote: "新建一篇笔记",
  addOne: "加一（写进设置）",
  emit: "发一条自有事件",
  crash: "让这个面板崩一次",
  hint: "只在开发构建里注册；生产包里没有它。",
};

export const en = {
  tabTitle: "Sample plugin",
  sectionTitle: "Sample plugin",
  sectionDesc: "Exercises the bridge contract: read tree, subscribe events, write settings, three entry points, crash isolation",
  badgeTitle: "Sample: notes created since activation",
  markTitle: "Sample plugin (title bar, right)",
  noteCount: "Notes: {n}",
  createdSince: "Created since activation: {n}",
  counter: "Counter in settings: {n}",
  activePath: "Active tab: {p}",
  lastEvent: "Last own event: {e}",
  newNote: "Create a note",
  addOne: "Add one (persisted)",
  emit: "Emit an own event",
  crash: "Crash this panel once",
  hint: "Registered in dev builds only; not shipped.",
};
