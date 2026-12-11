import React, { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '../components/Icon'
import { Button, Field, Input, Modal, Tag } from '../components/ui'
import { assetUrl, useApp } from '../lib/store'
import { prettyBytes } from '../lib/hooks'
import type { Asset } from '@shared/types'
import { Thumb } from '../components/Thumb'

interface Clip {
  id: string
  assetId: string
  path: string
  name: string
  inPoint: number
  duration: number
  sourceDuration: number
}

const PX_PER_SEC = 44

export default function Editor(): JSX.Element {
  const projectId = useApp((s) => s.currentProjectId)
  const assets = useApp((s) => s.assets)
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const refreshAssets = useApp((s) => s.refreshAssets)

  const [clips, setClips] = useState<Clip[]>([])
  const [selected, setSelected] = useState<string | null>(null)
  const [ffmpeg, setFfmpeg] = useState(config?.ffmpegPath ?? '')
  const [exporting, setExporting] = useState(false)
  const [logOpen, setLogOpen] = useState(false)
  const [log, setLog] = useState('')
  const [dragId, setDragId] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  /** 首次加载完成前不回写，防止把空时间线盖掉已存数据 */
  const loadedRef = useRef(false)

  // P1-4：进入剪辑器时载入已保存的时间线
  useEffect(() => {
    if (!projectId) return
    void (async () => {
      try {
        const saved = (await window.api.project.loadTimeline(projectId)) as { clips?: Clip[] } | null
        if (saved && Array.isArray(saved.clips) && saved.clips.length) setClips(saved.clips)
      } catch {
        /* 没有存档就保持空时间线 */
      }
      loadedRef.current = true
    })()
  }, [projectId])

  // 时间线变化 500ms 防抖回写
  useEffect(() => {
    if (!projectId || !loadedRef.current) return
    const t = setTimeout(() => {
      void window.api.project.saveTimeline(projectId, { clips })
    }, 500)
    return () => clearTimeout(t)
  }, [clips, projectId])

  const mediaAssets = useMemo(() => assets.filter((a) => a.kind === 'video' || a.kind === 'image'), [assets])
  const current = clips.find((c) => c.id === selected) ?? clips[0]
  const totalDuration = clips.reduce((s, c) => s + c.duration, 0)

  const pickFfmpeg = async (): Promise<void> => {
    const files = await window.api.system.openFile({ filters: [{ name: 'ffmpeg', extensions: ['exe'] }] })
    if (files[0]) {
      setFfmpeg(files[0])
      if (config) void window.api.config.patch({ ...config, ffmpegPath: files[0] })
    }
  }

  const addClip = (a: Asset): void => {
    const clip: Clip = {
      id: `c_${Math.random().toString(36).slice(2, 9)}`,
      assetId: a.id,
      path: a.filePath,
      name: a.fileName,
      inPoint: 0,
      duration: a.kind === 'image' ? 3 : a.duration ?? 5,
      sourceDuration: a.duration ?? 30
    }
    setClips((p) => [...p, clip])
    setSelected(clip.id)
  }

  const onMeta = (id: string, e: React.SyntheticEvent<HTMLVideoElement>): void => {
    const dur = e.currentTarget.duration
    if (!Number.isFinite(dur)) return
    setClips((p) =>
      p.map((c) => (c.id === id && c.sourceDuration !== dur ? { ...c, sourceDuration: dur, duration: Math.min(c.duration, dur) } : c))
    )
  }

  const move = (from: number, to: number): void => {
    setClips((p) => {
      const next = [...p]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      return next
    })
  }

  const removeClip = (id: string): void => {
    setClips((p) => p.filter((c) => c.id !== id))
  }

  const exportTimeline = async (): Promise<void> => {
    if (!clips.length) return toast('时间线是空的', 'warn')
    if (!ffmpeg) return toast('请先选择 ffmpeg 可执行文件', 'warn')
    if (!projectId) return
    setExporting(true)
    setLog('')
    setLogOpen(true)
    try {
      const info = await window.api.system.info()
      const tmp = `${info.dataRoot}\\tmp\\export_${Date.now()}`
      const parts: string[] = []
      let acc = ''
      for (let i = 0; i < clips.length; i++) {
        const c = clips[i]
        const out = `${tmp}\\part_${i}.mp4`
        const args = [
          '-y',
          '-ss', String(c.inPoint),
          '-t', String(c.duration),
          '-i', c.path,
          '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2,fps=30',
          '-c:v', 'libx264',
          '-preset', 'veryfast',
          '-crf', '20',
          '-pix_fmt', 'yuv420p',
          '-c:a', 'aac',
          '-ar', '48000',
          out
        ]
        acc += `\n$ ffmpeg ${args.join(' ')}\n`
        setLog(acc)
        const r = await window.api.system.exportTimeline({ ffmpeg, args, output: out })
        acc += r.log
        setLog(acc)
        if (!r.ok) throw new Error(`第 ${i + 1} 段处理失败`)
        parts.push(out)
      }
      // 用 concat filter 一次性合成（不需要中间 list 文件）
      const outPath = await window.api.system.saveFile({
        defaultPath: `H3-Canvas_${Date.now()}.mp4`,
        filters: [{ name: 'MP4', extensions: ['mp4'] }]
      })
      if (!outPath) {
        setExporting(false)
        return
      }
      // 通过主进程写 list.txt 不直接支持，改用 concat 协议内联
      const inputs: string[] = []
      parts.forEach((p) => inputs.push('-i', p))
      const filter = parts.map((_, i) => `[${i}:v][${i}:a]`).join('') + `concat=n=${parts.length}:v=1:a=1[v][a]`
      const args = ['-y', ...inputs, '-filter_complex', filter, '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'medium', '-crf', '19', '-pix_fmt', 'yuv420p', '-c:a', 'aac', outPath]
      const r = await window.api.system.exportTimeline({ ffmpeg, args, output: outPath })
      setLog((l) => l + r.log)
      if (!r.ok) throw new Error('合并失败，详见日志')
      // P2-8：导出结果回写项目素材库，画布/剪辑器立即可引用
      await window.api.asset.import(projectId, outPath)
      await refreshAssets()
      toast('导出完成，已加入素材库', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setExporting(false)
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-0 flex-1">
        {/* 素材库 */}
        <aside className="flex w-[212px] shrink-0 flex-col border-r border-white/6 bg-[#0a0a10]">
          <div className="border-b border-white/6 px-3 py-2.5 text-[11.5px] font-medium text-white/75">素材</div>
          <div className="scroll-area grid flex-1 grid-cols-2 gap-1.5 p-2">
            {mediaAssets.map((a) => (
              <button
                key={a.id}
                onClick={() => addClip(a)}
                className="group overflow-hidden rounded-lg border border-white/8 transition-colors hover:border-mint-500/50"
                title={`${a.fileName} · ${prettyBytes(a.size)}`}
              >
                <div className="aspect-video bg-black/50">
                  <Thumb path={a.filePath} size={256} className="h-full w-full object-cover" />
                </div>
                <div className="truncate px-1 py-0.5 text-[9px] text-white/50">{a.fileName}</div>
              </button>
            ))}
            {mediaAssets.length === 0 && (
              <div className="col-span-2 py-8 text-center text-[10.5px] text-muted">暂无素材</div>
            )}
          </div>
        </aside>

        {/* 预览 */}
        <main className="flex min-w-0 flex-1 flex-col bg-[#08080c]">
          <div className="flex flex-1 items-center justify-center p-4">
            {current ? (
              <div className="relative max-h-full w-full max-w-[860px]">
                {current.path.match(/\.(png|jpe?g|webp)$/i) ? (
                  <img src={assetUrl(current.path)} className="mx-auto max-h-[46vh] rounded-xl border border-white/8" />
                ) : (
                  <video
                    ref={videoRef}
                    key={current.id}
                    src={assetUrl(current.path) + `#t=${current.inPoint}`}
                    controls
                    onLoadedMetadata={(e) => onMeta(current.id, e)}
                    className="mx-auto max-h-[46vh] rounded-xl border border-white/8 bg-black"
                  />
                )}
              </div>
            ) : (
              <div className="text-center">
                <Icon name="scissors" size={26} className="mx-auto mb-2 text-white/20" />
                <div className="text-[12px] text-muted">从左侧把素材加到时间线</div>
              </div>
            )}
          </div>

          {/* 片段属性 */}
          {current && (
            <div className="flex items-end gap-3 border-t border-white/6 bg-[#0a0a10] px-4 py-2.5">
              <Field label="片段">
                <div className="max-w-[200px] truncate text-[11.5px] text-white/75">{current.name}</div>
              </Field>
              <Field label="入点（秒）" className="w-[110px]">
                <Input
                  type="number"
                  step={0.1}
                  value={current.inPoint}
                  onChange={(e) =>
                    setClips((p) =>
                      p.map((c) => (c.id === current.id ? { ...c, inPoint: Math.max(0, Number(e.target.value)) } : c))
                    )
                  }
                />
              </Field>
              <Field label="时长（秒）" className="w-[110px]">
                <Input
                  type="number"
                  step={0.1}
                  value={current.duration}
                  onChange={(e) =>
                    setClips((p) =>
                      p.map((c) => (c.id === current.id ? { ...c, duration: Math.max(0.2, Number(e.target.value)) } : c))
                    )
                  }
                />
              </Field>
              <div className="text-[10.5px] text-muted">源时长 {current.sourceDuration.toFixed(1)}s</div>
            </div>
          )}
        </main>

        {/* 右侧导出 */}
        <aside className="flex w-[250px] shrink-0 flex-col border-l border-white/6 bg-[#0a0a10] p-3">
          <div className="mb-2 text-[11.5px] font-medium text-white/75">导出</div>
          <div className="space-y-2 text-[10.5px]">
            <div className="flex justify-between text-muted">
              <span>片段数</span>
              <span className="text-white/70">{clips.length}</span>
            </div>
            <div className="flex justify-between text-muted">
              <span>总时长</span>
              <span className="mono text-white/70">{totalDuration.toFixed(1)}s</span>
            </div>
          </div>
          <div className="mt-3">
            <Field label="ffmpeg 路径">
              <div className="flex gap-1">
                <Input value={ffmpeg} onChange={(e) => setFfmpeg(e.target.value)} placeholder="选择 ffmpeg.exe" className="mono !text-[10px]" />
                <Button onClick={() => void pickFfmpeg()}>…</Button>
              </div>
            </Field>
            <div className="mt-1 text-[9.5px] leading-relaxed text-muted">
              自带运行时：<span className="mono">E:\H3-Canvas\resources\media-runtime\bin\ffmpeg.exe</span>（也可点 … 自选）
            </div>
          </div>
          <Button
            variant="primary"
            icon="download"
            className="mt-3 w-full"
            loading={exporting}
            onClick={() => void exportTimeline()}
          >
            导出 MP4
          </Button>
          <Button className="mt-2 w-full" icon="list" onClick={() => setLogOpen(true)}>
            查看日志
          </Button>
          <div className="mt-auto text-[9.5px] leading-relaxed text-muted">
            导出会先按入点/时长重编码每段，再用 concat 合成，输出 30fps H.264。
          </div>
        </aside>
      </div>

      {/* 时间线 */}
      <div className="h-[178px] shrink-0 border-t border-white/6 bg-[#0a0a10]">
        <div className="flex items-center justify-between px-3 py-1.5">
          <div className="flex items-center gap-2 text-[11px] text-white/60">
            <Icon name="film" size={13} />
            时间线
            <Tag>{clips.length} 段</Tag>
          </div>
          <div className="flex items-center gap-1.5">
            <Button onClick={() => setClips([])} disabled={!clips.length}>
              清空
            </Button>
          </div>
        </div>
        <div className="scroll-area h-[128px] px-3 pb-2">
          <div className="flex items-stretch gap-1.5" style={{ minHeight: 110 }}>
            {clips.map((c, i) => (
              <div
                key={c.id}
                draggable
                onDragStart={() => setDragId(c.id)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={() => {
                  const from = clips.findIndex((x) => x.id === dragId)
                  if (from >= 0 && from !== i) move(from, i)
                  setDragId(null)
                }}
                onClick={() => setSelected(c.id)}
                style={{ width: Math.max(80, c.duration * PX_PER_SEC) }}
                className={`group relative shrink-0 overflow-hidden rounded-lg border transition-colors ${
                  current?.id === c.id ? 'border-mint-500/70' : 'border-white/10 hover:border-white/25'
                }`}
              >
                <div className="absolute inset-0 bg-black/50">
                  <Thumb path={c.path} size={256} className="h-full w-full object-cover opacity-60" />
                </div>
                <div className="absolute left-1 top-1 rounded bg-black/70 px-1 text-[9px] text-white/70">{i + 1}</div>
                <button
                  className="absolute right-1 top-1 rounded bg-black/70 p-0.5 text-white/50 opacity-0 hover:text-rose-300 group-hover:opacity-100"
                  onClick={(e) => {
                    e.stopPropagation()
                    removeClip(c.id)
                  }}
                >
                  <Icon name="x" size={10} />
                </button>
                <div className="absolute inset-x-0 bottom-0 bg-black/75 px-1 py-0.5 text-[9px] text-white/70">
                  {c.duration.toFixed(1)}s
                </div>
              </div>
            ))}
            {clips.length === 0 && (
              <div className="flex w-full items-center justify-center rounded-lg border border-dashed border-white/10 text-[11px] text-muted">
                点击左侧素材加入时间线，可拖拽排序
              </div>
            )}
          </div>
        </div>
      </div>

      <Modal open={logOpen} onClose={() => setLogOpen(false)} title="导出日志" width={760}>
        <pre className="mono max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg bg-black/60 p-3 text-[10.5px] leading-relaxed text-white/60">
          {log || '暂无日志'}
        </pre>
      </Modal>
    </div>
  )
}
