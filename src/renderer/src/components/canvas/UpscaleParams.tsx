import React from 'react'
import { Icon } from '../Icon'
import { useApp } from '../../lib/store'
import type { CanvasNodeData } from './CanvasNode'
import { resourceKindOf } from '../../lib/canvas-core'
import type { NodeGen } from '@shared/types'

const SEL = 'h-6 rounded-md border border-white/8 bg-white/[0.04] px-1.5 text-[11px] text-white/80 outline-none'
const NUM = `${SEL} w-14 tabular-nums`

/** Tela 引擎原生支持的超分模型（--upscaler 取值）；生成后超分也用这份清单 */
export const UPSCALERS: Array<{ id: string; label: string; hint: string; seedvr?: boolean }> = [
  { id: 'relayvsr', label: 'RelayVSR 2×', hint: '时序超分，速度快、显存友好，图片视频都吃' },
  { id: 'relayvsr-x2', label: 'RelayVSR 2×（强化）', hint: '同一模型，细节重建更激进' },
  { id: 'seedvr2-3b', label: 'SeedVR2 3B', hint: '扩散式超分，画质更好，速度慢、吃显存', seedvr: true },
  { id: 'seedvr2-7b', label: 'SeedVR2 7B', hint: '扩散式超分最大档，需要大显存', seedvr: true }
]

/**
 * 超分节点参数面板。
 * 不吃提示词：只把上游连进来的图片/视频原样交给 Tela 的 /api/generate/upscale，
 * 保留原帧率与原音轨（Tela 侧不注入 checkpoint / prompt）。
 */
