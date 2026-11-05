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
);
