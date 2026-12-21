// ESLint：按 eslint-plugin-obsidianmd 文档“Plugins written in JavaScript”的基础写法。
// 源码都是 TypeScript，带类型的检查用 tsconfig.json；只剩两份素材数据还是 .js（src/draw/proto/assets.js 手工维护、asset-shapes.js 由 tools/make-asset-shapes.mjs 生成，
// 生成脚本用 Node 直接读 assets.js），它们只跑推荐规则（不加 parserOptions）。
// tools/ 与 test/ 是在 Node 里跑的构建脚本和纯 Node 检查，不进插件包，不适用 Obsidian 插件规则，同样忽略。
//
// 与 community.obsidian.md 官方预检对齐（2026-12-04 预检报了 7 个 Error，本地却是 0）：
// - 预检的结果与“eslint-plugin-obsidianmd 0.4.2 + TypeScript 6”逐条一致。0.5 起 no-static-styles-assignment 不再管清空（el.style.height = ''），
//   预检仍按 0.4.2 报 Error；下面的 no-restricted-syntax 把 0.4.2 那几种写法补回来（写死的值、清空都算），比两边都严。
// - TypeScript 6 的 compilerOptions.types 默认是 []，不再自动带上 @types/node：`import type … from 'child_process'`、`process` 都成了 any，
//   预检因此在 src/ai/acp.ts 报一串 no-unsafe-*。tsconfig.json 写明 "types": []，本地 typecheck 与 lint 看到的类型与预检相同。
// - npm run lint 带 --max-warnings 0，警告也让 npm run check 失败。
import {defineConfig, globalIgnores} from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';

const STYLE_MSG = '不在元素上写死样式（官方预检按 eslint-plugin-obsidianmd 0.4.2 的 no-static-styles-assignment 报 Error，清空也算）：用 CSS 类；清空写 style.removeProperty(…)；算出来的值照常赋值或用 setCssProps';

export default defineConfig([
  globalIgnores(['node_modules', 'dist', 'dev', 'sandbox-vault', 'tools', 'test', 'docs', 'mcp', 'src/draw/proto/vendor', 'theme']),
  ...obsidianmd.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {parserOptions: {projectService: true, tsconfigRootDir: import.meta.dirname}},
    rules: {
      'no-restricted-syntax': ['error',
        // el.style.color = 'red' / el.style.height = '' / el.style.height = `…`（不带表达式）
        {selector: "AssignmentExpression[left.type='MemberExpression'][left.object.type='MemberExpression'][left.object.property.name='style'][right.type='Literal']", message: STYLE_MSG},
        {selector: "AssignmentExpression[left.type='MemberExpression'][left.object.type='MemberExpression'][left.object.property.name='style'][right.type='TemplateLiteral'][right.expressions.length=0]", message: STYLE_MSG},
        // el.style.setProperty('color', 'red')（0.4.2 连自定义属性也报）
        {selector: "CallExpression[callee.property.name='setProperty'][callee.object.property.name='style'][arguments.1.type='Literal']", message: STYLE_MSG},
        // el.setAttribute('style', '…')
        {selector: "CallExpression[callee.property.name='setAttribute'][arguments.0.value='style'][arguments.1.type='Literal']", message: STYLE_MSG},
        // el.setCssProps({'color': …}) / el.setCssStyles({'color': …})：键写成字符串、又不是 --自定义属性
        {selector: "CallExpression[callee.property.name=/^setCss(Props|Styles)$/] > ObjectExpression > Property[key.type='Literal']:not([key.value=/^--/])", message: STYLE_MSG},
      ],
    },
  },
  {
    // Obsidian 自带设置页里潮线的那一块（src/settings.ts）只放三样，照旧用 display() 画：改成 getSettingDefinitions() 的声明式写法后由 Obsidian 来画，
    // 界面与行为都会变（那几行进设置搜索、按钮与下拉框换成框架的画法，display() 不再被调用），超出“行为不变”的范围，所以只对这一个文件关掉这条建议。
    // 官方预检不读本文件，仍会对 src/settings.ts 报这条 Warning（已知、接受）
    files: ['src/settings.ts'],
    rules: {'obsidianmd/settings-tab/prefer-setting-definitions': 'off'},
  },
]);
