// 冒烟测试用的假后端：只实现桥接层 / 组合根会碰到的方法。
// notes 是内存文件表：属性读写（经 ctx.notes.*）的断言靠它看落盘结果
export const notes = new Map();

const unquote = (s) => s.trim().replace(/^["']+|["']+$/g, "");

/** 笔记开头的内容 → { entries, tags }：真实后端读文件头，这里直接读内存里的原文，规则同 lib.rs */
function noteHead(raw) {
  const empty = { entries: [], tags: [] };
  const lines = raw.split(/\r?\n/);
  if (lines[0] !== "---") return empty;
  const head = { entries: [], tags: [] };
  for (let i = 1; i < lines.length; i++) {
    const l = lines[i].trimEnd();
    if (l === "---" || l === "...") break;
    if (/^\s/.test(l) || l.startsWith("#") || l.startsWith("-")) continue;
    const ci = l.indexOf(":");
    if (ci < 0) continue;
    const key = unquote(l.slice(0, ci));
    const val = unquote(l.slice(ci + 1));
    head.entries.push([key, val]);
    if (key !== "tags") continue;
    if (val !== "") {
      head.tags = val.replace(/^\[|\]$/g, "").split(",").map(unquote).filter(Boolean);
      continue;
    }
    while (i + 1 < lines.length) {
      const item = lines[i + 1].trimEnd();
      if (item.trim() === "") {
        i += 1;
        continue;
      }
      if (!/^\s/.test(item)) break;
      i += 1;
      const m = /^\s*-\s+(.*)$/.exec(item);
      const tag = m ? unquote(m[1]) : "";
      if (tag && !tag.includes(":")) head.tags.push(tag);
    }
  }
  return head;
}

export const backend = {
  mode: "web",
  tree: async () => [{ name: "a.md", path: "a.md", kind: "note" }],
  frontmatterIndex: async () => {
    const keys = {};
    const tags = {};
    for (const raw of notes.values()) {
      const head = noteHead(raw);
      if (head.entries.some(([k, v]) => k === "hidden" && v.toLowerCase() === "true")) continue;
      for (const k of new Set(head.entries.map(([k]) => k))) keys[k] = (keys[k] ?? 0) + 1;
      for (const t of new Set(head.tags)) tags[t] = (tags[t] ?? 0) + 1;
    }
    return { keys, tags };
  },
  readNote: async (path) => ({ path, raw: notes.get(path) ?? "" }),
  writeNote: async (path, raw) => {
    notes.set(path, raw);
  },
  createNote: async (folder, name) => `${folder ? `${folder}/` : ""}${name}.md`,
  listenVaultChanged: async () => () => {},
  search: async () => [],
  readAssetBase64: async () => ({ base64: "", mime: "" }),
};
