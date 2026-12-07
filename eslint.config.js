// ESLint flat config：TypeScript + React Hooks 静态审查（CI 门禁之一，配合 tsc）
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

// 写盘动作：UI 只能发命令给 application 层（notes.* / assets.* / files.*），不得自己调后端。
// 例外：saveTextFile / saveBinaryFile 是「导出到用户选的路径」（系统保存对话框），不写 vault、
// 不产生业务事实，归平台壳（M1 的 platform.*），不在本闸门管辖内。
const BACKEND_WRITES = [
  "writeNote",
  "createNote",
  "createFolder",
  "renamePath",
  "movePath",
  "deletePath",
  "saveScene",
  "saveAsset",
  "importFile",
  "createCanvas",
];

export default tseslint.config(
  { ignores: ["dist/", "src-tauri/target/", "src-tauri/gen/", "devvault/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // 空 catch 是本项目既定风格（错误就地吞掉的地方都有注释说明去处）
      "no-empty": ["error", { allowEmptyCatch: true }],
      // 存量架构风格降为警告，不挡门禁；新增同款代码会在 PR 上显示黄标
      "@typescript-eslint/no-explicit-any": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/purity": "warn",
      "react-hooks/immutability": "warn",
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/exhaustive-deps": "warn",
      // 接口实现中占位参数用下划线前缀豁免
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
  // 架构闸门（AGENTS.md 第 3/9 条 · docs/plugin-architecture.md D4）：
  // UI 不得直写磁盘，也不得自己发业务事件——写盘与广播只允许出现在 application 层。
  // 故意塞一行违规代码时 npm run lint 必须报错，否则这条闸门等于没装。
  {
    files: ["src/components/**/*.{ts,tsx}", "src/outline/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...BACKEND_WRITES.map((m) => ({
          selector: `MemberExpression[object.name='backend'][property.name='${m}']`,
          message: `写盘只能走 application 层（notes.* / assets.* / files.*），见 AGENTS.md 第 9 条`,
        })),
        {
          selector: "CallExpression[callee.property.name='emit']",
          message: "UI 不发业务事件，由 application 层发，见 AGENTS.md 第 3 条",
        },
      ],
    },
  },
  // ── 分层闸门（AGENTS.md「分层现状」· docs/plugin-architecture.md D3）────────────────────
  // 用 ESLint 内置 no-restricted-imports 的 gitignore 式分组（零新依赖，作用等价于
  // import/no-restricted-paths）。allowTypeImports：类型在编译后不存在，不构成依赖。
  // 四条方向：内核不认识插件与界面 / 插件只认桥接层 / 领域层无 IO / 界面不直接依赖应用层。
  // 故意塞一行违规 import 时 npm run lint 必须报错，否则这组闸门等于没装。

  // 1) 内核不 import 插件，也不 import 界面：依赖方向只能 界面 → 内核 → 领域。
  {
    files: ["src/kernel/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex:
                "(^|/)(plugins|components|updater)(/|$)|(^|/)outline/home(/|$)|(^|/)i18n(\\.|$)|(^|/)(App|main)$|\\.css$",
              message: "内核不 import 插件或界面：依赖方向只能 界面 → 内核（AGENTS.md 分层现状 / D3）",
            },
          ],
        },
      ],
    },
  },
  // 2) 插件只认桥接层：允许的 import 只有 kernel/api（任意层数的 ../ 回到内核）、react、第三方包（裸包名）
  //    和自己目录内的文件（./…）。零 IO：读写一律经 ctx；其余相对路径（../x、../../x）一律视为越界。
  //    这里用正则做白名单——gitignore 式分组对以 ../ 开头的相对路径不可靠（实测 !**/kernel/api 放行不了 ../../kernel/api）。
  {
    files: ["src/plugins/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^(?!react(/|$)|[A-Za-z@]|\\./|\\.\\.(/\\.\\.)*/kernel/api$)",
              message:
                "插件只能 import 桥接层 kernel/api、react、第三方包和自己目录内的文件（零 IO，plugin-architecture D3）",
            },
          ],
        },
      ],
    },
  },
  // 3) 领域层无 IO：不 import backend / application / kernel / 界面；需要外部数据由调用方注入。
  {
    files: ["src/domain/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "**/backend",
                "**/backend/**",
                "**/application",
                "**/application/**",
                "**/kernel",
                "**/kernel/**",
                "**/components",
                "**/components/**",
                "**/outline",
                "**/outline/**",
                "**/plugins",
                "**/plugins/**",
                "**/updater",
                "**/updater/**",
                "**/i18n",
                "**/i18n.*",
                "**/App",
                "**/main",
              ],
              allowTypeImports: true,
              message: "领域层无 IO、不依赖外层：需要外部数据由调用方注入（AGENTS.md 分层现状）",
            },
          ],
        },
      ],
    },
  },
  // 4) 界面不 import 插件（插件入口经内核注册表渲染），也不直接值导入应用层（服务经内核 useDomain() 取）。
  //    voice-service 是存量偏差：语音块的录音编排还长在组件里，等它搬成 voice 插件时收口，不在这次扩大改动面。
  {
    files: ["src/components/**/*.{ts,tsx}", "src/outline/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["**/plugins", "**/plugins/**"],
              message: "界面不 import 插件：插件入口经内核注册表渲染（plugin-architecture D3 / D5）",
            },
            {
              regex: "application\\/(?!voice-service$)",
              allowTypeImports: true,
              message: "界面不直接值导入应用层：服务经内核 useDomain() 取（AGENTS.md 待办：机器闸门）",
            },
          ],
        },
      ],
    },
  },
);
