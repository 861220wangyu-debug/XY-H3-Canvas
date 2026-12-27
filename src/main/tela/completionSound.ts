import fs from 'node:fs'
import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { app, shell } from 'electron'

let activeChild: ChildProcess | null = null
let lastPlayedAt = 0

/** 找到随包/仓库携带的 3 段提示音；打包后 app.asar 里的文件先解到用户目录给 PowerShell 播 */
function resolveChimeWav(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'video_done.wav'),
    path.join(app.getAppPath(), 'resources', 'video_done.wav'),
    path.join(process.cwd(), 'resources', 'video_done.wav')
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    try {
      if (!fs.statSync(candidate).isFile()) continue
      if (!candidate.includes('.asar')) return candidate
      const target = path.join(app.getPath('userData'), 'video_done.wav')
      fs.copyFileSync(candidate, target)
      return target
    } catch {
      /* 尝试下一个位置 */
    }
  }
  return ''
}

/**
 * 任务完成提示音：沿用 Studio 的 `video_done.wav` 三连音。
 * 直连后端不再启动 Studio，所以由画布主进程在任务成功时自己播放；不阻塞任务收尾。
 */
export function playCompletionSound(): void {
  if (process.platform !== 'win32') {
    try {
      shell.beep()
    } catch {
      /* 平台不支持时静默忽略 */
    }
    return
  }
  const now = Date.now()
  if (now - lastPlayedAt < 800) return
  lastPlayedAt = now
  const wav = resolveChimeWav()
  const script = wav
    ? `Add-Type -AssemblyName System; $p = New-Object System.Media.SoundPlayer '${wav.replace(/'/g, "''")}'; $p.PlaySync()`
    : '[Console]::Beep(523,200); Start-Sleep -Milliseconds 50; [Console]::Beep(659,200); Start-Sleep -Milliseconds 50; [Console]::Beep(784,380)'
  try {
    if (activeChild && !activeChild.killed) activeChild.kill()
    activeChild = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true,
      stdio: 'ignore'
    })
    activeChild.on('exit', () => {
      activeChild = null
    })
    activeChild.on('error', () => {
      activeChild = null
      try {
        shell.beep()
      } catch {
        /* ignore */
      }
    })
  } catch {
    try {
      shell.beep()
    } catch {
      /* ignore */
    }
  }
}