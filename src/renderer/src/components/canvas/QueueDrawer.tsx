import React, { useCallback, useEffect, useState } from 'react'
import { Icon } from '../Icon'
import { Thumb } from '../Thumb'
import { useApp } from '../../lib/store'
import type { TelaQueueSnapshot } from '@shared/tela'
import { KIND_META, type CanvasNodeData } from './CanvasNode'
import { useAnimatedPresence } from '../../lib/useAnimatedPresence'

/**
 * Tela 队列抽屉：看正在跑的任务、排队中的任务，支持暂停 / 上移下移 / 清空。
 * 这些都由 Tela 的 /api/queue 系列接口提供，画布只做展示和转发。
 */
export function QueueDrawer({
  open,
  onClose,
  nodes = []
}: {
  open: boolean
  onClose: () => void
  /** 画布节点，用于分镜拼接里显示节点名与顺序 */
  nodes?: CanvasNodeData[]
}): JSX.Element | null {
  const [snap, setSnap] = useState<TelaQueueSnapshot | null>(null)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const jobs = useApp((s) => s.jobs)
  const projectId = useApp((s) => s.currentProjectId)
  const refreshAssets = useApp((s) => s.refreshAssets)
  const toast = useApp((s) => s.toast)
  /** 分镜拼接：勾选已完成的视频片段 */
  const [sel, setSel] = useState<string[]>([])
  const [concatOpen, setConcatOpen] = useState(false)
  /** 队列抽屉：open=false 后保留 250ms 播放收回动画再卸载 */
  const rendered = useAnimatedPresence(open, 250)
  /**
   * 拼接候选 = 画布上所有带视频产物的节点，按节点序号（创建顺序）排。
   * 以前是从任务历史里取 `.slice(0, 14)`，记录一长就翻不到早期片段，
   * 还会把已删除节点的任务列出来（显示成「未知节点」）。画布上没有的就不该出现。
   */
  const clips = nodes
    .filter(
      (n) =>
        (n.kind === 'video' || n.kind === 'swap') &&
        !!n.assetPath &&
        /\.(mp4|mov|webm|mkv)$/i.test(n.assetPath)
    )
    .sort((a, b) => a.seq - b.seq)
    .map((n) => ({
      node: n,
      path: n.assetPath as string,
      job: jobs.find((j) => j.nodeId === n.id && j.status === 'succeeded')
    }))
  /** 拼接列表里显示节点名（视频节点 37），比提示词更容易对上顺序 */
  const clipName = (node?: CanvasNodeData): string => {
    if (!node) return '未知节点'
    return `${KIND_META[node.kind]?.label ?? node.kind} ${node.seq}`
  }

  const refresh = useCallback(async (): Promise<void> => {
    try {
      const s = await window.api.tela.queue()
      setSnap(s)
      setErr('')
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
  }, [])

  useEffect(() => {
    if (!open) return
    void refresh()
    const t = setInterval(() => void refresh(), 3000)
    return () => clearInterval(t)
  }, [open, refresh])

  const act = async (fn: () => Promise<unknown>): Promise<void> => {
    setBusy(true)
    try {
      await fn()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  /** 取消队列里的单个任务：排队中从队列移除；正在渲染则中止该任务 */
  const cancelTask = async (taskId: string, isActive = false): Promise<void> => {
    setBusy(true)
    setErr('')
    try {
      let r = await window.api.tela.queueCancel(taskId)
      if (!r.ok && isActive) {
        // 官方 Tela 的 DELETE /api/queue/{id} 不取消正在渲染的任务；用户明确点了当前任务的取消，退回全局取消
        const g = await window.api.tela.taskCancel()
        r = g.ok ? { ok: true } : { ok: false, reason: g.message || r.reason || '取消失败' }
      }
      if (!r.ok) throw new Error(r.reason || '取消失败')
      toast('已取消任务', 'ok')
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      setErr(msg)
      toast(`取消失败：${msg}`, 'error')
    } finally {
      setBusy(false)
      void refresh()
    }
  }

  const doConcat = async (): Promise<void> => {
    if (sel.length < 2) return
    setBusy(true)
    setErr('')
    try {
      const r = await window.api.tela.concat({ clips: sel, projectId: projectId ?? undefined })
      if (!r.ok) throw new Error('拼接失败')
      const saved = (r as { assetPath?: string }).assetPath
      toast(saved ? '已拼接并存入素材库' : '已拼接，但没有存进素材库（检查素材目录）', saved ? 'ok' : 'warn')
      setSel([])
      await refreshAssets()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  if (!rendered) return null

  const active = snap?.active ?? null
  const pending = snap?.pending ?? []

  return (
    <div className={`queue-drawer absolute bottom-0 right-0 top-12 z-[70] flex w-[330px] flex-col border-l border-white/10 ${open ? 'ui-queue-in' : 'ui-queue-out'}`}>
      <div className="flex h-11 shrink-0 items-center gap-2 px-3">
        <Icon name="list" size={13} className="text-white/45" />
        <span className="text-[13px] text-white/85">Tela 队列</span>
        <span className="rounded bg-white/8 px-1.5 py-[1px] text-[10px] text-white/50">
          {pending.length} 排队
        </span>
        <button
          className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
          onClick={onClose}
          title="收起"
        >
          <Icon name="chevron" size={13} />
        </button>
      </div>

      {err && (
        <div className="mx-2 mb-1 rounded-lg bg-rose-500/10 px-2 py-1.5 text-[11px] leading-relaxed text-rose-300/85">
          {err}
        </div>
      )}

      <div className="scroll-area min-h-0 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {/* 正在跑 */}
        <div className="rounded-lg bg-white/[0.04] p-2">
          <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-white/40">
            <span className="h-1.5 w-1.5 rounded-full bg-[#4df2c8]" />
            正在渲染
          </div>
          {active ? (
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="truncate text-[12px] text-white/80">{active.title || active.id}</div>
                <div className="truncate text-[10.5px] tabular-nums text-[#13d5ff]">
                  {active.progress_text || '渲染中…'}
                </div>
              </div>
              <button
                className="shrink-0 rounded-md bg-rose-500/15 px-2 py-1 text-[10.5px] text-rose-300/90 hover:bg-rose-500/25 hover:text-rose-200 disabled:opacity-40"
                disabled={busy}
                onClick={() => void cancelTask(active.id, true)}
                title="取消当前任务"
              >
                取消
              </button>
            </div>
          ) : (
            <div className="text-[11.5px] text-white/30">空闲</div>
          )}
        </div>

        {/* 排队中 */}
        <div className="rounded-lg bg-white/[0.02] p-2">
          <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-white/40">
            <span className="h-1.5 w-1.5 rounded-full bg-white/30" />
            排队中
          </div>
          {pending.length === 0 && <div className="text-[11.5px] text-white/30">没有排队任务</div>}
          <div className="space-y-1">
            {pending.map((t, i) => (
              <div key={t.id} className="group flex items-center gap-1.5 rounded-md px-1 py-1 hover:bg-white/[0.05]">
                <span className="w-4 shrink-0 text-[10px] tabular-nums text-white/25">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate text-[11.5px] text-white/70" title={t.title || t.id}>
                  {t.title || t.id}
                </span>
                <button
                  className="shrink-0 rounded px-1 text-white/30 opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100 disabled:opacity-0"
                  disabled={busy || i === 0}
                  onClick={() => void act(() => window.api.tela.queueReorder(t.id, 'up'))}
                  title="上移"
                >
                  ↑
                </button>
                <button
                  className="shrink-0 rounded px-1 text-white/30 opacity-0 hover:bg-white/10 hover:text-white group-hover:opacity-100 disabled:opacity-0"
                  disabled={busy || i === pending.length - 1}
                  onClick={() => void act(() => window.api.tela.queueReorder(t.id, 'down'))}
                  title="下移"
                >
                  ↓
                </button>
                <button
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-white/35 hover:bg-rose-500/20 hover:text-rose-300 disabled:opacity-30"
                  disabled={busy}
                  onClick={() => void cancelTask(t.id)}
                  title="取消任务"
                >
                  取消
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="shrink-0 border-t border-white/8">
        <button
          className="flex w-full items-center gap-1.5 px-3 py-1.5 text-[11px] text-white/45 hover:text-white/75"
          onClick={() => setConcatOpen((v) => !v)}
        >
          <Icon name="chevron" size={10} className={`transition-transform duration-300 ${concatOpen ? '' : '-rotate-90'}`} />
          分镜拼接
          <span className="text-[10px] text-white/25">勾选已完成的片段合并成一条</span>
        </button>
        {/* 分镜拼接：向上展开 / 向下收缩（高度 + 上移淡入） */}
        <div
          className="ui-fold-grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
          style={{ gridTemplateRows: concatOpen ? '1fr' : '0fr', opacity: concatOpen ? 1 : 0, pointerEvents: concatOpen ? 'auto' : 'none' }}
          aria-hidden={!concatOpen}
        >
          <div className="min-h-0 overflow-hidden">
            <div className={`max-h-56 space-y-0.5 overflow-y-auto px-2 pb-1 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${concatOpen ? 'translate-y-0' : 'translate-y-2'}`}>
            {clips.length === 0 && <div className="px-1 py-1 text-[10.5px] text-white/30">还没有已完成的视频片段</div>}
            {clips.map((c) => {
              const p = c.path
              const on = sel.includes(p)
              const order = sel.indexOf(p) + 1
              // 后端真实步数与总耗时：蒸馏/加速底座跑 4~8 步，跟面板填的 25 步不是一回事，
              // 拼接列表里标出来才好判断这段是不是「快出」跑出来的
              const n = c.node
              const steps = n.genStepsTotal
              const sec = n.genElapsedSec
              const tail = [
                steps ? `${steps}步` : '',
                sec && sec > 0
                  ? sec >= 60
                    ? `${Math.floor(sec / 60)}分${Math.round(sec % 60)}秒`
                    : `${Math.round(sec)}秒`
                  : ''
              ]
                .filter(Boolean)
                .join(' · ')
              return (
                <button
                  key={n.id}
                  className={`flex w-full items-center gap-1.5 rounded px-1 py-1 text-left text-[10.5px] ${
                    on ? 'bg-[#7c5cff]/20 text-white' : 'text-white/55 hover:bg-white/6'
                  }`}
                  onClick={() => setSel((s) => (s.includes(p) ? s.filter((x) => x !== p) : [...s, p]))}
                  title={`${clipName(n)} · ${c.job?.prompt ?? n.video?.prompt ?? ''}`}
                >
                  {/* 拼接顺序：勾选后显示 1、2、3… */}
                  <span
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded text-[9px] tabular-nums ${
                      on ? 'bg-[#7c5cff] text-white' : 'border border-white/20 text-transparent'
                    }`}
                  >
                    {on ? order : ''}
                  </span>
                  <Thumb path={p} size={96} className="h-8 w-14 shrink-0 rounded bg-black/40 object-cover" />
                  <span className="min-w-0 flex-1 truncate">
                    {clipName(n)}
                    {/* 提示词摘要：同名节点没了之后，靠这句才能认出「是哪个视频」 */}
                    {(() => {
                      const hint = (c.job?.prompt ?? n.video?.prompt ?? '').trim().slice(0, 42)
                      return hint ? <span className="ml-1 text-white/30">{hint}</span> : null
                    })()}
                  </span>
                  {tail && <span className="shrink-0 tabular-nums text-[9px] text-white/30">{tail}</span>}
                  <span className="shrink-0 text-[9px] text-white/25">{n.kind === 'swap' ? '换脸' : '视频'}</span>
                </button>
              )
            })}
            <div className="flex items-center gap-1.5 pt-1">
              <button
                className="h-6 flex-1 rounded-md bg-white/8 text-[11px] text-white/80 hover:bg-white/14 disabled:opacity-40"
                disabled={busy || sel.length < 2}
                onClick={() => void doConcat()}
              >
                {busy ? '拼接中…' : `拼接 ${sel.length} 段`}
              </button>
              <button className="h-6 rounded-md px-2 text-[11px] text-white/40 hover:bg-white/8" onClick={() => setSel([])}>
                清空
              </button>
            </div>
            <div className="px-0.5 text-[9.5px] leading-relaxed text-white/25">
              按序号顺序拼接（取消再勾选可调整先后）；缩略图取自片段首帧。无损流拷贝优先，参数不一致时自动重编码。
            </div>
            </div>
          </div>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 border-t border-white/8 p-2">
        <button
          className="flex h-7 flex-1 items-center justify-center gap-1 rounded-lg bg-white/8 text-[11.5px] text-white/80 hover:bg-white/12 disabled:opacity-40"
          disabled={busy}
          onClick={() => void act(() => window.api.tela.queuePause(!snap?.paused))}
        >
          {snap?.paused ? '恢复队列' : '暂停队列'}
        </button>
        <button
          className="flex h-7 items-center justify-center gap-1 rounded-lg bg-rose-500/15 px-2.5 text-[11.5px] text-rose-300/90 hover:bg-rose-500/25 disabled:opacity-40"
          disabled={busy || pending.length === 0}
          onClick={() => void act(() => window.api.tela.queueClear())}
        >
          清空
        </button>
      </div>
    </div>
  )
}