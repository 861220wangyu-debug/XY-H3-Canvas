import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Button, Field, Input, Tag } from '../components/ui'
import { Icon } from '../components/Icon'
import { useApp } from '../lib/store'
import { getCachedScan, loadScan, primeScan } from '../lib/telaModels'
import type {
  EngineCheckResult,
  EngineProgress,
  TelaDownloadProgress,
  TelaFastDownloadState,
  TelaModelEntry,
  TelaScan,
  TelaTaskState,
  TelaUpdateStatus
} from '@shared/tela'

const CATEGORY_LABEL: Record<string, string> = {
  diffusion_models: '主模型（DiT）',
  text_encoders: '文本编码器',
  vae: 'VAE',
  loras: 'LoRA',
  refmods: '参考模块'
}

const fmtBytes = (n: number): string => {
  if (!n) return '0 B'
  const gb = n / 1024 ** 3
  if (gb >= 1) return `${gb.toFixed(2)} GB`
  return `${(n / 1024 ** 2).toFixed(1)} MB`
}

const fmtSpeed = (bps: number): string => {
  if (bps <= 0) return '—'
  return bps >= 1024 ** 2 ? `${(bps / 1024 ** 2).toFixed(1)} MB/s` : `${(bps / 1024).toFixed(0)} KB/s`
}

