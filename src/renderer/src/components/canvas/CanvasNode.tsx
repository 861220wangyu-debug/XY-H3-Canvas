import React, { useRef, useState } from 'react'
import { Icon } from '../Icon'
import { assetUrl } from '../../lib/store'
import { Thumb } from '../Thumb'
import type { ImageNodeData, VideoNodeData } from '../ParamPanels'
import type { NodeGen } from '@shared/types'

export type NodeKind =
  | 'text'
  | 'script'
  | 'image'
  | 'video'
  /** 历史类型：3D 导演台已从项目移除，仅用于兼容老画布里的残留节点 */
  | 'director'
  | 'editor'
  | 'audio'
  | 'asset'
  | 'config'
  | 'upscale'

export interface CanvasNodeData {
  id: string
  kind: NodeKind
  x: number
  y: number
  w: number
  h: number
  seq: number
  status?: 'idle' | 'running' | 'done' | 'error'
  progress?: number
  /** 后端进度原文（step 3/4 · 34s），进度百分比不动时靠它证明任务还在跑 */
  progressText?: string
  assetPath?: string
  /** 节点内容的显示名（上传文件名），无则显示「图片节点 N」 */
  assetName?: string
  /** 节点内容原始像素尺寸，用于按比例自动缩放节点 */
  assetWidth?: number
  assetHeight?: number
  text?: string
  image?: ImageNodeData
  video?: VideoNodeData
  error?: string
  showParams?: boolean
  /** 视觉预设：style / color / composition / rhythm / camera */
  vision?: Record<string, string | undefined>
  /** 节点级参考图（本地绝对路径） */
  refs?: string[]
  /** 提示词 @ 引用的 chip 列表（按出现顺序，与 {{Image N}} 占位符一一对应） */
  mentions?: Array<{ nodeId: string; type: 'image' | 'video' | 'audio' | 'text'; label: string; path?: string }>
  /** 最近一次提交的 ComfyUI 任务 id（重启后对账用） */
  jobId?: string
  /** 选中的自定义工作流 id（空 = 内置） */
  workflowId?: string
  /** Config 节点：生成模式（image/video）与批量张数（infinite-canvas Config 枢纽） */
  genMode?: 'image' | 'video'
  genCount?: number
  /** Tela 生成参数（节点级覆盖全局默认值） */
  tela?: NodeGen
  /** 最近一次生成的后端耗时（秒），用于节点右上角展示 */
  genElapsedSec?: number
  /** 后端实际解析出的总步数（蒸馏/加速底座与面板填的步数不一致时以此为准） */
  genStepsTotal?: number
}

export const KIND_META: Record<NodeKind, { icon: string; label: string; ratio: number; width: number }> = {
  text: { icon: 'chat', label: '文本节点', ratio: 0.62, width: 320 },
  script: { icon: 'film', label: '脚本节点', ratio: 0.62, width: 320 },
  image: { icon: 'image', label: '图片节点', ratio: 9 / 16, width: 340 },
  video: { icon: 'video', label: '视频节点', ratio: 9 / 16, width: 340 },
  director: { icon: 'compass', label: '导演台（已移除）', ratio: 0.78, width: 360 },
  editor: { icon: 'scissors', label: '剪辑器', ratio: 0.62, width: 320 },
  audio: { icon: 'audio', label: '音频节点', ratio: 0.62, width: 320 },
  asset: { icon: 'folder', label: '素材节点', ratio: 0.7, width: 280 },
  config: { icon: 'grid', label: '生成配置', ratio: 0.55, width: 300 },
  upscale: { icon: 'maximize', label: '超分', ratio: 9 / 16, width: 340 }
}

