# 让我看看（Mac 独立小说阅读器）

基于 **Vue 3 + TypeScript + Tailwind CSS + Rust（Tauri v2）+ SQLite** 构建的轻量级 macOS 独立小说阅读器，支持 GitHub Releases 应用内自动更新。

## 首次安装（Mac 免公证）

前往 [Releases 页面](https://github.com/meitiankanpian/rang-wo-kan-kan/releases) 下载对应芯片的 `.dmg` 安装包（M 系列选 `aarch64`，Intel 选 `x64`），拖入「应用程序」后，如遇 macOS 提示“无法验证开发者/已损坏”，在终端执行一次：

```bash
xattr -cr /Applications/让我看看.app
```

## 本地开发

```bash
nvm use 22
npm install
npm run tauri dev
```

## 发新版本 & 触发客户端热更新

1. 修改以下 3 处的版本号为一致（例如 `1.1.1`）：
   - `package.json`
   - `src-tauri/tauri.conf.json`
   - `src-tauri/Cargo.toml`
2. 提交代码并推送版本标签：
   ```bash
   git add .
   git commit -m "release: v1.1.1"
   git tag v1.1.1
   git push origin main --tags
   ```
3. GitHub Actions 会自动编译 Apple Silicon + Intel 双版本、自动签名并发布 Release（含 `latest.json`），所有已安装旧版本的客户端打开后将自动弹窗一键更新重启！