const fmtEta = (sec: number): string => {
  if (!Number.isFinite(sec) || sec < 0) return '估算中'
  const s = Math.round(sec)
  if (s < 60) return `${s} 秒`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟`
  return `${Math.floor(m / 60)} 小时 ${m % 60} 分`
}

/** 启动时只探测一次模型清单；与画布的参数面板共用同一份缓存（见 lib/telaModels） */
export const primeModelScan = primeScan

/** 下载状态轮询的唤醒口：只有点了下载/取消才需要重新探测，平时不主动轮询 */
const dlBus = new EventTarget()
const pokeDownload = (): void => {
  dlBus.dispatchEvent(new Event('poke'))
}

/** 设置页 · 模型管家：Tela 官方模型清单 + 下载 + 一键配齐 */
export function ModelsTab(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const [scan, setScan] = useState<TelaScan | null>(getCachedScan())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [precision, setPrecision] = useState<'auto' | 'int4' | 'nvfp4' | 'int8'>('auto')
  const [playstyles, setPlaystyles] = useState<string[]>(['video', 'swap'])
  /** 当前在下载的项名：只在切换项时更新一次，避免进度刷新带着整张清单重渲染 */
  const [dlItem, setDlItem] = useState('')
  const [dlReady, setDlReady] = useState(true)
  const [loading, setLoading] = useState(false)

  const load = async (force = false): Promise<void> => {
    setLoading(true)
    try {
      const s = await loadScan(force)
      if (s) setScan(s)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    // 启动时已探测过一次；只有那时失败了（没有缓存）才补扫一次，其余情况等用户点「刷新清单」
    if (!getCachedScan()) void load()
  }, [])

  const groups = useMemo(() => {
    const map = new Map<string, TelaModelEntry[]>()
    for (const item of scan?.catalog ?? []) {
      const arr = map.get(item.category) ?? []
      arr.push(item)
      map.set(item.category, arr)
    }
    return [...map.entries()]
  }, [scan])

  const toggle = (id: string): void =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const download = async (): Promise<void> => {
    if (!selected.size) return toast('先勾选要下载的模型', 'warn')
    try {
      await window.api.tela.downloadModels([...selected])
      toast(`已提交 ${selected.size} 个模型下载任务（Tela 队列）`, 'ok')
      setSelected(new Set())
      pokeDownload()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const fastDownload = async (): Promise<void> => {
    if (!selected.size) return toast('先勾选要下载的模型', 'warn')
    try {
      const r = await window.api.tela.fastDownload({ ids: [...selected], modelsDir: scan?.models_dir })
      toast(`极速下载已启动：${r.total} 项（16 线程分段，不走 Tela 队列）`, 'ok')
      setSelected(new Set())
      pokeDownload()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const bundle = async (): Promise<void> => {
    try {
      const r = (await window.api.tela.downloadBundle({
        path: scan?.models_dir ?? '',
        precision,
        playstyles: playstyles as Array<'swap' | 'image' | 'video'>
      })) as { queued_models?: number; precision?: string }
      toast(`一键配齐：${r.precision ?? precision} · ${r.queued_models ?? 0} 项待下载`, 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  return (
    <div className="max-w-[900px] space-y-4">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-[14px] font-semibold">模型管家</div>
          <div className="mt-0.5 text-[11.5px] text-muted">
            Tela 原生下载是单连接（实测 0.85–6 MB/s）；「极速下载」走 16 线程分段直连官方源（实测 40+ MB/s），失败自动回落镜像，落到同一个模型目录，不占引擎队列。
          </div>
        </div>
        <div className="flex gap-2">
          <Button icon="refresh" loading={loading} onClick={() => void load(true)}>
            刷新清单
          </Button>
          <Button onClick={() => void download()} title="走 Tela 队列，下载期间引擎被占用">
            Tela 下载
          </Button>
          <Button
            variant="primary"
            icon="bolt"
            onClick={() => void fastDownload()}
            disabled={!dlReady}
            title={dlReady ? '16 线程分段下载' : '没找到 tools/downloader/downloader.exe'}
          >
            极速下载
          </Button>
        </div>
      </div>

      <div className="card p-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="模型目录" className="min-w-[320px] flex-1">
            <Input value={scan?.models_dir ?? ''} readOnly className="mono !text-[11px]" />
          </Field>
          <Field label="精度方案">
            <select
              className="h-8 rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
              value={precision}
              onChange={(e) => setPrecision(e.target.value as typeof precision)}
            >
              <option value="auto">auto（按显卡推荐）</option>
              <option value="int4">int4</option>
              <option value="nvfp4">nvfp4</option>
              <option value="int8">int8</option>
            </select>
          </Field>
          <div className="flex items-center gap-2 pb-1 text-[11.5px] text-white/55">
            {['video', 'image', 'swap'].map((p) => (
              <label key={p} className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={playstyles.includes(p)}
                  onChange={(e) =>
                    setPlaystyles((prev) => (e.target.checked ? [...prev, p] : prev.filter((x) => x !== p)))
                  }
                />
                {p}
              </label>
            ))}
          </div>
          <Button icon="bolt" onClick={() => void bundle()}>
            一键配齐
          </Button>
        </div>
        <div className="mt-2 flex flex-wrap gap-2 text-[10.5px] text-white/40">
          <Tag tone={scan?.exists ? 'ok' : 'err'}>{scan?.exists ? '目录可写' : '目录不存在'}</Tag>
          <Tag tone={scan?.core_ready ? 'ok' : 'default'}>{scan?.core_ready ? '核心依赖齐全' : '核心依赖缺失'}</Tag>
          <Tag>视频 {scan?.ready_for_video ? '可跑' : '缺模型'}</Tag>
          <Tag>生图 {scan?.ready_for_image ? '可跑' : '缺模型'}</Tag>
          <Tag>换人 {scan?.ready_for_swap ? '可跑' : '缺模型'}</Tag>
        </div>
        <DownloadStatusCard reload={load} onItem={setDlItem} onReady={setDlReady} />
      </div>

      {groups.map(([cat, items]) => (
        <div key={cat} className="card p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-[12.5px] font-medium">{CATEGORY_LABEL[cat] ?? cat}</div>
            <span className="text-[10.5px] text-white/35">
              {items.filter((i) => i.installed).length}/{items.length} 已安装
            </span>
          </div>
          <div className="space-y-1">
            {items.map((item) => (
              <label
                key={item.id}
                className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5 text-[11.5px]"
              >
                <input
                  type="checkbox"
                  disabled={item.installed}
                  checked={item.installed || selected.has(item.id)}
                  onChange={() => toggle(item.id)}
                />
                <span className="min-w-0 flex-1 truncate text-white/80">{String(item.name || item.filename || item.id)}</span>
                {item.badge ? <Tag tone="info">{String(item.badge)}</Tag> : null}
                <span className="w-[62px] shrink-0 text-right tabular-nums text-white/35">
                  {item.size_gb ? `${item.size_gb.toFixed(1)} GB` : '—'}
                </span>
                <span className="w-[82px] shrink-0 text-right">
                  {dlItem && dlItem === String(item.name || '') ? (
                    <span className="text-[#7c5cff]">下载中</span>
                  ) : item.installed ? (
                    <span className="text-[#4df2c8]">已安装</span>
                  ) : (
                    <span className="text-white/25">未下载</span>
                  )}
                </span>
              </label>
            ))}
          </div>
        </div>
      ))}

      {!scan && (
        <div className="rounded-xl border border-dashed border-white/8 px-4 py-10 text-center text-[12px] text-white/30">
          {loading ? '正在读取模型清单…' : '读取不到模型清单：确认 Tela 服务在线（设置 → Tela 后端 → 连接并保存）'}
        </div>
      )}
    </div>
  )
}

/** 模型下载进度区：自己轮询、自己重渲染，不再带着整张模型清单每 1.5 秒重排一次 */
function DownloadStatusCard({
  reload,
  onItem,
  onReady
}: {
  reload: () => Promise<void>
  onItem: (name: string) => void
  onReady: (ok: boolean) => void
}): JSX.Element {
  const toast = useApp((s) => s.toast)
  const [task, setTask] = useState<TelaTaskState | null>(null)
  const [dl, setDl] = useState<TelaDownloadProgress | null>(null)
  const [fast, setFast] = useState<TelaFastDownloadState | null>(null)

  useEffect(() => {
    let stop = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let awake = false
    // IPC 每次都是新对象，内容没变直接跳过 setState，省掉无意义的重渲染
    const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

    const tick = async (): Promise<void> => {
      const [t, d, f] = await Promise.all([
        window.api.tela.task().catch(() => null),
        window.api.tela.downloadProgress().catch(() => null),
        window.api.tela.fastDownloadState().catch(() => null)
      ])
      if (stop) return
      setTask((prev) => (same(prev, t) ? prev : (t as TelaTaskState | null)))
      setDl((prev) => (same(prev, d) ? prev : (d as TelaDownloadProgress | null)))
      setFast((prev) => (same(prev, f) ? prev : (f as TelaFastDownloadState | null)))
      const ff = f as TelaFastDownloadState | null
      const dd = d as TelaDownloadProgress | null
      onReady(ff?.aria2 !== false)
      onItem(dd?.active ? dd.itemName ?? '' : '')
      const busy = Boolean((t as TelaTaskState | null)?.running) || Boolean(ff?.active)
      // 没有下载/任务在跑就彻底停掉轮询；有下载时按 1.5 秒跟进度
      if (!busy) {
        awake = false
        return
      }
      timer = setTimeout(() => void tick(), 1500)
    }
    /** 有下载动作时才重新开始探测（点下载、取消下载，或进页面时发现还在下载） */
    const wake = (): void => {
      if (stop || awake) return
      awake = true
      if (timer) clearTimeout(timer)
      void tick()
    }
    awake = true
    void tick()
    dlBus.addEventListener('poke', wake)
    return () => {
      stop = true
      if (timer) clearTimeout(timer)
      dlBus.removeEventListener('poke', wake)
    }
  }, [])

  const cancelTask = async (): Promise<void> => {
    const r = await window.api.tela
      .taskCancel()
      .catch((e: unknown) => ({ ok: false, message: e instanceof Error ? e.message : String(e) }))
    toast(r.ok ? '已中止当前任务' : `取消失败：${r.message ?? '未知原因'}`, r.ok ? 'ok' : 'error')
    pokeDownload()
    void reload()
  }

  if (fast?.active) {
    return (
      <div className="mt-3 rounded-xl bg-[#4df2c8]/10 px-3 py-2.5">
        <div className="flex items-center gap-2 text-[11.5px] text-white/75">
          <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#4df2c8]" />
          <span className="min-w-0 flex-1 truncate">极速下载 · {fast.itemName || '准备中'}</span>
          <span className="shrink-0 tabular-nums text-white/60">
            {fast.index}/{fast.total} · {fast.percent.toFixed(1)}%
          </span>
        </div>
        <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
          <div
            className="h-full rounded-full bg-gradient-to-r from-[#4df2c8] to-[#7c5cff] transition-[width] duration-500"
            style={{ width: `${Math.max(0.6, fast.percent)}%` }}
          />
        </div>
        <div className="mt-1.5 flex items-center justify-between text-[10.5px] text-white/45">
          <span className="tabular-nums">
            {fmtBytes(fast.bytesDone)} / {fmtBytes(fast.bytesTotal)}
          </span>
          <span className="tabular-nums">
            {fmtSpeed(fast.speedBps)} · 剩余 {fmtEta(fast.etaSec)}
          </span>
        </div>
        <div className="mt-1 flex items-center justify-between text-[10.5px] text-white/35">
          <span>{fast.message}</span>
          <button
            className="text-rose-300 hover:text-rose-200"
            onClick={() => {
              pokeDownload()
              void window.api.tela.fastDownloadCancel().then(() => void reload())
            }}
          >
            取消
          </button>
        </div>
      </div>
    )
  }

  return (
    <>
      {fast && fast.status !== 'idle' ? (
        <div
          className={
            fast.status === 'done'
              ? 'mt-3 rounded-lg bg-[#4df2c8]/10 px-3 py-2 text-[11px] text-[#4df2c8]'
              : 'mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300'
          }
        >
          {fast.message}（记得点一次「刷新清单」让 Tela 重新扫描）
        </div>
      ) : null}
      {task?.running ? (
        <div className="mt-3 rounded-xl bg-[#7c5cff]/10 px-3 py-2.5">
          <div className="flex items-center gap-2 text-[11.5px] text-white/75">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-[#7c5cff]" />
            <span className="min-w-0 flex-1 truncate">{task.title}</span>
            {dl?.active ? (
              <span className="shrink-0 tabular-nums text-white/60">
                {dl.itemTotal > 0 ? `${dl.itemIndex}/${dl.itemTotal} · ` : ''}
                {dl.overallPercent.toFixed(1)}%
              </span>
            ) : null}
          </div>

          {dl?.active ? (
            <>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className={
                    dl.stalled
                      ? 'h-full rounded-full bg-rose-400/80 transition-[width] duration-700'
                      : 'h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#4df2c8] transition-[width] duration-700'
                  }
                  style={{ width: `${Math.max(0.6, dl.overallPercent)}%` }}
                />
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-3 text-[10.5px] text-white/45">
                <span className="min-w-0 flex-1 truncate">{dl.itemName ?? '准备中…'}</span>
                <span className="shrink-0 tabular-nums">
                  {fmtBytes(dl.bytesDone)} / {fmtBytes(dl.bytesTotal)} · {fmtSpeed(dl.speedBps)} · 剩余{' '}
                  {fmtEta(dl.etaSec)}
                </span>
              </div>
              <div className="mt-1 flex items-center justify-between gap-3 text-[10.5px] text-white/35">
                <span className={`min-w-0 flex-1 truncate ${dl.stalled ? 'text-rose-300' : ''}`}>
                  {dl.message || '正在下载'}
                </span>
                <button
                  className="shrink-0 text-rose-300 hover:text-rose-200"
                  title="会中止 Tela 当前整个任务（下载期间生成任务本来就在排队）"
                  onClick={() => void cancelTask()}
                >
                  取消下载
                </button>
              </div>
            </>
          ) : (
            <div className="mt-1 flex items-center justify-between gap-3 text-[10.5px] text-white/45">
              <span className="min-w-0 flex-1 truncate">{task.progress_text || '正在准备…'}</span>
              <button
                className="shrink-0 text-rose-300 hover:text-rose-200"
                title="Tela 只提供全局取消，会中止当前这个任务"
                onClick={() => void cancelTask()}
              >
                中止任务
              </button>
            </div>
          )}

          {task.last_error ? <div className="mt-1 text-[10.5px] text-rose-300">{task.last_error}</div> : null}
        </div>
      ) : null}
      {!task?.running && dl?.lastResult ? (
        <div
          className={
            dl.lastResult.ok
              ? 'mt-3 rounded-lg bg-[#4df2c8]/10 px-3 py-2 text-[11px] text-[#4df2c8]'
              : 'mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300'
          }
        >
          {dl.lastResult.ok ? '✓ 上次下载完成' : '✕ 上次下载没有完成'} · {dl.lastResult.message}
        </div>
      ) : null}
    </>
  )
}

/** Tela 日志流订阅（画布悬浮窗与设置页共用）：历史 + 实时，自动滚底 */
const LOG_VIEW = 300
const ANSI_16 = [
  '#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'
]
function ansi256ToCss(n: number): string {
  if (n < 16) return ANSI_16[Math.max(0, n)]
  if (n >= 232) {
    const v = 8 + (n - 232) * 10
    return `rgb(${v},${v},${v})`
  }
  const i = n - 16
  const r = Math.floor(i / 36)
  const g = Math.floor((i % 36) / 6)
  const b = i % 6
  const v = (x: number): number => (x ? 55 + x * 40 : 0)
  return `rgb(${v(r)},${v(g)},${v(b)})`
}
/** 把 Tela HUD 的 ANSI 真彩半块字符画转成 HTML（日志面板顶部固定区域渲染） */
function ansiToHtml(raw: string): string {
  const s = String(raw ?? '').replace(/\x1b\[[0-9;?]*[A-Za-ln-z]/g, '')
  const re = /\x1b\[([0-9;]*)m/g
  let out = ''
  let last = 0
  let fg = ''
  let bg = ''
  let bold = false
  let dim = false
  const esc = (t: string): string => t.replace(/[&<>]/g, (c) => (c === '&' ? '&amp;' : c === '<' ? '&lt;' : '&gt;'))
  const emit = (text: string): void => {
    if (!text) return
    const styles: string[] = []
    if (fg) styles.push(`color:${fg}`)
    if (bg) styles.push(`background:${bg}`)
    if (bold) styles.push('font-weight:700')
    if (dim) styles.push('opacity:0.72')
    out += styles.length ? `<span style="${styles.join(';')}">${esc(text)}</span>` : esc(text)
  }
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    if (m.index > last) emit(s.slice(last, m.index))
    last = re.lastIndex
    const parts = (m[1] === '' ? ['0'] : m[1].split(';')).map((x) => parseInt(x || '0', 10))
    for (let i = 0; i < parts.length; i += 1) {
      const c = parts[i]
      if (c === 0) {
        fg = ''
        bg = ''
        bold = false
        dim = false
      } else if (c === 1) bold = true
      else if (c === 2) dim = true
      else if (c === 22) {
        bold = false
        dim = false
      } else if (c === 39) fg = ''
      else if (c === 49) bg = ''
      else if (c >= 30 && c <= 37) fg = ANSI_16[c - 30]
      else if (c >= 90 && c <= 97) fg = ANSI_16[c - 90 + 8]
      else if (c >= 40 && c <= 47) bg = ANSI_16[c - 40]
      else if (c >= 100 && c <= 107) bg = ANSI_16[c - 100 + 8]
      else if (c === 38 && parts[i + 1] === 2 && i + 4 < parts.length) {
        fg = `rgb(${parts[i + 2]},${parts[i + 3]},${parts[i + 4]})`
        i += 4
      } else if (c === 48 && parts[i + 1] === 2 && i + 4 < parts.length) {
        bg = `rgb(${parts[i + 2]},${parts[i + 3]},${parts[i + 4]})`
        i += 4
      } else if (c === 38 && parts[i + 1] === 5 && i + 2 < parts.length) {
        fg = ansi256ToCss(parts[i + 2])
        i += 2
      } else if (c === 48 && parts[i + 1] === 5 && i + 2 < parts.length) {
        bg = ansi256ToCss(parts[i + 2])
        i += 2
      }
    }
  }
  if (last < s.length) emit(s.slice(last))
  return out
}

/** 日志面板顶部固定显示的字符进度条（只显示状态/进度行，不再重复渲染字符画预览） */
function HudCharBar({ lines }: { lines: string[] }): JSX.Element | null {
  if (!lines.length) return null
  return (
    <pre
      className="scroll-area max-h-[190px] shrink-0 overflow-auto border-b border-white/8 bg-[#050811] px-3 py-2 font-mono text-[9px] leading-none text-white/85"
      dangerouslySetInnerHTML={{ __html: ansiToHtml(lines.join('\n')) }}
    />
  )
}

export function useTelaLogStream(active: boolean): {
  lines: string[]
  hudLines: string[]
  full: { lines: string[]; log_file?: string } | null
  clear: () => void
  boxRef: React.RefObject<HTMLDivElement>
} {
  const [lines, setLines] = useState<string[]>([])
  const [hudLines, setHudLines] = useState<string[]>([])
  const [full, setFull] = useState<{ lines: string[]; log_file?: string } | null>(null)
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!active) return
    let off: (() => void) | null = null
    let offHud: (() => void) | null = null
    let flushT: ReturnType<typeof setTimeout> | null = null
    let hudT: ReturnType<typeof setTimeout> | null = null
    let pendingHud: string[] = []
    const buf: string[] = []
    // 引擎日志一秒几十行，逐行 setState 会让 300 行 DOM 一秒重排几十次；攒 200ms 一起刷
    const flush = (): void => {
      flushT = null
      if (!buf.length) return
      const add = buf.splice(0, buf.length)
      setLines((prev) => [...prev, ...add].slice(-900))
    }
    const flushHud = (): void => {
      hudT = null
      // 日志里只保留状态/进度条行；带半块字符（▀▄）的字符画预览行会被画布节点预览重复，直接丢掉
      const rows = pendingHud.filter((l) => !/[▀▄]/.test(l))
      pendingHud = []
      setHudLines((prev) => {
        if (prev.length === rows.length && prev.every((l, i) => l === rows[i])) return prev
        return rows
      })
    }
    void (async () => {
      try {
        const f = (await window.api.tela.logsFull()) as { lines: string[]; log_file?: string }
        setFull(f)
        setLines((f.lines ?? []).slice(-600))
      } catch {
        /* 服务未起就只显示实时流 */
      }
      await window.api.tela.logsStart()
      off = window.api.tela.onLog((line) => {
        buf.push(line)
        if (!flushT) flushT = setTimeout(flush, 200)
      })
      offHud = window.api.tela.onHud((hud) => {
        pendingHud = hud
        if (!hudT) hudT = setTimeout(flushHud, 180)
      })
    })()
    return () => {
      off?.()
      offHud?.()
      if (flushT) clearTimeout(flushT)
      if (hudT) clearTimeout(hudT)
      buf.length = 0
      pendingHud = []
      setHudLines([])
      void window.api.tela.logsStop()
    }
  }, [active])

  useEffect(() => {
    const el = boxRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [lines])

  return { lines, hudLines, full, clear: () => setLines([]), boxRef }
}

/** 画布左下角 · 日志悬浮面板（展开动画由父级容器 transition 控制） */
export function CanvasLogsPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const { lines, hudLines, full, clear, boxRef } = useTelaLogStream(true)
  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-white/8 px-3">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/80">
          <Icon name="clock" size={12} className="text-[#13d5ff]" />
          生成日志
          <span className="rounded bg-white/8 px-1 text-[10px] text-white/45">{lines.length}</span>
        </span>
        <div className="flex items-center gap-1">
          <button className="rounded px-1.5 py-0.5 text-[11px] text-white/45 hover:bg-white/8 hover:text-white" onClick={clear} title="清屏">
            清屏
          </button>
          {full?.log_file && (
            <button
              className="rounded px-1.5 py-0.5 text-[11px] text-white/45 hover:bg-white/8 hover:text-white"
              onClick={() => void window.api.system.showItem(full.log_file!)}
              title="打开日志文件"
            >
              文件
            </button>
          )}
          <button className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white" onClick={onClose}>
            <Icon name="chevron" size={12} />
          </button>
        </div>
      </div>
      <HudCharBar lines={hudLines} />
      <div
        ref={boxRef}
        className="scroll-area min-h-0 flex-1 overflow-auto bg-black/45 px-3 py-2 font-mono text-[10.5px] leading-[1.55] text-white/65"
      >
        {lines.length === 0 ? (
          <div className="text-white/30">暂无日志：提交一次生成后这里会实时滚动。</div>
        ) : (
          lines.slice(-LOG_VIEW).map((line, i) => (
            <div key={i} className={line.includes('✗') || line.includes('失败') ? 'text-rose-300' : ''}>
              {line}
            </div>
          ))
        )}
      </div>
    </div>
  )
}

/** 设置页 · 日志：Tela 生成日志（历史 + 实时；与画布悬浮窗共用 useTelaLogStream） */
export function LogsTab(): JSX.Element {
  const { lines, hudLines, full, clear, boxRef } = useTelaLogStream(true)
  return (
    <div className="flex h-full max-w-[1000px] flex-col gap-3">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-[14px] font-semibold">生成日志</div>
          <div className="mt-0.5 text-[11.5px] text-muted">
            实时流来自 `GET /api/logs/stream`，历史来自 `/api/logs/full`（Tela 写入 tela 目录下的调试日志）。画布左下角的日志按钮展开同一份数据。
          </div>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" onClick={clear}>
            清屏
          </Button>
          <Button
            icon="folder"
            onClick={() => {
              if (full?.log_file) void window.api.system.showItem(full.log_file)
            }}
          >
            打开日志文件
          </Button>
        </div>
      </div>

      <HudCharBar lines={hudLines} />
      <div
        ref={boxRef}
        className="scroll-area min-h-0 flex-1 overflow-auto rounded-xl border border-white/8 bg-black/45 p-3 font-mono text-[11px] leading-[1.55] text-white/70"
      >
        {lines.length === 0 ? (
          <div className="text-white/30">暂无日志：提交一次生成后这里会实时滚动。</div>
        ) : (
          lines.slice(-LOG_VIEW).map((line, i) => (
            <div key={i} className={line.includes('✗') || line.includes('失败') ? 'text-rose-300' : ''}>
              {line}
            </div>
          ))
        )}
      </div>
      <div className="text-[10.5px] text-white/30">{full?.log_file ? `日志文件：${full.log_file}` : '日志文件路径由 Tela 返回'}</div>
    </div>
  )
}

/** 设置页 · 更新：Tela Studio（前端）+ Tela 引擎（后端） */
export function UpdateTab(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const [status, setStatus] = useState<TelaUpdateStatus | null>(null)
  const [check, setCheck] = useState<Record<string, unknown> | null>(null)
  const [task, setTask] = useState<TelaTaskState | null>(null)
  const [busy, setBusy] = useState('')
  const [eng, setEng] = useState<EngineCheckResult | null>(null)
  const [engProg, setEngProg] = useState<EngineProgress | null>(null)
  const [appVer, setAppVer] = useState('')
  const [mirror, setMirror] = useState('')

  // GitHub 直连在本机经常读不到数据，给一个可填的加速前缀（Studio 用 update_mirror 字段）
  useEffect(() => {
    setMirror((prev) => prev || String(status?.update_mirror ?? ''))
  }, [status?.update_mirror])

  useEffect(() => {
    void window.api.system
      .info()
      .then((i) => setAppVer(i.version))
      .catch(() => undefined)
  }, [])

  const load = async (): Promise<void> => {
    try {
      const s = await window.api.tela.updateStatus()
      setStatus(s)
      setCheck((s.last_check as Record<string, unknown> | null) ?? null)
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  // 更新过程里服务会被停掉再拉起来，顶栏那个「Tela 离线」不会自己恢复（已经不做轮询了），
  // 所以每次重启后主动回读一次状态
  const refreshTela = async (): Promise<void> => {
    const s = await window.api.tela.status().catch(() => null)
    if (s) useApp.getState().setTelaStatus(s)
  }

  useEffect(() => {
    void load()
    void window.api.tela
      .engineCheck()
      .then(setEng)
      .catch(() => undefined)
    const off = window.api.tela.onEngine(setEngProg)
    // 没有更新任务时没必要 3 秒一轮把整页刷一遍
    let timer: ReturnType<typeof setTimeout> | null = null
    let stop = false
    const tick = async (): Promise<void> => {
      const t = await window.api.tela.task().catch(() => null)
      if (stop) return
      const next = t as TelaTaskState | null
      setTask((prev) =>
        JSON.stringify(prev ?? null) === JSON.stringify(next ?? null) ? prev : next
      )
      timer = setTimeout(() => void tick(), next?.running ? 1500 : 8000)
    }
    void tick()
    return () => {
      off()
      stop = true
      if (timer) clearTimeout(timer)
    }
  }, [])

  const run = async (key: string, fn: () => Promise<unknown>): Promise<void> => {
    setBusy(key)
    try {
      const r = await fn()
      toast(typeof r === 'object' && r && 'message' in r ? String((r as { message: string }).message) : '完成', 'ok')
      await load()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy('')
    }
  }

  // 下载并暂存：/api/update/prepare 只是「把任务丢进队列就返回 ok」，真正的下载校验在后台跑。
  // 以前这里等返回就报成功，任务其实还在跑，pending_apply 一直 false，看起来就是「点了没反应」。
  const doPrepare = (): Promise<void> =>
    run('prepare', async () => {
      const waitTask = async (): Promise<TelaTaskState> => {
        const deadline = Date.now() + 6 * 60 * 1000
        let last = await window.api.tela.task()
        while (last.running && Date.now() < deadline) {
          setTask(last)
          await new Promise((res) => setTimeout(res, 700))
          last = await window.api.tela.task()
        }
        setTask(last)
        return last
      }
      const prepareOnce = async (mirrorUsed: string): Promise<TelaTaskState> => {
        const r = (await window.api.tela.updatePrepare(mirrorUsed)) as Record<string, unknown>
        if (r && r['ok'] === false) {
          throw new Error(String(r['error'] || r['message'] || '下载失败，看看 tela 服务日志'))
        }
        return await waitTask()
      }

      let usedMirror = mirror.trim()
      let last = await prepareOnce(usedMirror)
      // 直连经常 30s 读超时：没填前缀就依次换几个加速通道重试，成了就把它留在输入框里，下次不用再等
      if (!last.running && !usedMirror && last.last_error) {
        for (const m of ['https://gh-proxy.org/', 'https://hk.gh-proxy.com/', 'https://gh-proxy.com/']) {
          toast(`直连失败，改用 ${m} 重试…`, 'info')
          last = await prepareOnce(m)
          if (!last.last_error) {
            usedMirror = m
            setMirror(m)
            break
          }
        }
      }
      const st = await window.api.tela.updateStatus()
      setStatus(st)
      setCheck((st.last_check as Record<string, unknown> | null) ?? null)
      if (last.last_error) throw new Error(last.last_error)
      if (last.running) throw new Error('下载还在跑（超过 6 分钟），稍后回来看这个页面')
      if (!st.pending_apply) {
        throw new Error('后台任务结束了，但没有生成待应用的更新包，请查看 Tela 日志里的 update 记录')
      }
      // 下载完直接应用：主进程会自己判断该走 supervisor 还是接管（外部启动的孤儿进程点重启只会自杀）
      const rr = await window.api.tela.updateRestart()
      if (!rr.ok) throw new Error(rr.message || '应用更新失败')
      await load()
      await refreshTela()
      const ver = rr.to || ''
      try {
        // 重启后 last_check 还是旧缓存，不刷新的话按钮会一直显示「有更新」
        const c = await window.api.tela.updateCheck(true)
        setCheck(c)
      } catch {
        /* 刷新失败不影响更新结果 */
      }
      return { message: rr.verified ? `已更新到 v${ver}，Tela 已自动重启` : rr.message || `更新已应用${ver ? `（v${ver}）` : ''}` }
    })

  const latest = String(check?.['latest_version'] ?? '')
  const available = Boolean(check?.['update_available'])
  const pending = Boolean(status?.pending_apply)

  return (
    <div className="max-w-[860px] space-y-4">
      <AppUpdateCard />
      <div>
        <div className="text-[14px] font-semibold">版本与更新</div>
        <div className="mt-0.5 text-[11.5px] text-muted">
          “前端”是 Tela Studio 的工作台代码，“后端”是 tela 引擎可执行文件。更新走 Tela 自己的 `/api/update/*`；服务不是本应用拉起时，会先停服、应用更新包、再把服务拉起来。
        </div>
      </div>

      <div className="card p-4">
        <div className="grid grid-cols-3 gap-3 text-[12px]">
          <div>
            <div className="text-[10.5px] text-white/40">H3-Canvas（本应用）</div>
            <div className="mono mt-1 text-white/80">{appVer ? `v${appVer}` : '—'}</div>
          </div>
          <div>
            <div className="text-[10.5px] text-white/40">Tela Studio（前端）</div>
            <div className="mono mt-1 text-white/80">{status?.current_version ?? '—'}</div>
          </div>
          <div>
            <div className="text-[10.5px] text-white/40">Tela 引擎（后端 tela.exe）</div>
            <div className="mono mt-1 text-white/80">{eng?.current ? `v${eng.current}` : '—'}</div>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Tag tone={status?.supervised ? 'ok' : status ? 'warn' : 'default'}>
            {!status
              ? '读取服务状态…'
              : status.supervised
                ? 'supervisor 模式'
                : status.owned
                  ? 'supervisor 未就绪'
                  : '外部启动（更新时自动接管）'}
          </Tag>
          <Tag tone={status?.git_managed ? 'warn' : 'default'}>{status?.git_managed ? 'Git 仓库（只能 git pull）' : '分发版'}</Tag>
          <Tag tone={pending ? 'warn' : 'default'}>{pending ? '有待应用的更新' : '无待应用更新'}</Tag>
          <Tag>{status?.backups?.length ?? 0} 个备份</Tag>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">检查更新</div>
          <Button
            icon="refresh"
            loading={busy === 'check'}
            onClick={() => void run('check', async () => {
              const r = await window.api.tela.updateCheck(true)
              setCheck(r)
              return r
            })}
          >
            检查最新版
          </Button>
        </div>
        {check ? (
          <div className="space-y-1 text-[11.5px] text-white/60">
            <div>
              最新版本：<span className="mono text-white/85">{latest || '未知'}</span>
              {available ? <Tag tone="warn">有更新</Tag> : <Tag tone="ok">已是最新</Tag>}
            </div>
            {Boolean(check['block_reason']) && <div className="text-amber-300/80">{String(check['block_reason'])}</div>}
            <div className="text-white/35">更新源：{status?.releases_url ?? 'GitHub Releases'}</div>
            <div className="text-white/35">引擎发布页：{status?.tela_releases_url ?? '—'}</div>
          </div>
        ) : (
          <div className="text-[11.5px] text-white/35">还没检查过；点「检查最新版」。</div>
        )}
      </div>

      <div className="card p-4">
        <div className="mb-2 text-[12.5px] font-medium">更新操作</div>
        <div className="flex flex-wrap gap-2">
          {pending ? (
            <>
              <Button
                variant="primary"
                loading={busy === 'restart'}
                onClick={() =>
                  void run('restart', async () => {
                    const r = await window.api.tela.updateRestart()
                    await load()
                    await refreshTela()
                    if (!r.ok) throw new Error(r.message || '应用更新失败')
                    return { message: r.message || `已应用更新${r.to ? `（v${r.to}）` : ''}，Tela 已重启` }
                  })
                }
              >
                重启并应用{latest ? ` v${latest}` : ''}
              </Button>
              <Button loading={busy === 'prepare'} onClick={() => void doPrepare()}>
                重新下载
              </Button>
            </>
          ) : available ? (
            <Button variant="primary" loading={busy === 'prepare'} onClick={() => void doPrepare()}>
              下载并暂存{latest ? ` v${latest}` : '更新'}
            </Button>
          ) : (
            <Button variant="primary" disabled title="当前已是最新版本，无需更新">
              已是最新{latest ? ` v${latest}` : ''}
            </Button>
          )}
          <Button
            loading={busy === 'rollback'}
            disabled={!status?.backups?.length}
            title={status?.backups?.length ? '把上一版的程序文件换回来（配置与作品不动）' : '还没有可回滚的备份'}
            onClick={() => void run('rollback', async () => {
            const r = await window.api.tela.updateRollback()
            await load()
            await refreshTela()
            if (!r.ok) throw new Error(r.message || '回滚失败')
            return { message: r.message || `已回滚${r.to ? `到 v${r.to}` : '上一版'}，Tela 已重启` }
          })}>
            回滚上一版
          </Button>
          <Button
            variant="ghost"
            loading={busy === 'skip'}
            disabled={!available}
            onClick={() => void run('skip', async () => {
              await window.api.tela.updateSkip(latest)
              await load()
              return { message: `已跳过 v${latest || ''}` }
            })}
          >
            跳过此版本
          </Button>
        </div>
        <div className="mt-3 flex items-center gap-2">
          <span className="shrink-0 text-[10.5px] text-white/40">加速前缀</span>
          <input
            value={mirror}
            onChange={(e) => setMirror(e.target.value)}
            placeholder="留空 = 自动选最快通道；也可手填，如 https://hk.gh-proxy.com/"
            className="h-7 flex-1 rounded-md border border-white/10 bg-black/30 px-2 text-[11px] text-white/80 outline-none placeholder:text-white/25 focus:border-[#7c5cff]/60"
          />
          {mirror ? (
            <Button variant="ghost" onClick={() => setMirror('')}>
              清空
            </Button>
          ) : null}
        </div>
        {pending && !task?.running && (
          <div className="mt-3 rounded-lg bg-emerald-400/10 px-3 py-2 text-[11.5px] text-emerald-200/85">
            更新包已下载并校验通过，暂存在 tela\outputs\cache\updates。点「重启并应用」即可生效。
          </div>
        )}
        {task?.running && (
          <div className="mt-3 rounded-lg bg-[#7c5cff]/10 px-3 py-2 text-[11.5px] text-white/70">
            正在执行：{task.title} · {task.progress_text}
            {task.last_error ? <span className="text-rose-300"> · {task.last_error}</span> : null}
          </div>
        )}
        {!task?.running && task?.last_error && (
          // 任务失败后 running 变 false，以前这块直接消失，错误只剩一闪而过的 toast
          <div className="mt-3 rounded-lg bg-rose-500/10 px-3 py-2 text-[11.5px] leading-relaxed text-rose-200/90">
            上次更新失败：{task.last_error}
            <div className="mt-1 text-rose-200/60">
              {/白名单|不在允许|无效路径|包含|包内/.test(task.last_error)
                ? '这是 Tela 上游发布包的内容问题（带了白名单外的文件），不是你的机器问题，可以先「跳过此版本」。'
                : /timeout|timed out|超时|connection|network|SSL|EOF|reset|拒绝/i.test(task.last_error)
                  ? '下载没拿到数据，是网络到 GitHub 的问题。留空会自动选最快通道，也可以手填加速前缀（例如 https://hk.gh-proxy.com/）再点「下载并暂存」。'
                  : '可以再点一次「下载并暂存」重试；还不行就展开下面的 Tela 日志看 update 任务的具体报错。'}
            </div>
          </div>
        )}
        <div className="mt-3 text-[10.5px] leading-relaxed text-white/35">
          更新会先校验官方 SHA-256，再备份当前版本到 tela\outputs\cache\backups；配置、模型、输出不受影响。
          服务是外部启动（自己用 bat 开的）时会先停服、应用、再拉起来，不需要手动关。
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-start justify-between gap-3">
          <div>
            <div className="text-[12.5px] font-medium">Tela 引擎（后端）</div>
            <div className="mt-0.5 text-[10.5px] leading-relaxed text-white/40">
              引擎在 sfumato-ai/tela 单独发布（一个包约 600MB），不随 Studio 更新包走。这里只替换 bin / assets / presets，
              旧版改名为 <span className="mono">bin.old-xxx</span> 保留，不动 studio 代码、配置、模型与作品。
            </div>
          </div>
          <Button
            icon="refresh"
            loading={busy === 'engineCheck'}
            onClick={() =>
              void run('engineCheck', async () => {
                const r = await window.api.tela.engineCheck()
                setEng(r)
                return r.ok
                  ? { message: r.updateAvailable ? `引擎有新版 v${r.latest}` : `引擎已是最新 v${r.current}` }
                  : { message: r.error || '检查失败' }
              })
            }
          >
            检查引擎版本
          </Button>
        </div>

        <div className="space-y-1 text-[11.5px] text-white/60">
          <div>
            当前引擎：<span className="mono text-white/85">{eng?.current ? `v${eng.current}` : '未知'}</span>
            {'　'}最新：<span className="mono text-white/85">{eng?.latest ? `v${eng.latest}` : '—'}</span>
            {eng?.ok && (eng.updateAvailable ? <Tag tone="warn">有更新</Tag> : <Tag tone="ok">已是最新</Tag>)}
          </div>
          {!!eng?.channel && <div className="text-white/30">读取通道：{eng.channel}</div>}
          {eng && !eng.ok && !!eng.error && <Notice text={eng.error} />}
          {eng?.assetName && (
            <div className="text-white/35">
              资产：<span className="mono">{eng.assetName}</span>（{Math.round((eng.assetSize || 0) / 1048576)}MB）
              {eng.sha256 ? ` · sha256 ${eng.sha256.slice(0, 12)}…` : ' · 无校验值（会拒绝自动替换）'}
            </div>
          )}
          {eng?.publishedAt && <div className="text-white/35">发布：{eng.publishedAt}</div>}
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {!eng || !eng.ok ? (
            // 没查到就点不了主按钮，以前这种情况下按钮是一片沉默的灰，看起来像坏了
            <Button
              loading={busy === 'engineCheck'}
              onClick={() =>
                void run('engineCheck', async () => {
                  const r = await window.api.tela.engineCheck()
                  setEng(r)
                  return { message: r.ok ? (r.updateAvailable ? `引擎有新版 v${r.latest}` : `引擎已是最新 v${r.current}`) : r.error || '检查失败' }
                })
              }
            >
              {!eng ? '正在检查引擎版本…' : '检查失败，重新检查'}
            </Button>
          ) : eng.updateAvailable ? (
            <Button
              variant="primary"
              loading={busy === 'engineUpdate'}
              onClick={() =>
                void run('engineUpdate', async () => {
                  const r = await window.api.tela.engineUpdate(mirror.trim())
                  if (r.status) useApp.getState().setTelaStatus(r.status)
                  const c = await window.api.tela.engineCheck()
                  setEng(c)
                  setEngProg(null)
                  return { message: r.message }
                })
              }
            >
              下载并更新到 v{eng.latest}
            </Button>
          ) : (
            <Button disabled>已是最新 v{eng.current || eng.latest}</Button>
          )}
          <span className="text-[10.5px] text-white/35">
            下载 → 校验 → 解压 → 新 exe 自检 → 替换；任一步失败都会保留线上文件不动。
          </span>
        </div>

        {engProg && (
          <div className="mt-3">
            <div className="h-1.5 w-full overflow-hidden rounded bg-white/8">
              <div
                className={`h-full rounded transition-all ${engProg.phase === 'error' ? 'bg-rose-400' : 'bg-[#4df2c8]'}`}
                style={{ width: `${Math.max(2, Math.min(100, engProg.pct))}%` }}
              />
            </div>
            <div className="mt-1 text-[10.5px] text-white/45">
              [{engProg.phase}] {engProg.text}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

type AppUpdateInfo = Awaited<ReturnType<typeof window.api.system.updateCheck>>

/**
 * 更新检查的结果提示：结论用中文一行给出，长文本收进"详情"，不再把 GitHub 的英文报错原样糊一大片。
 * 网络类失败额外给一句可操作的下一步（这是"没开代理 / 代理端口不通"时用户唯一能看懂的提示）。
 */
function Notice({ text }: { text: string }): JSX.Element {
  const [open, setOpen] = useState(false)
  const isErr = /失败|错误|拒绝|限额|不通|超时|没有可用代理|断网|403|404|429/i.test(text)
  const netIssue = /没有可用代理|连不上|超时|代理|DoH|ENOTFOUND|ECONN|timeout/i.test(text)
  const limit = text.length > 180
  const shown = limit && !open ? `${text.slice(0, 180)}…` : text
  return (
    <div
      className={`mt-2 rounded-lg px-3 py-2 text-[11.5px] leading-relaxed ${
        isErr ? 'bg-rose-500/10 text-rose-200/90' : 'bg-emerald-400/10 text-emerald-200/85'
      }`}
    >
      {shown}
      {limit && (
        <button className="ml-1 text-white/45 underline" onClick={() => setOpen(!open)}>
          {open ? '收起' : '详情'}
        </button>
      )}
      {isErr && (
        <div className="mt-1 text-white/45">
          {netIssue
            ? '这不是版本问题：本机到 GitHub 的这段网络没通。先确认系统代理（Clash 等）在运行、端口和系统设置一致，再点「检查仓库」重试；完全不开代理时也能直连，若直连也失败就是整机断网。'
            : '可以点「检查仓库」再试一次；仍然失败就隔几分钟再检查（GitHub 的共享额度会恢复）。'}
        </div>
      )}
    </div>
  )
}

/** 画布本体更新：直接对着 GitHub 仓库走，源码模式可一键拉取+重建+重启 */
function AppUpdateCard(): JSX.Element {
  const toast = useApp((s) => s.toast)
  const [info, setInfo] = useState<AppUpdateInfo | null>(null)
  const [busy, setBusy] = useState('')
  const [msg, setMsg] = useState('')
  const [progress, setProgress] = useState<{ phase: string; pct: number; text: string } | null>(null)

  useEffect(() => {
    const off = window.api.system.onUpdateProgress?.((p) => setProgress(p))
    return () => {
      off?.()
    }
  }, [])

  const check = async (): Promise<void> => {
    setBusy('check')
    try {
      const r = await window.api.system.updateCheck()
      setInfo(r)
      setMsg(r.reason || '')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    void check()
  }, [])

  const install = async (): Promise<void> => {
    setBusy('install')
    setProgress(null)
    setMsg('')
    try {
      const r = await window.api.system.updateInstall()
      setMsg(r.message)
      if (r.ok) toast(r.message, 'ok')
      else toast(r.message, 'error')
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy('')
    }
  }

  const avail = Boolean(info?.updateAvailable)

  return (
    <div className="card p-4">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="text-[12.5px] font-medium">H3-Canvas 画布本体</div>
          <div className="mt-0.5 text-[10.5px] text-white/35">
            {info?.mode === 'source'
              ? '源码模式：与 GitHub 仓库 main 分支直接比对，可拉取最新代码并重建'
              : '分发版：按 GitHub Release 版本号比对，有新版可直接在画布内下载、自动覆盖安装并重启（项目、模型与素材保留）'}
          </div>
        </div>
        <div className="flex shrink-0 gap-2">
          <Button icon="refresh" loading={busy === 'check'} onClick={() => void check()}>
            检查仓库
          </Button>
          <Button
            variant="primary"
            loading={busy === 'install'}
            disabled={Boolean(busy) || (info?.mode === 'source' ? !info?.canAutoUpdate : !avail)}
            title={
              info?.mode === 'source'
                ? info?.canAutoUpdate
                  ? '拉取 → 重建 → 自动重启'
                  : '当前目录不是源码工作区，无法自动更新'
                : avail
                  ? '在画布内下载新版并自动覆盖安装、重启（项目、模型与素材保留）'
                  : '已经是最新版本'
            }
            onClick={() => void install()}
          >
            {avail ? '更新并重启' : '已是最新'}
          </Button>
        </div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-3 text-[11.5px]">
        <div>
          <div className="text-[10.5px] text-white/40">{info?.mode === 'source' ? '本地提交' : '本地版本'}</div>
          <div className="mono mt-1 text-white/80">
            {info?.mode === 'source' ? info?.localCommit || '—' : `v${info?.version ?? '—'}`}
          </div>
        </div>
        <div>
          <div className="text-[10.5px] text-white/40">{info?.mode === 'source' ? '仓库最新' : '最新发布'}</div>
          <div className="mono mt-1 text-white/80">
            {info?.mode === 'source' ? info?.remoteCommit || '—' : info?.remoteVersion ? `v${info.remoteVersion}` : '—'}
          </div>
        </div>
        <div>
          <div className="text-[10.5px] text-white/40">状态</div>
          <div className="mt-1">
            {!info ? <Tag>未检查</Tag> : avail ? <Tag tone="warn">有更新</Tag> : <Tag tone="ok">已是最新</Tag>}
          </div>
        </div>
      </div>

      {info?.remoteMessage && (
        <div className="mt-2 truncate text-[11px] text-white/45">最新提交：{info.remoteMessage}</div>
      )}
      {!!info?.remoteChannel && (
        <div className="mt-1 text-[10.5px] text-white/30">读取通道：{info.remoteChannel}</div>
      )}
      {!!msg && <Notice text={msg} />}
      {progress && busy === 'install' && (
        <div className="mt-2 rounded-lg bg-white/[0.04] px-3 py-2">
          <div className="flex items-center justify-between gap-3 text-[11px] text-white/65">
            <span className="min-w-0 truncate">{progress.text}</span>
            <span className="shrink-0 tabular-nums text-white/45">{progress.pct}%</span>
          </div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] transition-[width] duration-200"
              style={{ width: `${Math.max(0, Math.min(100, progress.pct))}%` }}
            />
          </div>
        </div>
      )}
      <div className="mt-2 text-[10.5px] leading-relaxed text-white/25">
        检查会自动换通道：发布/提交 feed → 接口（本地缓存 10 分钟）→ 系统代理 → 直连 + DoH → 公共加速镜像。
        开不开代理都能读；分发版点「更新并重启」会在画布内下载新版、退出后自动覆盖安装并重新打开，源码模式则拉取并重建。
        <br />
        分发版按 Release 版本号比对，源码版按提交比对；更新日志：userData\app-update.log
      </div>
    </div>
  )
}
