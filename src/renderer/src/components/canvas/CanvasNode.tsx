import React, { useEffect, useRef, useState } from 'react'
import { Icon } from '../Icon'
import { assetUrl } from '../../lib/store'
import { VIDEO_EXT, fitNodeSize } from '../../lib/media'
import { Thumb } from '../Thumb'
import type { ImageNodeData, VideoNodeData } from '../ParamPanels'
import type { NodeGen } from '@shared/types'

export type NodeKind =
  | 'text'
  | 'script'
  | 'image'
  /** fork 引擎图片节点：MOSS-Image / Krea 2（独立参数体系，不走 H3 那套） */
  | 'fork'
  | 'video'
  /** 历史类型：3D 导演台已从项目移除，仅用于兼容老画布里的残留节点 */
  | 'director'
  | 'editor'
  | 'audio'
  | 'asset'
  | 'config'
  | 'upscale'
  /** 对比节点：同一框内 A/B 两份素材，拖动分割线对比（类似 ComfyUI 的 Image Compare） */
  | 'compare'
  /** 人物替换节点：原视频 + 角色图 → 换人成片（Tela /api/generate/swap，ref2va / viggle） */
  | 'swap'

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
  /** 改图参考图里被取消勾选之外的保留集合（绝对路径）；空 = 全选 collectRefs 的结果 */
  refPick?: string[]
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
  /** 对比节点：A/B 两份素材（本地绝对路径），A 铺底、B 用分割线裁切叠在上面 */
  compare?: {
    a?: string
    b?: string
    aName?: string
    bName?: string
  }
  /** 编组 id：拖组的标题栏时组内节点一起移动（Ctrl+G 编组 / Ctrl+Shift+G 解组） */
  groupId?: string
  /** 组名：双击组标题栏可改，同一组的节点共享同一个名字 */
  groupName?: string
  /** 节点别名：标题行优先显示它（Agent 建图时写「S01 · 客栈夜雨」，人机都用这个名字沟通） */
  alias?: string
}

export const KIND_META: Record<NodeKind, { icon: string; label: string; ratio: number; width: number }> = {
  text: { icon: 'chat', label: '文本节点', ratio: 0.62, width: 320 },
  script: { icon: 'film', label: '脚本节点', ratio: 0.62, width: 320 },
  image: { icon: 'image', label: '图片节点', ratio: 9 / 16, width: 340 },
  fork: { icon: 'sparkle', label: 'MOSS/Krea 图片', ratio: 1, width: 340 },
  video: { icon: 'video', label: '视频节点', ratio: 9 / 16, width: 340 },
  director: { icon: 'compass', label: '导演台（已移除）', ratio: 0.78, width: 360 },
  editor: { icon: 'scissors', label: '剪辑器', ratio: 0.62, width: 320 },
  audio: { icon: 'audio', label: '音频节点', ratio: 0.62, width: 320 },
  asset: { icon: 'folder', label: '素材节点', ratio: 0.7, width: 280 },
  config: { icon: 'grid', label: '生成配置', ratio: 0.55, width: 300 },
  upscale: { icon: 'maximize', label: '超分', ratio: 9 / 16, width: 340 },
  compare: { icon: 'layers', label: '对比节点', ratio: 0.62, width: 340 },
  swap: { icon: 'wand', label: '人物替换', ratio: 9 / 16, width: 340 }
}