/** 节点本体（标题 + 预览 + 连接点）。控制面板由 NodePanel 在缩放层外渲染。 */
function NodeCardBase({
  node,
  selected,
  multi,
  upstream,
  preview,
  onPointerDown,
  onSelect,
  onDelete,
  onStartLink,
  onEditText,
  onFullscreen,
  onExtend
}: {
  node: CanvasNodeData
  selected: boolean
  /** 框选中的批量选中态 */
  multi?: boolean
  /** 上游连线节点的内容（本地路径），用于引用预览 */
  upstream?: string[]
  /** Tela 生成中的实时预览帧（data:image/png;base64） */
  preview?: string
  onPointerDown: (e: React.PointerEvent) => void
  onSelect: () => void
  onDelete: () => void
  onStartLink: (side: 'left' | 'right', e: React.PointerEvent) => void
  /** 卡片内文本过长时打开叠层大编辑器 */
  onEditText?: () => void
  /** 右下角全屏查看生成结果 */
  onFullscreen?: () => void
  /** 视频节点：用本段尾帧接着拍下一段 */
  onExtend?: () => void
}): JSX.Element {
  const meta = KIND_META[node.kind]
  const [playing, setPlaying] = useState(false)
  /** 失败详情默认收起：标题行只占一个标签，点开才展开全文（错误常有 3~5 行） */
  const [errOpen, setErrOpen] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  // 节点宽统一（340），高度按素材自身宽高比算：同比例的素材不管原分辨率多大，落在画布上一样大。
  const h = node.assetWidth && node.assetHeight ? node.w * (node.assetHeight / node.assetWidth) : node.h || node.w * meta.ratio
  const isBusy = node.status === 'running'

  return (
    <div style={{ left: node.x, top: node.y, width: node.w, zIndex: selected ? 40 : 10 + node.seq }} className="absolute">
      <div className="group/title mb-1.5 flex h-[24px] cursor-move items-center gap-1.5 px-1" onPointerDown={onPointerDown}>
        <Icon name={meta.icon} size={12} className="text-white/45" />
        <span className="text-[12px] text-white/40">{meta.label} {node.seq}</span>
        {isBusy && (
          <span
            className="ml-auto min-w-0 max-w-[62%] truncate text-right text-[11px] tabular-nums text-[#13d5ff]"
            title={node.progressText}
          >
            {node.progressText || `${Math.round((node.progress ?? 0) * 100)}%`}
            {typeof node.genStepsTotal === 'number' && node.genStepsTotal > 0 ? ` · ${node.genStepsTotal}步` : ''}
          </span>
        )}
        {node.status === 'error' && (
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onSelect()
              setErrOpen((v) => !v)
            }}
            title={node.error || '任务失败，后端没有返回原因'}
            className="ml-auto shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10.5px] text-rose-300 hover:bg-rose-500/25 hover:text-rose-200"
          >
            失败{node.error ? (errOpen ? ' ·收起' : ' ·原因') : ''}
          </button>
        )}
      </div>

      <div className="group relative" style={{ height: h }}>
        {/* 节点尺寸由素材比例统一决定，不再提供手动缩放手柄 */}
        {/* 生成时长徽标：节点右上角（最近一次后端耗时） */}
        {typeof node.genElapsedSec === 'number' && node.genElapsedSec > 0 && (
          <span className="pointer-events-none absolute right-1.5 top-1.5 z-10 rounded bg-black/65 px-1.5 py-0.5 text-[10px] tabular-nums text-white/75 backdrop-blur-sm">
            {typeof node.genStepsTotal === 'number' && node.genStepsTotal > 0 ? `${node.genStepsTotal}步 · ` : ''}
            {node.genElapsedSec >= 60
              ? `${Math.floor(node.genElapsedSec / 60)}分${Math.round(node.genElapsedSec % 60)}秒`
              : `${Math.round(node.genElapsedSec)}秒`}
          </span>
        )}
        <div
          onPointerDown={onPointerDown}
          onClick={onSelect}
          className={`h-full w-full cursor-move overflow-hidden rounded-[10px] border bg-[#1c1c1c] transition-colors ${
            selected ? 'border-white/80' : multi ? 'border-[#13d5ff]/70' : 'border-white/12 hover:border-white/25'
          }`}
        >
          {/* 生成中：预览直接顶替内容区，旧图不再垫在下面（否则两张不同画幅的图叠在一起） */}
          {preview ? (
            <div className="relative h-full w-full bg-[#0f0f0f]">
              <img
                src={preview}
                // object-cover：按比例裁切铺满。object-fill 会把帧拉伸到节点框，
                // 帧比例和节点比例差一点就变成"一会拉长一会压扁"
                className="pointer-events-none h-full w-full object-cover"
                style={{ imageRendering: 'auto' }}
                draggable={false}
              />
              <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-[#4df2c8]">
                <span className="h-1 w-1 animate-pulse rounded-full bg-[#4df2c8]" />
                TAEH3 实时预览
              </span>
            </div>
          ) : node.assetPath ? (
            node.kind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(node.assetPath) ? (
              <>
                {/* 播放/拖动职责分离：video 不再吃指针事件（长按任意处拖节点）；
                    只有中间的播放按钮负责播放，再次点击暂停 */}
                <video
                  ref={videoRef}
                  src={assetUrl(node.assetPath)}
                  className="pointer-events-none h-full w-full bg-black/40 object-contain"
                  loop
                  muted
                  playsInline
                  preload="metadata"
                  onPlay={() => setPlaying(true)}
                  onPause={() => setPlaying(false)}
                />
                <button
                  data-nodrag
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    const v = videoRef.current
                    if (!v) return
                    if (v.paused) void v.play().catch(() => undefined)
                    else v.pause()
                  }}
                  title={playing ? '暂停' : '播放'}
                  className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white/90 backdrop-blur-sm transition-opacity hover:bg-black/70"
                >
                  <Icon name={playing ? 'pause' : 'play'} size={16} />
                </button>
              </>
            ) : (
              <Thumb path={node.assetPath} size={720} className="pointer-events-none h-full w-full bg-black/40 object-contain" />
            )
          ) : node.kind === 'text' || node.kind === 'script' ? (
            <div className="relative h-full">
              <div
                className="scroll-area h-full overflow-y-auto p-3 text-[12px] leading-relaxed text-white/50"
                onWheel={(e) => e.stopPropagation()}
              >
                {node.text || <span className="text-white/20">点击输入文本…</span>}
              </div>
              {/* 常驻「编辑」入口：文本节点卡片右上角，打开叠层大编辑 */}
              <button
                data-nodrag
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation()
                  onSelect()
                  onEditText?.()
                }}
                title="打开大编辑器"
                className="absolute right-1.5 top-1.5 flex h-6 items-center gap-1 rounded-md bg-black/55 px-2 text-[10.5px] text-white/70 backdrop-blur-sm hover:bg-black/75 hover:text-white"
              >
                <Icon name="maximize" size={10} />
                编辑
              </button>
            </div>
          ) : (
            <EmptyPlaceholder kind={node.kind} />
          )}

          {isBusy && (
            <div className="absolute inset-x-0 bottom-0 h-[2px] bg-white/15">
              <div className="h-full bg-[#13d5ff] transition-all" style={{ width: `${Math.round((node.progress ?? 0) * 100)}%` }} />
            </div>
          )}

          {/* 首帧还没到的那几秒：说清楚现在画面是参考图，别让人以为预览坏了 */}
          {isBusy && !preview && (node.kind === 'video' || node.kind === 'image') && (
            <span className="pointer-events-none absolute bottom-2 right-1.5 rounded bg-black/60 px-1.5 py-0.5 text-[10px] text-white/55">
              等待 TAEH3 首帧…
            </span>
          )}

          {/* Tela 生成中预览已在上面顶替内容区，这里不再叠一层 */}

          {/* 上游引用预览：连线进来且自己没有内容时，铺满显示上游内容（LibTV 连线即引用）。
              生成中已有 Tela 实时帧时让位，否则实时预览会被这张静态参考图盖住 */}
          {!preview && !node.assetPath && (upstream?.length ?? 0) > 0 && (
            <div className="pointer-events-none absolute inset-0">
              {(upstream ?? []).slice(0, 1).map((u, i) =>
                /\.(mp4|mov|webm|mkv)$/i.test(u) ? (
                  // 视频只挂首帧海报（Thumb 会让主进程抽帧），不挂 <video>：画布上几十个 video 元素会拖死合成
                  <Thumb key={i} path={u} size={720} className="h-full w-full bg-black/30 object-contain opacity-85" />
                ) : (
                  <Thumb key={i} path={u} size={720} className="h-full w-full bg-black/30 object-contain opacity-85" />
                )
              )}
              <div className="absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-[#13d5ff]">引用上游</div>
            </div>
          )}
        </div>

        {/* 视频续拍：取本段最后一帧，接到下一段的首帧 */}
          {node.kind === 'video' && node.assetPath && onExtend && (
            <button
              data-nodrag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onSelect()
                onExtend()
              }}
              title="用这一段的尾帧接着拍下一段"
              className="absolute bottom-1.5 right-10 z-10 flex h-7 items-center gap-1 rounded-md bg-black/60 px-2 text-[11px] text-white/80 opacity-85 backdrop-blur-sm transition-all hover:scale-105 hover:bg-black/80 hover:text-white"
            >
              续拍
            </button>
          )}

          {/* 右下角全屏：按原始画幅观看生成结果 */}
          {(node.assetPath) && onFullscreen && (
            <button
              data-nodrag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onSelect()
                onFullscreen()
              }}
              title="全屏查看"
              className="absolute bottom-1.5 right-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-white/80 opacity-85 backdrop-blur-sm transition-all hover:scale-105 hover:bg-black/80 hover:text-white"
            >
              <Icon name="maximize" size={12} />
            </button>
          )}

          {/* 连接点与外层同高，top-1/2 = 预览区垂直中心，与连线算法一致 */}
        <Handle side="left" active={selected} onStart={(e) => onStartLink('left', e)} />
        <Handle side="right" active={selected} onStart={(e) => onStartLink('right', e)} />
      </div>

      {/* 失败详情：后端原话（已由主进程压成一句人话）+ 可复制 */}
      {node.status === 'error' && errOpen && (
        <div
          data-nodrag
          onPointerDown={(e) => e.stopPropagation()}
          onWheel={(e) => e.stopPropagation()}
          className="mt-1.5 max-h-36 overflow-auto whitespace-pre-wrap break-words rounded-md border border-rose-400/30 bg-rose-500/10 px-2 py-1.5 text-[10.5px] leading-relaxed text-rose-200"
        >
          <div className="mb-1 flex items-center gap-1.5">
            <span className="text-[9.5px] text-rose-300/70">失败原因</span>
            <button
              className="ml-auto rounded bg-white/10 px-1.5 py-0.5 text-[9.5px] text-white/70 hover:bg-white/20"
              onClick={(e) => {
                e.stopPropagation()
                void navigator.clipboard.writeText(node.error ?? '')
              }}
            >
              复制
            </button>
          </div>
          {node.error || '任务失败，后端没有返回原因（可到「队列」里看这条任务的日志）'}
        </div>
      )}
    </div>
  )
}

