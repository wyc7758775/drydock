// Preferences（偏好聚合）：界面语言/字号/主题/主题色的唯一权威。
// 纯领域：无 IO、无 React；只做校验与归一化（字号钳制、色值校验、system 解析）。
// 变更经 EventBus 发 preferencesChanged（完整 config 载荷），UI 与持久化服务各自订阅。
// 全局单例（不随仓库切换重建）：语言与外观是应用级事实，与 vault 无关。

import type { EventBus } from "./events";
import type { ThemeBase, ThemeTokens } from "./theme-tokens";
import { findPreset } from "./theme-tokens";

export type Lang = "zh" | "en";
export type ThemePref = "light" | "dark" | "system";

/** 主题色配置：亮/暗主题各自的强调色（独立于主题 token，最后注入） */
export interface AccentColors {
  light: string;
  dark: string;
}

/** 自定义主题：覆盖基础主题的任意 token 子集（Phase 2） */
export interface CustomTheme {
  id: string;
  name: string;
  base: ThemeBase; // 生效于哪个基础模式（亮/暗）
  tokens: ThemeTokens;
}

/** 方案解析结果：不管来自代码里的预设还是用户自定义，投影层只需这一个形状 */
export interface ThemeScheme {
  base: ThemeBase;
  tokens: ThemeTokens;
}

/** 方案查找（预设 ∪ 自定义）：未知 id → undefined（调用方回退内置主题）。
 *  预设写在代码里、自定义存在偏好里，两边都不认识「对方」，由本函数合并 ——
 *  这样服务层不必知道"主题从哪来"，UI 也不必。 */
export function findScheme(
  id: string | null,
  customThemes: readonly CustomTheme[]
): ThemeScheme | undefined {
  const preset = findPreset(id);
  if (preset) return { base: preset.base, tokens: preset.tokens };
  const custom = id ? customThemes.find((t) => t.id === id) : undefined;
  return custom ? { base: custom.base, tokens: custom.tokens } : undefined;
}

export interface PreferencesConfig {
  version: 1;
  lang: Lang;
  /** 界面字号（rem 基准，px）：钳制 13~17 */
  uiFontSize: number;
  /** 编辑器正文字号（px）：钳制 14~22 */
  editorFontSize: number;
  theme: ThemePref;
  accent: AccentColors;
  /** 光标粗细（px）：1~6 */
  caretWidth: number;
  /** 光标长短（占行高比）：0.45~1 */
  caretRatio: number;
  /** 光标颜色：accent（主题色）/ ink（文字色）/ #rrggbb */
  caretColor: string;
  /** 打字机模式：光标垂直居中 */
  typewriter: boolean;
  /** 光标大跳转动画（跨行长距离移动） */
  caretAnimate: boolean;
  /** 当前选用的主题方案 id（内置预设或自定义）；null = 内置主题 */
  themeId: string | null;
  customThemes: CustomTheme[];
  /** 启动默认主页视图 id："" = 空白欢迎页，"builtin:home" = Workflowy，或插件视图 "<pluginId>:<viewId>" */
  homeView: string;
  /** 插件配置：plugins.<插件 id>.<键>。领域不认识任何插件，只负责整体保存与校验 */
  plugins: PluginSettings;
}

/** 插件配置表。<id>.enabled 是宿主保留键（用户开关），其余键归插件自己 */
export type PluginSettings = Record<string, Record<string, unknown>>;

export const DEFAULT_ACCENT: AccentColors = { light: "#b45309", dark: "#d97706" };
export const DEFAULT_HOME_VIEW = "builtin:home";

export const DEFAULTS: PreferencesConfig = {
  version: 1,
  lang: "zh",
  uiFontSize: 15,
  editorFontSize: 16,
  theme: "system",
  accent: { ...DEFAULT_ACCENT },
  caretWidth: 3,
  caretRatio: 0.85,
  caretColor: "accent",
  typewriter: false,
  caretAnimate: true,
  themeId: null,
  customThemes: [],
  homeView: DEFAULT_HOME_VIEW,
  plugins: {},
};

export const UI_FONT_MIN = 13;
export const UI_FONT_MAX = 17;
export const EDITOR_FONT_MIN = 14;
export const EDITOR_FONT_MAX = 22;

const clamp = (n: number, lo: number, hi: number, fallback: number) =>
  Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;

const HEX_RE = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

function normColor(v: unknown, fallback: string): string {
  return typeof v === "string" && HEX_RE.test(v) ? v : fallback;
}

const TOKEN_KEY_RE = /^--[a-zA-Z0-9_-]{1,48}$/;
const TOKEN_MAX = 100; // 单个主题最多覆盖的 token 数
const TOKEN_VALUE_MAX = 800; // 单个 token 值长度上限（防恶意导入撑爆存储）