/** 节点本体（标题 + 预览 + 连接点）。控制面板由 NodePanel 在缩放层外渲染。 */
function NodeCardBase({
  node,
  selected,
  multi,
  upstream,
  preview,
  missing,
  missingRefs,
  onPointerDown,
  onSelect,
  onDelete,
  onStartLink,
  onComparePick,
  onCompareZoom,
  onEditText,
  onFullscreen,
  onExtend,
  flowMode = false
}: {
  node: CanvasNodeData
  selected: boolean
  /** 框选中的批量选中态 */
  multi?: boolean
  /** 上游连线节点的内容（本地路径），用于引用预览 */
  upstream?: string[]
  /** Tela 生成中的实时预览帧（data:image/png;base64） */
  preview?: string
  /** 节点主资产原始文件已被删除：保留节点，只显示替换/重新生成提示 */
  missing?: boolean
  /** 节点引用的参考资产中已失效的数量（主资产还在时用于提示） */
  missingRefs?: number
  onPointerDown?: (e: React.PointerEvent) => void
  onSelect?: (e?: React.MouseEvent) => void
  onDelete: () => void
  onStartLink?: (side: 'left' | 'right', e: React.PointerEvent) => void
  /** React Flow 宿主：定位交给节点层，不再使用旧画布的绝对坐标和自绘端口 */
  flowMode?: boolean
  /** 卡片内文本过长时打开叠层大编辑器 */
  onEditText?: () => void
  /** 右下角全屏查看生成结果 */
  onFullscreen?: () => void
  /** 视频节点：用本段尾帧接着拍下一段 */
  onExtend?: () => void
  /** 对比节点：选 A / 选 B 的素材 */
  onComparePick?: (slot: 'a' | 'b') => void
  /** 对比节点：打开原图放大对比（画布上只挂缩略图，原图在这个入口之后才解码） */
  onCompareZoom?: () => void
}): JSX.Element {
  const meta = KIND_META[node.kind]
  const [playing, setPlaying] = useState(false)
  /** 视频节点默认只挂海报，点播放才挂 <video>：画布上十个 video 元素各自持有解码器和大纹理，
   *  它们才是拖动/缩放掉帧的主因，没播过的视频不该占显存。 */
  const [videoOn, setVideoOn] = useState(false)
  /** 失败详情默认收起：标题行只占一个标签，点开才展开全文（错误常有 3~5 行） */
  const [errOpen, setErrOpen] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    if (!videoOn) {
      setPlaying(false)
      return
    }
    void videoRef.current?.play().catch(() => undefined)
  }, [videoOn])
  // 节点宽统一（340），高度按素材自身宽高比算：同比例的素材不管原分辨率多大，落在画布上一样大。
  const isBusy = node.status === 'running'
  let frameW = node.w
  let h = node.assetWidth && node.assetHeight ? node.w * (node.assetHeight / node.assetWidth) : node.h || node.w * meta.ratio
  // 框体跟随所选画幅：生成中/排队中，或还没有真实产物尺寸（assetWidth/Height 缺失）时，
  // 按画布统一「最长边 340」规则定框（9:16 → 191×340、16:9 → 340×191），
  // 与加载归一化后的已生成节点同尺寸；不再出现 340×604 长条导致节点忽大忽小。
  const mediaLike =
    node.kind === 'image' ||
    node.kind === 'fork' ||
    node.kind === 'video' ||
    node.kind === 'swap' ||
    node.kind === 'upscale'
  const aspectPair = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(String(node.tela?.aspect ?? ''))
  if (mediaLike && aspectPair) {
    const aw = Number(aspectPair[1])
    const ah = Number(aspectPair[2])
    if (aw > 0 && ah > 0 && (isBusy || !(node.assetWidth && node.assetHeight))) {
      const fit = fitNodeSize(aw, ah)
      frameW = fit.w
      h = fit.h
    }
  }
  // 进度环：0..1 归一，跑满一圈即 100%；圆角半径跟节点框对齐，矮节点自动收小
  const pct = Math.max(0, Math.min(1, node.progress ?? 0))
  const ringR = Math.max(2, Math.min(9, Math.min(frameW, h) / 2 - 2))

  return (
    <div
      style={
        flowMode
          ? { position: 'relative', width: frameW }
          : { left: node.x, top: node.y, width: frameW, zIndex: selected ? 40 : 10 + node.seq }
      }
      className={flowMode ? 'h3-flow-cardwrap' : 'absolute'}
    >
      <div
        className={`group/title mb-1.5 flex h-[24px] cursor-move items-center gap-1.5 px-1${flowMode ? ' h3-flow-head' : ''}`}
        onPointerDown={flowMode ? undefined : onPointerDown}
      >
        <Icon name={meta.icon} size={12} className="text-white/45" />
        <span className={`truncate text-[12px] ${node.alias ? 'text-white/55' : 'text-white/40'}`} title={node.alias}>
          {node.alias || `${meta.label} ${node.seq}`}
        </span>
        {isBusy && (
          <span
            className="ml-auto min-w-0 max-w-[72%] truncate text-right text-[11px] tabular-nums text-[#13d5ff]"
            title={node.progressText}
          >
            {`${Math.round(pct * 100)}%`}
            {node.progressText
              ? ` · ${node.progressText}`
              : typeof node.genStepsTotal === 'number' && node.genStepsTotal > 0
                ? ` · ${node.genStepsTotal}步`
                : ''}
          </span>
        )}
        {!!missingRefs && missingRefs > 0 && !missing && !isBusy && node.status !== 'error' && (
          <span
            className="ml-auto shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300"
            title={`有 ${missingRefs} 个参考资产原始文件已删除，需要替换或重新生成`}
          >
            引用资产已删除
          </span>
        )}
        {node.status === 'error' && (
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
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
          <span className="pointer-events-none absolute right-1.5 top-1.5 z-10 rounded bg-black/65 px-1.5 py-0.5 text-[10px] tabular-nums text-white/75">
            {typeof node.genStepsTotal === 'number' && node.genStepsTotal > 0 ? `${node.genStepsTotal}步 · ` : ''}
            {node.genElapsedSec >= 60
              ? `${Math.floor(node.genElapsedSec / 60)}分${Math.round(node.genElapsedSec % 60)}秒`
              : `${Math.round(node.genElapsedSec)}秒`}
          </span>
        )}
        <div
          onPointerDown={flowMode ? undefined : onPointerDown}
          onClick={flowMode ? undefined : onSelect}
          className={`h-full w-full cursor-move overflow-hidden rounded-2xl border bg-[#0f1118] transition-[border-color,box-shadow] duration-200${flowMode ? ` h3-flow-card${selected ? ' is-selected' : multi ? ' is-multi' : ''}` : ''} ${
            selected
              ? 'border-white/90 shadow-[0_0_0_1px_rgba(255,255,255,.55),0_0_28px_rgba(139,108,255,.38)]'
              : multi
                ? 'border-[#35e6c2]/70 shadow-[0_0_20px_rgba(53,230,194,.22)]'
                : 'border-white/10 shadow-[0_10px_26px_rgba(0,0,0,.30)] hover:border-white/25'
          } ${isBusy ? 'node-running' : ''} ${node.status === 'error' ? 'node-error' : ''} ${node.status === 'done' && !selected ? 'node-done' : ''}`}
        >
          {/* 对比节点：A 铺底，B 按分割线裁切叠在上面；没手动选就用上游连进来的产物 */}
          {node.kind === 'compare' ? (
            <CompareStage node={node} upstream={upstream} onPick={onComparePick} onZoom={onCompareZoom} />
          ) : preview ? (
            <div className="relative h-full w-full bg-[#0f0f0f]">
              <img
                src={preview}
                // object-cover：按比例裁切铺满。object-fill 会把帧拉伸到节点框，
                // 帧比例和节点比例差一点就变成"一会拉长一会压扁"
                className="ui-preview-in pointer-events-none h-full w-full object-cover"
                style={{ imageRendering: 'auto' }}
                draggable={false}
              />
              <span className="absolute left-1.5 top-1.5 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-[#4df2c8]">
                <span className="h-1 w-1 animate-pulse rounded-full bg-[#4df2c8]" />
                TAEH3 实时预览
              </span>
            </div>
          ) : missing ? (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-[#1a1014] p-4 text-center">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-400/10 text-rose-200">
                <Icon name="alert" size={18} />
              </span>
              <div className="text-[12px] font-medium text-rose-100">资产已删除</div>
              <div className="text-[10.5px] leading-relaxed text-rose-200/70">原始文件不存在，需要替换或重新生成</div>
            </div>
          ) : node.assetPath ? (
            node.kind === 'video' || /\.(mp4|mov|webm|mkv)$/i.test(node.assetPath) ? (
              <>
                {/* 播放/拖动职责分离：video 不再吃指针事件（长按任意处拖节点）；
                    只有中间的播放按钮负责播放，再次点击暂停。
                    没播放过的视频只挂首帧海报——常驻的 <video> 会各占一个解码器和大纹理，
                    十个视频节点就能把拖动/缩放的帧率吃掉。 */}
                {videoOn ? (
                  <video
                    ref={videoRef}
                    src={assetUrl(node.assetPath)}
                    className="pointer-events-none h-full w-full bg-black/40 object-contain"
                    loop
                    muted
                    playsInline
                    preload="auto"
                    autoPlay
                    onPlay={() => setPlaying(true)}
                    onPause={() => setPlaying(false)}
                  />
                ) : (
                  <Thumb path={node.assetPath} size={720} className="pointer-events-none h-full w-full bg-black/40 object-contain" />
                )}
                <button
                  data-nodrag
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={(e) => {
                    e.stopPropagation()
                    if (!videoOn) {
                      setVideoOn(true)
                      return
                    }
                    const v = videoRef.current
                    if (!v) return
                    if (v.paused) void v.play().catch(() => undefined)
                    else v.pause()
                  }}
                  title={playing ? '暂停' : '播放'}
                  className="absolute left-1/2 top-1/2 flex h-10 w-10 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white/90 transition-opacity hover:bg-black/70"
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
                  onEditText?.()
                }}
                title="打开大编辑器"
                className="absolute right-1.5 top-1.5 flex h-6 items-center gap-1 rounded-md bg-black/55 px-2 text-[10.5px] text-white/70 hover:bg-black/75 hover:text-white"
              >
                <Icon name="maximize" size={10} />
                编辑
              </button>
            </div>
          ) : (
            <EmptyPlaceholder kind={node.kind} />
          )}

          {/* Tela 生成中预览已在上面顶替内容区，这里不再叠一层 */}

          {/* 上游引用预览：连线进来且自己没有内容时，铺满显示上游内容（LibTV 连线即引用）。
              生成中已有 Tela 实时帧时让位，否则实时预览会被这张静态参考图盖住。
              对比节点自己就画上游，不再叠这一层。 */}
          {node.kind !== 'compare' && !preview && !node.assetPath && (upstream?.length ?? 0) > 0 && (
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

        {/* 生成进度：沿节点框跑一圈（起点左上，顺时针走到起点即 100%）。
            不用底部横条——那条和圆角、1px 边框本来就对不齐，会露一截。 */}
        {isBusy && h > 24 && (
          <svg
            className="pointer-events-none absolute inset-0 z-20 overflow-visible"
            width={frameW}
            height={h}
            viewBox={`0 0 ${frameW} ${h}`}
            aria-hidden="true"
          >
            {/* 外圈光晕：同路径放大描边宽度、压低透明度 */}
            <rect
              x={0.5}
              y={0.5}
              width={frameW - 1}
              height={h - 1}
              rx={ringR}
              ry={ringR}
              fill="none"
              stroke="#13d5ff"
              strokeWidth={9}
              strokeOpacity={0.16}
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset={100 - pct * 100}
              style={{ transition: 'stroke-dashoffset 400ms linear' }}
            />
            {/* 中层：替掉原来的 drop-shadow 滤镜——滤镜每帧都要重算模糊，
                节点一多就在拖动/缩放时掉帧；用半透明描边叠出来的光晕效果几乎一样，但只画一次 */}
            <rect
              x={0.5}
              y={0.5}
              width={frameW - 1}
              height={h - 1}
              rx={ringR}
              ry={ringR}
              fill="none"
              stroke="#13d5ff"
              strokeWidth={5}
              strokeOpacity={0.4}
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset={100 - pct * 100}
              style={{ transition: 'stroke-dashoffset 400ms linear' }}
            />
            {/* 主描边 */}
            <rect
              x={0.5}
              y={0.5}
              width={frameW - 1}
              height={h - 1}
              rx={ringR}
              ry={ringR}
              fill="none"
              stroke="#13d5ff"
              strokeWidth={3}
              strokeLinecap="round"
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset={100 - pct * 100}
              style={{ transition: 'stroke-dashoffset 400ms linear' }}
            />
          </svg>
        )}

        {/* 视频续拍：取本段最后一帧，接到下一段的首帧 */}
          {node.kind === 'video' && node.assetPath && onExtend && (
            <button
              data-nodrag
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation()
                onExtend()
              }}
              title="用这一段的尾帧接着拍下一段"
              className="absolute bottom-1.5 right-10 z-10 flex h-7 items-center gap-1 rounded-md bg-black/60 px-2 text-[11px] text-white/80 opacity-85 transition-all hover:scale-105 hover:bg-black/80 hover:text-white"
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
                onFullscreen()
              }}
              title="全屏查看"
              className="absolute bottom-1.5 right-1.5 z-10 flex h-7 w-7 items-center justify-center rounded-md bg-black/60 text-white/80 opacity-85 transition-all hover:scale-105 hover:bg-black/80 hover:text-white"
            >
              <Icon name="maximize" size={12} />
            </button>
          )}

          {/* 连接点与外层同高，top-1/2 = 预览区垂直中心，与连线算法一致 */}
        {!flowMode && (
          <>
            <Handle side="left" active={selected} onStart={(e) => onStartLink?.('left', e)} />
            <Handle side="right" active={selected} onStart={(e) => onStartLink?.('right', e)} />
          </>
        )}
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
      className={`absolute top-1/2 flex h-[26px] w-[26px] -translate-y-1/2 items-center justify-center rounded-full border shadow-[0_2px_10px_rgba(0,0,0,.45)] transition-[opacity,scale,background-color,border-color,color] duration-150 ${
        side === 'left' ? '-left-[13px]' : '-right-[13px]'
      } ${
        active
          ? 'scale-100 border-[#35e6c2]/70 bg-[#152829] text-[#8ef7dd] opacity-100'
          : 'scale-90 border-white/20 bg-[#222532] text-white/75 opacity-0 group-hover:scale-100 group-hover:opacity-100 hover:border-[#35e6c2]/70 hover:text-[#8ef7dd]'
      }`}    >
      <Icon name="plus" size={12} />
    </button>
  )
}