export function UpscaleParams({
  node,
  onPatch,
  onRun,
  onCancel,
  onClose,
  upstreamNodes
}: {
  node: CanvasNodeData
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  /** 超分进行中点同一个按钮 → 中止任务 */
  onCancel?: () => void
  onClose: () => void
  upstreamNodes?: CanvasNodeData[]
}): JSX.Element {
  const gen = node.tela ?? {}
  const caps = useApp((s) => s.tela?.caps)
  const running = node.status === 'running'
  const upstream = (upstreamNodes ?? []).find(
    (n) => n.assetPath && (resourceKindOf(n) === 'image' || resourceKindOf(n) === 'video')
  )
  const upstreamKind = upstream ? resourceKindOf(upstream) : null
  const set = (patch: NodeGen): void => onPatch({ tela: { ...gen, ...patch } })

  const upscaler = gen.upscaler ?? 'relayvsr'
  const isSeed = !!UPSCALERS.find((u) => u.id === upscaler)?.seedvr
  const supported = caps?.upscaler !== false

  return (
    <div className="space-y-2.5">
      {/* 输入源 */}
      <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1.5">
        <Icon name="maximize" size={12} className="shrink-0 text-white/45" />
        {upstream ? (
          <>
            <span className="truncate text-[12px] text-white/70">{upstream.assetName ?? '上游内容'}</span>
            <span className="ml-auto shrink-0 text-[11.5px] text-white/40">
              {upstreamKind === 'video' ? '视频 · 保留音轨' : '图片'}
            </span>
          </>
        ) : (
          <span className="text-[12px] text-amber-300/80">把图片或视频节点连到本节点左侧，再点「开始超分」</span>
        )}
      </div>

      {!supported && (
        <div className="rounded-lg bg-rose-500/10 px-2.5 py-1.5 text-[11px] leading-relaxed text-rose-300/85">
          当前 Tela 引擎没报超分能力位（caps.upscaler=false），提交大概率会被引擎拒绝。到设置 → Tela 更新把引擎升到 v0.5.18+。
        </div>
      )}

      {/* 模型与倍率 */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[#7c5cff]/[0.07] px-2 py-1.5">
        <span className="flex items-center gap-1 text-[10.5px] font-medium text-[#b9aaff]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#4df2c8]" />
          超分
        </span>
        <select
          className={SEL}
          value={upscaler}
          title={UPSCALERS.find((u) => u.id === upscaler)?.hint}
          onChange={(e) => set({ upscaler: e.target.value })}
        >
          {UPSCALERS.map((u) => (
            <option key={u.id} value={u.id}>
              {u.label}
            </option>
          ))}
        </select>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          倍率
          <select className={SEL} value={String(gen.upscalerScale ?? 2)} onChange={(e) => set({ upscalerScale: Number(e.target.value) })}>
            {[2, 1.5, 3, 4].map((n) => (
              <option key={n} value={n}>
                ×{n}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="int8 显存占用低；bf16 画质略好但吃显存">
          量化
          <select className={SEL} value={gen.upscalerQuant ?? 'int8'} onChange={(e) => set({ upscalerQuant: e.target.value })}>
            <option value="int8">int8</option>
            <option value="bf16">bf16</option>
          </select>
        </label>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="色彩还原方式，减轻超分后的色偏">
          色彩
          <select className={SEL} value={gen.upscalerColorFix ?? 'lab'} onChange={(e) => set({ upscalerColorFix: e.target.value })}>
            <option value="lab">lab</option>
            <option value="wavelet">wavelet</option>
            <option value="adain">adain</option>
            <option value="off">关</option>
          </select>
        </label>
      </div>

      {/* 分模型微调（Tela 0.4.8 补齐的那批） */}
      <div className="flex flex-wrap items-center gap-1.5 px-0.5">
        {!isSeed && (
          <>
            <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="RelayVSR 锐度细节 0~1">
              锐度
              <input
                className={NUM}
                type="number"
                step={0.05}
                min={0}
                max={1}
                value={gen.upscalerDetail ?? 1}
                onChange={(e) => set({ upscalerDetail: Number(e.target.value) })}
              />
            </label>
            <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="RelayVSR 关键帧间隔（越小越稳，越慢）">
              关键帧
              <input
                className={NUM}
                type="number"
                min={1}
                value={gen.upscalerInterval ?? 15}
                onChange={(e) => set({ upscalerInterval: Number(e.target.value) })}
              />
            </label>
          </>
        )}
        <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="分块大小，0 = 不分块。显存不够报错时填 256 或 512">
          分块
          <input
            className={NUM}
            type="number"
            min={0}
            step={64}
            value={gen.upscalerTile ?? 0}
            onChange={(e) => set({ upscalerTile: Number(e.target.value) })}
          />
        </label>
        <label className="flex items-center gap-1 text-[10.5px] text-white/40">
          种子
          <input
            className={`${SEL} w-20 tabular-nums`}
            type="number"
            value={gen.seed ?? -1}
            onChange={(e) => set({ seed: Number(e.target.value) })}
          />
        </label>
        <select
          className={`${SEL} ml-auto`}
          value={String(gen.batchCount ?? 1)}
          title="连跑张数（Tela 侧排队）"
          onChange={(e) => set({ batchCount: Number(e.target.value) })}
        >
          {[1, 2, 3, 4, 6, 8, 10].map((n) => (
            <option key={n} value={n}>
              ×{n}
            </option>
          ))}
        </select>
      </div>

      {/* 高级：默认收起。SeedVR2 族才有意义；不动就走引擎默认值 */}
      <details className="rounded-lg bg-white/[0.03] px-2 py-1.5">
        <summary className="cursor-pointer text-[10.5px] text-white/45 hover:text-white/70">
          高级：分片重叠 / 时序噪声 / 视频封装
        </summary>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="SeedVR2 时序重叠帧数，越大越稳越慢；默认 2">
            时序重叠
            <input
              className={NUM}
              type="number"
              min={0}
              step={1}
              placeholder="2"
              value={gen.upscalerOverlap ?? ''}
              onChange={(e) => set({ upscalerOverlap: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="分块之间的重叠像素，默认 64；接缝可见时调大">
            分块重叠
            <input
              className={NUM}
              type="number"
              min={0}
              step={16}
              placeholder="64"
              value={gen.upscalerTileOverlap ?? ''}
              onChange={(e) => set({ upscalerTileOverlap: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="SeedVR2 noise_scale，默认 1.0；调低更干净、调高更锐">
            时序噪声
            <input
              className={NUM}
              type="number"
              min={0}
              step={0.05}
              placeholder="1.0"
              value={gen.upscalerNoise ?? ''}
              onChange={(e) => set({ upscalerNoise: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          </label>
          <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="一次处理的帧数批，0 = 自动；显存不够时调小">
            批大小
            <input
              className={NUM}
              type="number"
              min={0}
              step={1}
              placeholder="0 = 自动"
              value={gen.upscalerBatchSize ?? ''}
              onChange={(e) => set({ upscalerBatchSize: e.target.value === '' ? undefined : Number(e.target.value) })}
            />
          </label>
          {upstreamKind === 'video' && (
            <>
              <label className="flex items-center gap-1 text-[10.5px] text-white/40" title="重编码质量，越小画质越好体积越大；默认 16">
                CRF
                <input
                  className={NUM}
                  type="number"
                  min={0}
                  max={51}
                  step={1}
                  placeholder="16"
                  value={gen.upscalerCrf ?? ''}
                  onChange={(e) => set({ upscalerCrf: e.target.value === '' ? undefined : Number(e.target.value) })}
                />
              </label>
              <label className="flex items-center gap-1 text-[10.5px] text-white/40">
                像素格式
                <select
                  className={SEL}
                  value={gen.upscalerPixFmt ?? 'yuv420p'}
                  onChange={(e) => set({ upscalerPixFmt: e.target.value })}
                >
                  {['yuv420p', 'yuv444p', 'yuv420p10le'].map((v) => (
                    <option key={v} value={v}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}
        </div>
      </details>

      {/* 运行 */}
      <div className="flex items-center gap-1.5">
        <button
          onClick={running ? onCancel : onRun}
          disabled={running && !onCancel}
          title={running ? '点一下中止这次超分' : undefined}
          className={`group flex h-7 items-center gap-1.5 rounded-lg px-3 text-[12px] transition-colors ${
            running
              ? 'border border-white/15 bg-white/[0.06] text-white/70 hover:border-rose-400/50 hover:bg-rose-500/[0.12] hover:text-rose-200'
              : 'bg-[#13d5ff] text-black hover:bg-[#3fe0ff]'
          }`}
        >
          <Icon name={running ? 'clock' : 'play'} size={12} />
          {running ? `超分中 ${Math.round((node.progress ?? 0) * 100)}% · 取消` : '开始超分'}
        </button>
        {node.error && <span className="truncate text-[11px] text-rose-400">{node.error}</span>}
        <button
          className="ml-auto flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
          onClick={onClose}
          title="收起面板"
        >
          <Icon name="chevron" size={13} />
        </button>
      </div>
    </div>
  )
}