function Handle({
  side,
  active,
  onStart
}: {
  side: 'left' | 'right'
  active: boolean
  onStart: (e: React.PointerEvent) => void
}): JSX.Element {
  return (
    <button
      onPointerDown={(e) => {
        e.stopPropagation()
        onStart(e)
      }}
      title={side === 'left' ? '输入' : '输出'}
      className={`absolute top-1/2 flex h-[22px] w-[22px] -translate-y-1/2 items-center justify-center rounded-full border transition-opacity ${
        side === 'left' ? '-left-[11px]' : '-right-[11px]'
      } ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'} border-white/15 bg-[#2a2a2a] text-white/70 hover:border-white/40 hover:text-white`}    >
      <Icon name="plus" size={12} />
    </button>
  )
}

function EmptyPlaceholder({ kind }: { kind: NodeKind }): JSX.Element {
  const tries: Record<string, Array<{ icon: string; label: string }>> = {
    image: [
      { icon: 'upload', label: '图生图' },
      { icon: 'image', label: '图片高清' }
    ],
    video: [
      { icon: 'layers', label: '首尾帧生成视频' },
      { icon: 'wand', label: '首帧生成视频' }
    ],
    upscale: [
      { icon: 'maximize', label: '连入图片 → 2× 放大' },
      { icon: 'video', label: '连入视频 → 时序超分' }
    ]
  }
  if (kind === 'director') {
    return (
      <div className="relative flex h-full w-full flex-col items-center justify-center gap-1.5 text-white/25">
        <Icon name="compass" size={24} />
        <div className="text-[11px]">该节点类型已移除</div>
      </div>
    )
  }
  if (kind === 'config') {
    return (
      <div className="relative h-full w-full">
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-white/25">
          <Icon name="grid" size={26} />
          <div className="text-[11px]">接入上游素材 → 生成</div>
        </div>
      </div>
    )
  }
  const list = tries[kind] ?? []
  return (
    <div className="relative h-full w-full">
      <div className="absolute inset-0 flex items-center justify-center text-white/20">
        <Icon name={kind === 'video' ? 'play' : 'image'} size={34} />
      </div>
      {list.length > 0 && (
        <div className="absolute bottom-3 left-3 space-y-1.5">
          <div className="text-[11px] text-white/30">尝试：</div>
          {list.map((t) => (
            <div key={t.label} className="flex items-center gap-1.5 text-[11.5px] text-white/45">
              <Icon name={t.icon} size={11} />
              {t.label}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

/** memo：画布状态一变（拖动、进度、其它节点改参数）父级会重渲染全部节点；
 *  这里只按「节点数据/选中态/预览帧/上游路径」判断，没变的节点直接跳过。 */
export const NodeCard = React.memo(NodeCardBase, (a, b) => {
  if (a.node !== b.node || a.selected !== b.selected || a.multi !== b.multi || a.preview !== b.preview) return false
  const ua = a.upstream ?? []
  const ub = b.upstream ?? []
  if (ua.length !== ub.length) return false
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false
  return true
})
