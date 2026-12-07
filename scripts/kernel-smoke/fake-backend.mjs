// 冒烟测试用的假后端：只实现桥接层 / 组合根会碰到的读方法与监听
export const backend = {
  mode: "web",
  tree: async () => [{ name: "a.md", path: "a.md", kind: "note" }],
  readNote: async (path) => ({ path, raw: "" }),
  writeNote: async () => {},
  listenVaultChanged: async () => () => {},
  search: async () => [],
  readAssetBase64: async () => ({ base64: "", mime: "" }),
};