const PLUGIN_MAX = 64; // 最多记录多少个插件的配置
const PLUGIN_KEY_MAX = 64; // 单个插件最多多少个键
const PLUGIN_VALUE_MAX = 16384; // 单个值序列化后的长度上限
const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const PLUGIN_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** 只放行能原样往返 JSON 的值（不含 undefined、函数、循环引用、类实例） */
function isJsonValue(v: unknown, depth = 0): boolean {
  if (v === null || typeof v === "string" || typeof v === "boolean") return true;
  if (typeof v === "number") return Number.isFinite(v);
  if (depth >= 8) return false;
  if (Array.isArray(v)) return v.every((x) => isJsonValue(x, depth + 1));
  if (typeof v === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null) return false;
    return Object.values(v as object).every((x) => isJsonValue(x, depth + 1));
  }
  return false;
}

function normPluginSettings(v: unknown): PluginSettings {
  const out: PluginSettings = {};
  if (!v || typeof v !== "object") return out;
  for (const [id, bag] of Object.entries(v as Record<string, unknown>)) {
    if (Object.keys(out).length >= PLUGIN_MAX) break;
    if (!PLUGIN_ID_RE.test(id) || !bag || typeof bag !== "object" || Array.isArray(bag)) continue;
    const clean: Record<string, unknown> = {};
    for (const [k, val] of Object.entries(bag as Record<string, unknown>)) {
      if (Object.keys(clean).length >= PLUGIN_KEY_MAX) break;
      if (PLUGIN_KEY_RE.test(k) && isJsonValue(val) && JSON.stringify(val)!.length <= PLUGIN_VALUE_MAX) {
        clean[k] = val;
      }
    }
    out[id] = clean;
  }
  return out;
}
const ID_MAX = 48;

/** 主题 id 清理：只留安全字符；空则返回 null（调用方生成新 id） */
export function sanitizeThemeId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, ID_MAX);
  return s || null;
}

function normTokens(v: unknown): ThemeTokens {
  const out: ThemeTokens = {};
  if (v && typeof v === "object") {
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
      if (Object.keys(out).length >= TOKEN_MAX) break;
      if (!TOKEN_KEY_RE.test(k) || typeof val !== "string") continue;
      out[k] = val.slice(0, TOKEN_VALUE_MAX);
    }
  }
  return out;
}

function normTheme(v: unknown): CustomTheme | null {
  if (!v || typeof v !== "object") return null;
  const t = v as Partial<CustomTheme>;
  const id = sanitizeThemeId(t.id);
  if (!id) return null;
  const name =
    typeof t.name === "string" && t.name.trim() ? t.name.trim().slice(0, 40) : "未命名主题";
  return { id, name, base: t.base === "dark" ? "dark" : "light", tokens: normTokens(t.tokens) };
}

const THEME_COLORS = ["accent", "ink"] as const;

function normCaretColor(v: unknown): string {
  if (typeof v === "string") {
    if ((THEME_COLORS as readonly string[]).includes(v)) return v;
    if (HEX_RE.test(v)) return v;
  }
  return DEFAULTS.caretColor;
}

const HOME_VIEW_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function normHomeView(v: unknown): string {
  if (v === "") return "";
  if (typeof v === "string" && HOME_VIEW_RE.test(v)) return v;
  return DEFAULT_HOME_VIEW;
}

/** 归一化 + 钳制：非法字段回退默认（外部数据进领域的唯一入口） */
export function normalize(input: Partial<PreferencesConfig>): PreferencesConfig {
  // 自定义主题列表：去重（先到先得）、逐项校验；
  // 预设 id 是保留字：用户自定义主题不能同名，否则"删不掉的预设"会被用户数据遮蔽
  const seen = new Set<string>();
  const customThemes: CustomTheme[] = [];
  for (const t of Array.isArray(input.customThemes) ? input.customThemes : []) {
    const nt = normTheme(t);
    if (nt && !seen.has(nt.id) && !findPreset(nt.id)) {
      seen.add(nt.id);
      customThemes.push(nt);
    }
  }
  const themeIdRaw = sanitizeThemeId(input.themeId);
  const themeId =
    themeIdRaw && (findPreset(themeIdRaw) || seen.has(themeIdRaw)) ? themeIdRaw : null; // 指向不存在 → 回退内置
  return {
    version: 1,
    lang: input.lang === "en" ? "en" : "zh",
    uiFontSize: clamp(input.uiFontSize as number, UI_FONT_MIN, UI_FONT_MAX, DEFAULTS.uiFontSize),
    editorFontSize: clamp(
      input.editorFontSize as number,
      EDITOR_FONT_MIN,
      EDITOR_FONT_MAX,
      DEFAULTS.editorFontSize
    ),
    theme: input.theme === "light" || input.theme === "dark" || input.theme === "system"
      ? input.theme
      : DEFAULTS.theme,
    accent: {
      light: normColor(input.accent?.light, DEFAULT_ACCENT.light),
      dark: normColor(input.accent?.dark, DEFAULT_ACCENT.dark),
    },
    caretWidth: clamp(input.caretWidth as number, 1, 6, DEFAULTS.caretWidth),
    caretRatio: Math.round(clamp(input.caretRatio as number, 0.45, 1, DEFAULTS.caretRatio) * 100) / 100,
    caretColor: normCaretColor(input.caretColor),
    typewriter: input.typewriter === true,
    caretAnimate: input.caretAnimate !== false,
    themeId,
    customThemes,
    homeView: normHomeView(input.homeView),
    plugins: normPluginSettings(input.plugins),
  };
}

