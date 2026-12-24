// VS Code 扩展入口：初始化本地存储并注册侧边栏视图及快捷命令
import * as vscode from 'vscode'
import { SidebarProvider } from './sidebarProvider.js'
import { ReaderStorage } from './storage.js'

/** 扩展激活生命周期函数 */
export function activate(context: vscode.ExtensionContext): void {
  const storage = new ReaderStorage(context.globalStorageUri.fsPath)
  const sidebarProvider = new SidebarProvider(context.extensionUri, storage)

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(SidebarProvider.viewType, sidebarProvider, {
      webviewOptions: {
        // 切换其他侧边栏时保留阅读位置与搜索状态
        retainContextWhenHidden: true,
      },
    }),
    vscode.commands.registerCommand('rangWoKanKan.focus', async () => {
      await vscode.commands.executeCommand('workbench.view.extension.rangWoKanKan')
    }),
    vscode.commands.registerCommand('rangWoKanKan.importLocal', async () => {
      await sidebarProvider.triggerImportLocal()
    }),
  )
}

/** 扩展停用清理钩子 */
export function deactivate(): void {
  // 所有状态已在变更时实时落盘，无需额外清理
}
