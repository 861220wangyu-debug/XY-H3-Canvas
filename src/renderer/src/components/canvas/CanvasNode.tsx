import React, { useRef, useState } from 'react'
import { Icon } from '../Icon'
import { assetUrl } from '../../lib/store'
import { DIRECTOR_ENABLED } from '../../lib/features'
import { Thumb } from '../Thumb'
import type { ImageNodeData, VideoNodeData } from '../ParamPanels'
import type { DirectorState } from '../director/DirectorScene'
import type { NodeGen } from '@shared/types'

export type NodeKind =
  | 'text'
  | 'script'
  | 'image'
  | 'video'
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
  /** 导演台场景数据 */
  director?: DirectorState
  /** 导演台渲染的缩略图（dataURL） */
  directorThumb?: string
  /** 选中的自定义工作流 id（空 = 内置） */
  workflowId?: string
  /** Config 节点：生成模式（image/video）与批量张数（infinite-canvas Config 枢纽） */
  genMode?: 'image' | 'video'
  genCount?: number
  /** Tela 生成参数（节点级覆盖全局默认值） */
  tela?: NodeGen
  /** 最近一次生成的后端耗时（秒），用于节点右上角展示 */
  genElapsedSec?: number
}

export const KIND_META: Record<NodeKind, { icon: string; label: string; ratio: number; width: number }> = {
  text: { icon: 'chat', label: '文本节点', ratio: 0.62, width: 320 },
  script: { icon: 'film', label: '脚本节点', ratio: 0.62, width: 320 },
  image: { icon: 'image', label: '图片节点', ratio: 0.62, width: 320 },
  video: { icon: 'video', label: '视频节点', ratio: 0.62, width: 320 },
  director: { icon: 'compass', label: '导演台', ratio: 0.78, width: 360 },
  editor: { icon: 'scissors', label: '剪辑器', ratio: 0.62, width: 320 },
  audio: { icon: 'audio', label: '音频节点', ratio: 0.62, width: 320 },
  asset: { icon: 'folder', label: '素材节点', ratio: 0.7, width: 280 },
  config: { icon: 'grid', label: '生成配置', ratio: 0.55, width: 300 },
  upscale: { icon: 'maximize', label: '超分', ratio: 0.62, width: 320 }
}

/** 节点本体（标题 + 预览 + 连接点）。控制面板由 NodePanel 在缩放层外渲染。 */
export function NodeCard({
  node,
  selected,
  multi,
  upstream,
  preview,
  onPointerDown,
  onSelect,
  onDelete,
  onStartLink,
  onOpenDirector,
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
  onOpenDirector: () => void
  /** 卡片内文本过长时打开叠层大编辑器 */
  onEditText?: () => void
  /** 右下角全屏查看生成结果 */
  onFullscreen?: () => void
  /** 视频节点：用本段尾帧接着拍下一段 */
  onExtend?: () => void
}): JSX.Element {
  const meta = KIND_META[node.kind]
  const hasContent = !!node.assetPath
  const [playing, setPlaying] = useState(false)
  const [previewRatio, setPreviewRatio] = useState<number | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const baseH = hasContent && node.assetWidth && node.assetHeight ? node.w * (node.assetHeight / node.assetWidth) : node.h || node.w * meta.ratio
  // 生成中按预览帧的真实画幅撑开节点，避免新画幅被旧框挤压
  const h = preview && previewRatio ? node.w * previewRatio : baseH
  const isBusy = node.status === 'running'

  return (
    <div style={{ left: node.x, top: node.y, width: node.w, zIndex: selected ? 40 : 10 + node.seq }} className="absolute">
      <div className="group/title mb-1.5 flex h-[24px] cursor-move items-center gap-1.5 px-1" onPointerDown={onPointerDown}>
        <Icon name={meta.icon} size={12} className="text-white/45" />
        <span className="text-[12px] text-white/40">{meta.label} {node.seq}</span>
        {isBusy && <span className="ml-auto text-[11px] text-[#13d5ff]">{Math.round((node.progress ?? 0) * 100)}%</span>}
        {node.status === 'error' && <span className="ml-auto text-[11px] text-rose-400">失败</span>}
      </div>

      <div className="group relative" style={{ height: h }}>
        {/* 生成时长徽标：节点右上角（最近一次后端耗时） */}
        {typeof node.genElapsedSec === 'number' && node.genElapsedSec > 0 && (
          <span className="pointer-events-none absolute right-1.5 top-1.5 z-10 rounded bg-black/65 px-1.5 py-0.5 text-[10px] tabular-nums text-white/75 backdrop-blur-sm">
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
                className="pointer-events-none h-full w-full object-contain"
                style={{ imageRendering: 'pixelated' }}
                draggable={false}
                onLoad={(e) => {
                  const t = e.currentTarget
                  if (t.naturalWidth && t.naturalHeight) setPreviewRatio(t.naturalHeight / t.naturalWidth)
                }}
              />
              <span className="absolute left-1.5 top-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-[#4df2c8]">
                Tela 预览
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
          ) : node.directorThumb ? (
            <img src={node.directorThumb} className="pointer-events-none h-full w-full object-contain" draggable={false} />
          ) : node.kind === 'director' ? (
            <DirectorPlaceholder onOpen={onOpenDirector} />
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

          {/* Tela 生成中预览已在上面顶替内容区，这里不再叠一层 */}

          {/* 上游引用预览：连线进来且自己没有内容时，铺满显示上游内容（LibTV 连线即引用） */}
          {!node.assetPath && (upstream?.length ?? 0) > 0 && (
            <div className="pointer-events-none absolute inset-0">
              {(upstream ?? []).slice(0, 1).map((u, i) =>
                /\.(mp4|mov|webm|mkv)$/i.test(u) ? (
                  <video key={i} src={assetUrl(u)} muted className="h-full w-full bg-black/30 object-contain opacity-85" preload="metadata" />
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
          {(node.assetPath || node.directorThumb) && onFullscreen && (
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

function DirectorPlaceholder({ onOpen }: { onOpen: () => void }): JSX.Element {
  return (
    <div className="relative h-full w-full bg-gradient-to-b from-[#101014] to-[#0a0a0d]">
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <div className="mb-1 text-[10px] text-white/35">角色A</div>
        <div className="relative h-[62px] w-[26px]">
          <div className="absolute left-1/2 top-0 h-3 w-3 -translate-x-1/2 rounded-full bg-[#2a5fd4]" />
          <div className="absolute left-1/2 top-3 h-7 w-[18px] -translate-x-1/2 rounded-[3px] bg-[#2a5fd4]" />
          <div className="absolute left-[2px] top-4 h-5 w-[5px] rounded bg-[#2a5fd4]" />
          <div className="absolute right-[2px] top-4 h-5 w-[5px] rounded bg-[#2a5fd4]" />
          <div className="absolute left-[7px] top-[38px] h-6 w-[4px] rounded bg-[#2a5fd4]" />
          <div className="absolute right-[7px] top-[38px] h-6 w-[4px] rounded bg-[#2a5fd4]" />
        </div>
        {DIRECTOR_ENABLED ? (
          <button
            onClick={(e) => {
              e.stopPropagation()
              onOpen()
            }}
            className="mt-3 rounded-lg bg-white/10 px-3 py-1.5 text-[12px] text-white/80 hover:bg-white/[0.16]"
          >
            打开导演台
          </button>
        ) : (
          <div className="mt-3 rounded-lg bg-white/[0.04] px-3 py-1.5 text-[11px] text-white/30">导演台暂未开放</div>
        )}
      </div>
    </div>
  )
}
