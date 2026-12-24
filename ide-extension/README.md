# 让我看看 · IDE 侧边栏小说阅读器

基于「让我看看」打造的 VS Code 系通用侧边栏阅读插件，兼容 **VS Code / Cursor / Antigravity / Windsurf**。

## 核心功能

- **侧边栏管理 + 主编辑区沉浸阅读**：在左侧边栏浏览书架、搜书与管理书源；点击书籍后在 IDE 主编辑区以独立标签页打开阅读，默认跟随当前编辑器配色，支持宣纸/纯白/护眼/暗夜主题、正文居中宽度/字号/行距/段距/字体调节、左侧目录抽屉与 `←` / `→` / `Space` / `Esc` 快捷键。
- **本地书籍导入**：支持 `TXT` / `EPUB` / `MD`，自动识别 UTF-8 / UTF-16 / GB18030 编码并智能分章，阅读进度与滚动位置自动持久化。
- **在线搜书与书源兼容**：内置书旗（推荐 / 搜索 / 免费章节，VIP 章节支持跳转官方页）、中文维基文库、古登堡计划，同时支持导入导出原项目 `BookSource` JSON 及 Legado（阅读）书源。

## 本地开发与打包

```bash
nvm use 22
cd ide-extension
npm install
npm run typecheck
npm test
npm run package
```

打包完成后会在当前目录生成 `.vsix` 安装包，在 VS Code / Cursor / Antigravity 中打开扩展面板 → `...` → **从 VSIX 安装（Install from VSIX...）** 即可使用；开发调试时可直接用 VS Code 打开 `ide-extension` 目录按 `F5` 启动 Extension Development Host。