function EmptyPlaceholder({ kind }: { kind: NodeKind }): JSX.Element {
  const tries: Record<string, Array<{ icon: string; label: string }>> = {
    fork: [{ icon: 'sparkle', label: '选底模 → 写提示词 → 生成' }],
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
    ],
    swap: [
      { icon: 'video', label: '连入视频 → 提供动作与镜头' },
      { icon: 'image', label: '连入角色图 → 新的主体' }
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
        <Icon name={kind === 'video' ? 'play' : kind === 'swap' ? 'wand' : 'image'} size={34} />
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

/** 对比节点：同一帧内 A/B 两份素材，拖动中线看差异（对齐 ComfyUI Image Compare 的用法）。
 *  - A 铺底、B 用 clip-path 从分割线往右叠上去，分割线本身可拖（不让画布跟着动）
 *  - 两边都是视频时，B 跟着 A 的播放进度走，避免一前一后像两段片子 */
function CompareStage({
  node,
  upstream,
  onPick,
  onZoom
}: {
  node: CanvasNodeData
  onPick?: (slot: 'a' | 'b') => void
  /** 打开原图放大对比 */
  onZoom?: () => void
  /** 上游连线节点的产物路径（按连线顺序），手动没选时直接拿来当 A/B */
  upstream?: string[]
}): JSX.Element {
  const [split, setSplit] = useState(50)
  /** 默认真帧不播放（见 media 里的注释），点 ▶ 才挂 <video> */
  const [playing, setPlaying] = useState(false)
  const boxRef = useRef<HTMLDivElement>(null)
  const aVid = useRef<HTMLVideoElement>(null)
  const bVid = useRef<HTMLVideoElement>(null)
  const dragging = useRef(false)
  const syncing = useRef(false)

  /** 手动选的素材优先；空出来的位置按连线顺序从上游取（第 1 条 → A，第 2 条 → B） */
  const manualA = node.compare?.a ?? ''
  const manualB = node.compare?.b ?? ''
  const up = upstream ?? []
  const a = manualA || up[0] || ''
  const aUp = !manualA && !!up[0]
  const upForB = aUp ? up[1] : up.find((p) => p && p !== a)
  const b = manualB || upForB || ''
  const bUp = !manualB && !!b
  const aIsVideo = VIDEO_EXT.test(a)
  const bIsVideo = VIDEO_EXT.test(b)
  const both = !!a && !!b

  /** 角标：手动选就显示文件名，来自上游就标出来，免得不知道画面是谁给的 */
  const tag = (slot: 'a' | 'b', path: string, manualName: string | undefined, fromUp: boolean): string => {
    if (!path) return slot.toUpperCase()
    const name = manualName ?? path.split(/[\\/]/).pop() ?? '素材'
    return `${slot.toUpperCase()} · ${fromUp ? '上游 ' : ''}${name}`
  }

  const setFromX = (clientX: number): void => {
    const r = boxRef.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    setSplit(Math.min(100, Math.max(0, ((clientX - r.left) / r.width) * 100)))
  }

  /** 把播放进度推给另一边；差得少就不动，避免每帧互相拉扯 */
  const syncTo = (from: HTMLVideoElement | null, to: HTMLVideoElement | null): void => {
    if (!from || !to || syncing.current) return
    if (Math.abs(to.currentTime - from.currentTime) < 0.25) return
    syncing.current = true
    try {
      to.currentTime = from.currentTime
    } catch {
      /* 元数据还没就绪，下一帧再对齐 */
    }
    syncing.current = false
  }

  /** 对比节点的两路画面一律走缩略图（和画布其他节点同一套规则）：
   *  - 图片不能直接挂原图：素材里 4K/8K 的 PNG 解码就是一张上百 MB 的纹理，两路叠起来拖动必掉帧
   *  - 视频默认只有首帧海报，点 ▶ 才挂 <video>；两个视频同时解码会拖死合成 */
  const media = (
    path: string,
    isVideo: boolean,
    ref: React.MutableRefObject<HTMLVideoElement | null>,
    syncFrom?: React.MutableRefObject<HTMLVideoElement | null>
  ): JSX.Element => {
    if (!isVideo || !playing) {
      return <Thumb path={path} size={720} className="pointer-events-none h-full w-full object-cover" />
    }
    return (
      <video
        ref={ref}
        src={assetUrl(path)}
        className="pointer-events-none h-full w-full object-cover"
        muted
        loop
        autoPlay
        playsInline
        onTimeUpdate={() => syncFrom && syncTo(ref.current, syncFrom.current)}
      />
    )
  }

  if (!a && !b) {
    return (
      <div className="relative flex h-full w-full flex-col items-center justify-center gap-2 bg-[#0f0f0f] text-white/30">
        <Icon name="layers" size={26} />
        <div className="text-[11px]">放两份素材到这里做对比</div>
        <div className="text-[10.5px] text-white/25">也可以从上游连两条线进来，按连线顺序自动排 A / B</div>
        <div className="flex gap-1.5">
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onPick?.('a')
            }}
            className="rounded bg-white/[0.07] px-2 py-1 text-[11px] text-white/70 hover:bg-white/15 hover:text-white"
          >
            选 A
          </button>
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onPick?.('b')
            }}
            className="rounded bg-white/[0.07] px-2 py-1 text-[11px] text-white/70 hover:bg-white/15 hover:text-white"
          >
            选 B
          </button>
        </div>
      </div>
    )
  }

  return (
    <div ref={boxRef} className="relative h-full w-full overflow-hidden bg-[#0f0f0f]">
      {a ? (
        <div className="absolute inset-0">{media(a, aIsVideo, aVid, bVid)}</div>
      ) : null}
      {/* B 层裁切用布局裁剪（定宽 + overflow:hidden），不用 clip-path：
          clip-path 会给节点建一个独立裁剪层，画布一缩放就要重算 cull rect，
          一个对比节点就足以让整块画布拖动变涩。 */}
      {b ? (
        <div className="absolute inset-y-0 left-0 overflow-hidden" style={{ width: `${split}%` }}>
          <div className="absolute left-0 top-0 h-full" style={{ width: node.w }}>
            {media(b, bIsVideo, bVid, aVid)}
          </div>
        </div>
      ) : null}

      {/* 角标：哪边是哪边，顺带露文件名 / 标出是上游来的 */}
      {a && (
        <span className="pointer-events-none absolute bottom-1.5 left-1.5 max-w-[46%] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white/80">
          {tag('a', a, node.compare?.aName, aUp)}
        </span>
      )}
      {b && (
        <span className="pointer-events-none absolute bottom-1.5 right-1.5 max-w-[46%] truncate rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white/80">
          {tag('b', b, node.compare?.bName, bUp)}
        </span>
      )}

      {/* 换素材：常显两个小圆点，省得找不到入口；有视频时多一个 ▶ 才真解码播放 */}
      <div className="absolute right-1.5 top-1.5 z-20 flex gap-1">
        {onZoom && (
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onZoom()
            }}
            title="放大对比原图（画布上只挂缩略图，这里才加载原图）"
            className="flex h-5 w-5 items-center justify-center rounded bg-black/60 text-white/60 hover:bg-black/85 hover:text-white"
          >
            <Icon name="maximize" size={11} />
          </button>
        )}
        {(aIsVideo || bIsVideo) && (
          <button
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              setPlaying((v) => !v)
            }}
            title={playing ? '停止播放（改动片对比时用首帧，省显卡）' : '播放真片对比（同时播两路视频，会吃显存）'}
            className={`flex h-5 w-5 items-center justify-center rounded text-[9px] ${
              playing ? 'bg-[#13d5ff]/25 text-[#13d5ff]' : 'bg-black/60 text-white/60 hover:bg-black/85 hover:text-white'
            }`}
          >
            {playing ? '■' : '▶'}
          </button>
        )}
        {(['a', 'b'] as const).map((slot) => (
          <button
            key={slot}
            data-nodrag
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation()
              onPick?.(slot)
            }}
            title={`换成 ${slot.toUpperCase()} 的素材`}
            className="flex h-5 w-5 items-center justify-center rounded bg-black/60 text-[10px] text-white/60 hover:bg-black/85 hover:text-white"
          >
            {slot === 'a' ? (a ? 'A' : '+A') : b ? 'B' : '+B'}
          </button>
        ))}
      </div>

      {/* 分割线 + 把手：只在两边都有素材时出现 */}
      {both && (
        <div
          data-nodrag
          onPointerDown={(e) => {
            e.stopPropagation()
            dragging.current = true
            ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
            setFromX(e.clientX)
          }}
          onPointerMove={(e) => {
            if (dragging.current) setFromX(e.clientX)
          }}
          onPointerUp={(e) => {
            dragging.current = false
            try {
              ;(e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId)
            } catch {
              /* 指针已释放 */
            }
          }}
          className="absolute inset-y-0 z-10 w-5 -translate-x-1/2 cursor-ew-resize"
          style={{ left: `${split}%` }}
        >
          <div className="absolute inset-y-0 left-1/2 w-[2px] -translate-x-1/2 bg-[#13d5ff]/85 shadow-[0_0_8px_rgba(19,213,255,.6)]" />
          <div className="absolute left-1/2 top-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-[#13d5ff]/70 bg-black/70 text-[10px] text-[#13d5ff]">
            ⇄
          </div>
        </div>
      )}
    </div>
  )
}

/** memo：画布状态一变（拖动、进度、其它节点改参数）父级会重渲染全部节点；
 *  这里只按「节点数据/选中态/预览帧/上游路径」判断，没变的节点直接跳过。 */
export const NodeCard = React.memo(NodeCardBase, (a, b) => {
  if (
    a.node !== b.node ||
    a.selected !== b.selected ||
    a.multi !== b.multi ||
    a.preview !== b.preview ||
    a.missing !== b.missing ||
    a.missingRefs !== b.missingRefs ||
    a.flowMode !== b.flowMode
  ) return false
  const ua = a.upstream ?? []
  const ub = b.upstream ?? []
  if (ua.length !== ub.length) return false
  for (let i = 0; i < ua.length; i++) if (ua[i] !== ub[i]) return false
  return true
})