/** system 主题解析（纯函数；systemDark 由调用方提供 matchMedia 结果） */
export function resolveDark(theme: ThemePref, systemDark: boolean): boolean {
  return theme === "system" ? systemDark : theme === "dark";
}

/** 十六进制色 → RGB 三元组（供 --accent-rgb 派生透明度用） */
export function hexToRgbTriple(hex: string): string {
  const m = hex.replace("#", "");
  const full = m.length === 3 ? m.split("").map((c) => c + c).join("") : m;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return "180 83 9";
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
}

export class Preferences {
  private config: PreferencesConfig = { ...DEFAULTS };
  private version = 0;
  private listeners = new Set<() => void>();

  constructor(private bus: EventBus) {}

  get(): Readonly<PreferencesConfig> {
    return this.config;
  }

  /** 启动装载（外部持久化数据）：静默归一化，不逐字段发事件 */
  load(raw: unknown) {
    if (raw && typeof raw === "object") {
      this.config = normalize(raw as Partial<PreferencesConfig>);
      this.bump();
    }
  }

  /** 修改偏好（UI 只发这个命令）；变更后广播完整 config */
  set(next: Partial<PreferencesConfig>) {
    this.config = normalize({ ...this.config, ...next });
    this.bump();
  }

  /** 选择主题方案：null = 内置；id = 自定义主题 */
  setThemeId(id: string | null) {
    this.set({ themeId: id });
  }

  /** 新增或覆盖保存一个自定义主题（按 id upsert）；保存后自动选中。
   *  预设 id 是保留字：与预设重名时拒绝保存（静默丢弃，由领域守住不变式） */
  saveTheme(theme: CustomTheme) {
    const id = sanitizeThemeId(theme.id);
    if (!id || findPreset(id)) return;
    const rest = this.config.customThemes.filter((t) => t.id !== id);
    this.set({
      customThemes: [...rest, theme],
      themeId: id,
    });
  }

  /** 删除自定义主题；若当前选中它则回退内置（预设删不掉，不在此列） */
  removeTheme(id: string) {
    const next = this.config.customThemes.filter((t) => t.id !== id);
    this.set({
      customThemes: next,
      themeId: this.config.themeId === id && !findPreset(id) ? null : this.config.themeId,
    });
  }

  /** 生成不冲突的主题 id（避让已有自定义主题与预设保留字） */
  nextThemeId(): string {
    for (let i = 1; i < 10000; i++) {
      const id = `ct-${i}`;
      if (!this.config.customThemes.some((t) => t.id === id) && !findPreset(id)) return id;
    }
    return `ct-${Date.now().toString(36)}`;
  }

  themeOf(id: string | null): CustomTheme | undefined {
    return id ? this.config.customThemes.find((t) => t.id === id) : undefined;
  }

  /** 当前方案（预设或自定义）；null = 内置主题 */
  schemeOf(id: string | null): ThemeScheme | undefined {
    return findScheme(id, this.config.customThemes);
  }

  private bump() {
    this.version++;
    this.bus.emit({ type: "preferencesChanged", config: this.snapshot() });
    this.listeners.forEach((fn) => fn());
  }

  /** 深拷贝快照（事件载荷与持久化共用，杜绝外部改写内部状态） */
  snapshot(): PreferencesConfig {
    return {
      ...this.config,
      accent: { ...this.config.accent },
      customThemes: this.config.customThemes.map((t) => ({ ...t, tokens: { ...t.tokens } })),
      // 插件配置进领域时已校验为可往返 JSON 的值，序列化克隆即可
      plugins: JSON.parse(JSON.stringify(this.config.plugins)) as PluginSettings,
    };
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getVersion = (): number => this.version;
}
