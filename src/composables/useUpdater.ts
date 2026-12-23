import { ref } from 'vue'
import { getVersion } from '@tauri-apps/api/app'
import { check, type Update } from '@tauri-apps/plugin-updater'
import { relaunch } from '@tauri-apps/plugin-process'

const GITHUB_RELEASES_URL = 'https://github.com/meitiankanpian/rang-wo-kan-kan/releases/latest'
const GITHUB_API_LATEST = 'https://api.github.com/repos/meitiankanpian/rang-wo-kan-kan/releases/latest'

const isMobileDevice = () => /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(Number)
  const pb = b.replace(/^v/, '').split('.').map(Number)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const na = pa[i] || 0
    const nb = pb[i] || 0
    if (na !== nb) return na - nb
  }
  return 0
}

export interface AvailableRelease {
  version: string
  body?: string
  nativeUpdate?: Update
  downloadUrl?: string
}

const currentVersion = ref('1.2.0')
const checking = ref(false)
const availableUpdate = ref<AvailableRelease | null>(null)
const dismissed = ref(false)
const downloading = ref(false)
const downloadProgress = ref(0)
const statusText = ref('')

let versionLoaded = false

export function useUpdater() {
  async function loadVersion() {
    if (versionLoaded) return
    try {
      currentVersion.value = await getVersion()
      versionLoaded = true
    } catch {
      // Fallback when running in pure browser dev
    }
  }

  async function checkForUpdates(silent = false): Promise<{ hasUpdate: boolean; message: string }> {
    await loadVersion()
    if (checking.value || downloading.value) {
      return { hasUpdate: Boolean(availableUpdate.value), message: '正在处理更新中...' }
    }
    checking.value = true
    statusText.value = '正在检查 GitHub 最新版本...'
    try {
      if (isMobileDevice()) {
        const resp = await fetch(GITHUB_API_LATEST)
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        const data = await resp.json()
        const latestVer = String(data.tag_name || '').replace(/^v/, '')
        if (latestVer && compareSemver(latestVer, currentVersion.value) > 0) {
          const apkAsset = (data.assets || []).find((a: any) => String(a.name).endsWith('.apk'))
          availableUpdate.value = {
            version: latestVer,
            body: data.body || '',
            downloadUrl: apkAsset?.browser_download_url || GITHUB_RELEASES_URL,
          }
          dismissed.value = false
          statusText.value = `发现新版本 v${latestVer}`
          return { hasUpdate: true, message: `发现新版本 v${latestVer}！` }
        }
        availableUpdate.value = null
        statusText.value = `当前 v${currentVersion.value} 已是最新版本`
        return { hasUpdate: false, message: `当前 v${currentVersion.value} 已是最新版本` }
      }

      const update = await check()
      if (update) {
        availableUpdate.value = {
          version: update.version,
          body: update.body,
          nativeUpdate: update,
        }
        dismissed.value = false
        statusText.value = `发现新版本 v${update.version}`
        return { hasUpdate: true, message: `发现新版本 v${update.version}！` }
      }
      availableUpdate.value = null
      statusText.value = `当前 v${currentVersion.value} 已是最新版本`
      return { hasUpdate: false, message: `当前 v${currentVersion.value} 已是最新版本` }
    } catch (err: any) {
      const msg = silent ? '' : `检查更新失败（请确认网络或 GitHub 已发布 Release）：${err?.message || err}`
      statusText.value = silent ? '' : '检查更新失败'
      return { hasUpdate: false, message: msg }
    } finally {
      checking.value = false
    }
  }

  async function installUpdateAndRelaunch(onError?: (msg: string) => void) {
    const update = availableUpdate.value
    if (!update || downloading.value) return

    // Mobile APK download redirect
    if (!update.nativeUpdate) {
      window.open(update.downloadUrl || GITHUB_RELEASES_URL, '_blank', 'noopener,noreferrer')
      return
    }

    downloading.value = true
    downloadProgress.value = 0
    statusText.value = `正在下载 v${update.version}...`

    let downloaded = 0
    let total = 0

    try {
      await update.nativeUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          total = event.data.contentLength || 0
        } else if (event.event === 'Progress') {
          downloaded += event.data.chunkLength
          if (total > 0) {
            downloadProgress.value = Math.min(100, Math.round((downloaded / total) * 100))
          }
        } else if (event.event === 'Finished') {
          downloadProgress.value = 100
          statusText.value = '安装完成，正在重启应用...'
        }
      })
      await relaunch()
    } catch (err: any) {
      downloading.value = false
      const msg = `自动更新失败：${err?.message || err}`
      statusText.value = msg
      onError?.(msg)
    }
  }

  function dismissBanner() {
    dismissed.value = true
  }

  return {
    currentVersion,
    checking,
    availableUpdate,
    dismissed,
    downloading,
    downloadProgress,
    statusText,
    loadVersion,
    checkForUpdates,
    installUpdateAndRelaunch,
    dismissBanner,
  }
}
