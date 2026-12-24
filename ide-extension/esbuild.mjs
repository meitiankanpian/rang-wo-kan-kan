// esbuild 打包脚本：同时构建 VS Code 扩展宿主代码与侧边栏 Webview 前端资源
import * as esbuild from 'esbuild'
import { copyFileSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'

const watch = process.argv.includes('--watch')

// 扩展宿主打包配置（CommonJS，排除 vscode 内置模块）
const extensionConfig = {
  entryPoints: ['src/extension.ts'],
  bundle: true,
  outfile: 'dist/extension.js',
  external: ['vscode'],
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  minify: !watch,
  sourcemap: true,
  logLevel: 'info',
}

// 侧边栏 Webview 脚本打包配置（浏览器 IIFE）
const webviewConfig = {
  entryPoints: ['src/webview/main.ts'],
  bundle: true,
  outfile: 'dist/webview.js',
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  minify: !watch,
  sourcemap: true,
  logLevel: 'info',
}

// 同步复制 Webview 样式文件到 dist 目录
function copyStyles() {
  mkdirSync(resolve('dist'), { recursive: true })
  copyFileSync(resolve('src/webview/styles.css'), resolve('dist/webview.css'))
}

async function run() {
  copyStyles()
  if (watch) {
    const [extCtx, webCtx] = await Promise.all([
      esbuild.context(extensionConfig),
      esbuild.context(webviewConfig),
    ])
    await Promise.all([extCtx.watch(), webCtx.watch()])
    console.log('[ide-extension] watching for changes...')
    return
  }
  await Promise.all([
    esbuild.build(extensionConfig),
    esbuild.build(webviewConfig),
  ])
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
