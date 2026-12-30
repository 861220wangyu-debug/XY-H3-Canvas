import React, { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'
import { Button } from '../ui'
import { assetUrl, useApp } from '../../lib/store'
import { MOTION_PRESETS } from '../../lib/motions'
import {
  IMAGE_COUNTS,
  IMAGE_SIZES,
  PROMPT_PRESETS,
  RATIO_TO_ASPECT,
  RATIOS,
  SIZE_TO_MP,
  VIDEO_COUNTS,
  VIDEO_LENS
} from './presets'
import { CAMERA_ANGLE_ITEMS, CAMERA_ITEMS, EFFECT_GROUPS, LIGHTING_ITEMS, SHOT_SIZE_ITEMS } from './effects'
import { ASPECT_RATIOS, aspectToSize } from './sizing'
import { AssetPicker } from './EffectsPanel'
import { PromptEditor, type MentionCandidate, type MentionChip } from './PromptEditor'
import { useAnimatedPresence } from '../../lib/useAnimatedPresence'
import { MaskEditor } from './MaskEditor'
import { ForkImageParams } from './ForkImageParams'
import { Thumb } from '../Thumb'
import { GenerateButton, MenuItem, MiniSelect, PillSelect, Popover, ToolButton } from './PanelControls'
import { TelaParams } from './TelaParams'
import { UpscaleParams } from './UpscaleParams'
import { SwapParams } from './SwapParams'
import { Select } from '../ui'
import { collectRefs, llmMissingHint, llmReady, optimizeNodePrompt, stripThink, callLlm } from '../../lib/ai'
import { clearRecipePatch } from '../../lib/recipe'
import { H3_MODE_LABEL, resolveH3Mode } from '@shared/h3'
import type { CanvasNodeData, NodeKind } from './CanvasNode'
import type { PromptHistoryEntry } from '@shared/types'

/** 运镜选择（视频节点主面板常驻）：左列 20 预设 + 右侧悬停视频预览，选中即生成时附加摄影提示词 */
function MotionPill({ value, onPick }: { value?: string; onPick: (v: string | undefined) => void }): JSX.Element {
  const [open, setOpen] = useState(false)
  const [hoverId, setHoverId] = useState<string | null>(null)
  const current = MOTION_PRESETS.find((m) => m.id === value)
  const preview = MOTION_PRESETS.find((m) => m.id === (hoverId ?? value))
  return (
    <div className="relative min-w-0 flex-1">
      <button
        onClick={() => setOpen((v) => !v)}
        title={current ? current.name : '运镜'}
        className={`flex h-7 w-full items-center gap-1.5 rounded-md px-1.5 text-[11.5px] transition-colors ${
          value ? 'bg-white/[0.12] text-white' : 'bg-white/[0.04] text-white/65 hover:bg-white/[0.08] hover:text-white/90'
        }`}
      >
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] bg-white/[0.06] text-white/45">
          <Icon name="film" size={11} />
        </span>
        <span className="truncate">{current ? current.name : '运镜'}</span>
        <Icon name="chevron" size={9} className="ml-auto shrink-0 rotate-90 text-white/25" />
      </button>
      <Popover open={open} onClose={() => setOpen(false)} width={360}>
        <div className="flex gap-2">
          <div className="max-h-[280px] w-[150px] shrink-0 space-y-0.5 overflow-y-auto">
            <MenuItem
              label="不使用"
              active={!value}
              onClick={() => {
                onPick(undefined)
                setOpen(false)
              }}
            />
            {MOTION_PRESETS.map((m) => (
              <MenuItem
                key={m.id}
                label={m.name}
                active={m.id === value}
                onClick={() => {
                  onPick(m.id)
                  setOpen(false)
                }}
                onMouseEnter={() => setHoverId(m.id)}
              />
            ))}
          </div>
          <div className="w-[190px] shrink-0 py-1 pr-1">
            {preview && (
              <>
                <video
                  key={preview.id}
                  src={preview.video}
                  className="h-[104px] w-full rounded-lg bg-black object-cover"
                  autoPlay
                  loop
                  muted
                  playsInline
                />
                <div className="mt-1.5 text-[12.5px] font-medium text-white/90">{preview.name}</div>
                <div className="mt-1 max-h-[110px] overflow-y-auto text-[10.5px] leading-[1.5] text-white/45">
                  {preview.prompt}
                </div>
              </>
            )}
          </div>
        </div>
      </Popover>
    </div>
  )
}

/** 取消该节点正在跑的任务：Tela 按 job 取消，只影响自己这一单 */
function cancelJobOf(node: CanvasNodeData, toast: (text: string, kind?: 'ok' | 'error' | 'warn' | 'info') => void): void {
  const id = node.jobId
  if (!id) {
    toast('任务还没拿到 id，稍等一秒再取消', 'warn')
    return
  }
  void window.api.tela.cancel(id).then((r) => {
    if (!r.ok) toast(`取消失败：${r.reason ?? '未知原因'}`, 'error')
  })
}

/** 节点控制面板：不参与画布缩放，固定像素渲染，保证文字清晰 */
function NodePanelInner({
  node,
  style,
  rootRef,
  onPatch,
  onRun,
  onDelete,
  onClose,
  upstreamNodes,
  onReorderUpstream,
  onImportLocal,
  inspector = false
}: {
  node: CanvasNodeData
  style: React.CSSProperties
  /** 根节点 ref（外层用于实测面板高度，决定放节点上方还是下方） */
  rootRef?: React.Ref<HTMLDivElement>
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  onDelete: () => void
  onClose: () => void
  /** 上游连线节点（@ 引用候选） */
  upstreamNodes?: CanvasNodeData[]
  /** 上游素材拖拽排序（顺序 = 参考图编号） */
  onReorderUpstream?: (orderedIds: string[]) => void
  /** 「素材导入 → 本地文件」：打开系统选文件并存为节点内容 */
  onImportLocal?: () => void
  /** React Flow 模式：固定在右侧的预览风 Inspector（不再跟随节点定位） */
  inspector?: boolean
}): JSX.Element {
  const toast = useApp((s) => s.toast)
  return (
    <div
      data-panel="node"
      ref={rootRef}
      style={inspector ? undefined : style}
      onPointerDown={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      /**
       * 设置卡内容比屏幕还高（换人卡补齐 Studio 参数后有 1100+ px），
       * 画布容器是 overflow-hidden：不加 max-h 的话 03/04/05 区和「开始换人」按钮直接被裁掉，
       * 看起来像「选项根本没做」。这里让面板自己滚，画布不跟着滚。
       */
      className={`absolute z-[55] overflow-y-auto rounded-[22px] border border-white/10 bg-[#0f1118] p-3.5 shadow-[0_24px_70px_rgba(0,0,0,.55)] backdrop-blur-xl ${
        inspector ? 'flow-inspector' : 'max-h-[calc(100vh-210px)] w-[660px]'
      }`}
    >
      {node.kind === 'director' ? (
        <div className="px-2 py-6 text-center text-[12px] text-white/35">该节点类型已移除</div>
      ) : node.kind === 'audio' ? (
        <AudioPanel node={node} onPatch={onPatch} onClose={onClose} />
      ) : node.kind === 'text' || node.kind === 'script' ? (
        <TextPanel
          value={node.text ?? ''}
          onChange={(v) => onPatch({ text: v })}
          onClose={onClose}
          kind={node.kind === 'script' ? 'script' : 'text'}
        />
      ) : node.kind === 'image' || node.kind === 'video' ? (
        <GeneratePanel
          node={node}
          onPatch={onPatch}
          onRun={onRun}
          onDelete={onDelete}
          onClose={onClose}
          upstreamNodes={upstreamNodes}
          onReorderUpstream={onReorderUpstream}
          onImportLocal={onImportLocal}
        />
      ) : node.kind === 'fork' ? (
        // MOSS-Image / Krea 2：独立设置卡，不混 H3 的参考图/子模式/Spark 那套参数
        <ForkImageParams
          node={node}
          onPatch={onPatch}
          onRun={onRun}
          onCancel={node.status === 'running' ? () => cancelJobOf(node, toast) : undefined}
          onClose={onClose}
          onDelete={onDelete}
          upstreamNodes={upstreamNodes}
          onImportLocal={onImportLocal}
        />
      ) : node.kind === 'upscale' ? (
        <UpscaleParams
          node={node}
          onPatch={onPatch}
          onRun={onRun}
          onCancel={node.status === 'running' ? () => cancelJobOf(node, toast) : undefined}
          onClose={onClose}
          upstreamNodes={upstreamNodes}
        />
      ) : node.kind === 'asset' ? (
        <AssetNodePanel node={node} onPatch={onPatch} onDelete={onDelete} onClose={onClose} />
      ) : node.kind === 'config' ? (
        <ConfigPanel node={node} onPatch={onPatch} onRun={onRun} onClose={onClose} upstreamNodes={upstreamNodes} />
      ) : node.kind === 'compare' ? (
        <ComparePanel node={node} upstream={upstreamNodes} onPatch={onPatch} onClose={onClose} />
      ) : node.kind === 'swap' ? (
        <SwapParams
          node={node}
          onPatch={onPatch}
          onRun={onRun}
          onCancel={node.status === 'running' ? () => cancelJobOf(node, toast) : undefined}
          onClose={onClose}
          upstreamNodes={upstreamNodes}
        />
      ) : (
        <ComingSoon kind={node.kind} />
      )}
    </div>
  )
}

/** memo：画布动画/滚轮时父组件每帧重渲染，面板内容没变就不必重算 */
export const NodePanel = React.memo(NodePanelInner)

/** 叠层大编辑器：全屏遮罩中的多行文本编辑（节点文本过长时从「编辑」按钮进入）
 *  传 candidates 时用 PromptEditor 渲染，支持 @ 引用素材；否则是纯 textarea。
 *  必须 portal 到 body：画布图层有 transform，fixed 会被那个 transform 捕获并被裁掉。 */
export function TextOverlay({
  title,
  value,
  onChange,
  onClose,
  candidates,
  chips,
  chipMode = 'placeholder'
}: {
  title: string
  value: string
  onChange: (v: string, chips?: MentionChip[]) => void
  onClose: () => void
  candidates?: MentionCandidate[]
  chips?: MentionChip[]
  /** placeholder = 画布 {{Image N}}；h3 = 多分镜工作台的 <Picture N> / <Audio N> 行内缩略图 */
  chipMode?: 'placeholder' | 'h3'
}): JSX.Element {
  const [closing, setClosing] = useState(false)
  const closeTimer = useRef<number | undefined>(undefined)
  useEffect(
    () => () => {
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current)
    },
    []
  )
  const beginClose = (): void => {
    if (closing) return
    setClosing(true)
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = undefined
      onClose()
    }, 190)
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') beginClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  const withMentions = !!candidates
  return createPortal(
    <div className={`ui-dialog-root fixed inset-0 z-[120] flex items-center justify-center p-10 ${closing ? 'ui-dialog-out' : 'ui-dialog-in'}`}>
      <div className="ui-dialog-backdrop absolute inset-0 bg-black/60" onMouseDown={beginClose} />
      <div
        className="ui-dialog-card relative flex h-[72vh] w-[760px] max-w-[92vw] flex-col rounded-2xl border border-white/10 bg-[#11131c] shadow-2xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-2.5">
          <span className="flex items-center gap-2 text-[13px] font-medium text-white/85">
            <Icon name="chat" size={13} className="text-[#35e6c2]" />
            {title}
            {withMentions && <span className="text-[11px] font-normal text-white/30">输入 @ 引用素材</span>}
          </span>
          <button className="flex h-7 w-7 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white" onClick={beginClose}>
            <Icon name="x" size={13} />
          </button>
        </div>
        {withMentions ? (
          <div className="min-h-0 flex-1 px-3 py-2">
            <PromptEditor
              fill
              chipMode={chipMode}
              value={value}
              chips={chips ?? []}
              candidates={candidates!}
              onChange={(text, cs) => onChange(text, cs)}
              placeholder="描述画面，输入 @ 引用素材"
            />
          </div>
        ) : (
          <textarea
            autoFocus
            value={value}
            onChange={(e) => onChange(e.target.value)}
            className="scroll-area min-h-0 flex-1 resize-none bg-transparent px-4 py-3 text-[13.5px] leading-[1.7] text-white/85 outline-none"
            spellCheck={false}
          />
        )}
        <div className="flex items-center justify-between border-t border-white/8 px-4 py-2 text-[11px] text-white/35">
          <span>{value.length} 字 · Esc 或点击遮罩关闭</span>
          <button className="rounded-lg bg-white px-3 py-1 text-[12px] font-medium text-black hover:bg-white/90" onClick={beginClose}>
            完成
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

/** 固定尺寸 textarea：内容再长也不改变面板布局，内部滚动 + 右上角「编辑」悬浮按钮 */
function FixedTextarea({
  value,
  onChange,
  rows,
  placeholder,
  overlayTitle,
  className
}: {
  value: string
  onChange: (v: string) => void
  rows: number
  placeholder: string
  overlayTitle: string
  className?: string
}): JSX.Element {
  const [open, setOpen] = useState(false)
  return (
    <div className="relative">
      <textarea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        rows={rows}
        placeholder={placeholder}
        className={`scroll-area w-full resize-none overflow-y-auto ${className ?? ''}`}
        spellCheck={false}
      />
      {(
        <button
          data-nodrag
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation()
            setOpen(true)
          }}
          title="打开大编辑器"
          className="absolute right-1.5 top-1.5 flex h-6 items-center gap-1 rounded-md bg-black/55 px-2 text-[10.5px] text-white/70 backdrop-blur-sm hover:bg-black/75 hover:text-white"
        >
          <Icon name="maximize" size={10} />
          编辑
        </button>
      )}
      {open && <TextOverlay title={overlayTitle} value={value} onChange={onChange} onClose={() => setOpen(false)} />}
    </div>
  )
}

/** Config 枢纽面板（infinite-canvas Config 节点同构）：模式切换 + 提示词 + 上游资源清单 */
/** AI 优化提示词：按节点类型 + 子模式 + 参考图数量自动选 H3 规则（文生 / 图生 / 参考生 / 首尾帧 / 图片） */
function AiOptimizeRow({
  node,
  draft,
  upstreamNodes,
  onResult,
  onSwitchSubmode
}: {
  node: CanvasNodeData
  draft: string
  upstreamNodes?: CanvasNodeData[]
  onResult: (text: string) => void
  /** 有 2 张以上参考图但当前是图生（只用首帧）时，允许一键切参考生 */
  onSwitchSubmode?: (submode: string) => void
}): JSX.Element {
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const refs = useMemo(() => collectRefs(node, upstreamNodes ?? []), [node, upstreamNodes])
  const mode = resolveH3Mode({
    nodeKind: node.kind as 'image' | 'video' | 'config',
    genMode: node.genMode,
    submode: node.tela?.submode,
    imageCount: refs.length
  })

  const run = async (): Promise<void> => {
    if (!llmReady(config)) return toast(llmMissingHint(), 'warn')
    setBusy(true)
    setNote('')
    try {
      const r = await optimizeNodePrompt({ node, upstreamNodes, draft, seconds: node.tela?.seconds })
      onResult(r.text)
      setNote(`${r.modeLabel} · ${r.model} · ${(r.elapsedMs / 1000).toFixed(1)}s`)
      toast('提示词已优化', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex items-center gap-2">
      <button
        data-nodrag
        disabled={busy}
        onClick={() => void run()}
        title="按 H3 官方规则重写提示词（文生 / 图生 / 参考生 / 首尾帧 / 图片自动识别）"
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-lg border border-[#7C5CFF]/35 bg-[#7C5CFF]/12 px-2.5 text-[11.5px] text-[#c9b8ff] transition-colors hover:bg-[#7C5CFF]/20 disabled:opacity-50"
      >
        <Icon name="sparkle" size={11} />
        {busy ? '优化中…' : draft.trim() ? 'AI 优化' : 'AI 写词'}
      </button>
      <span className="truncate text-[10.5px] text-white/30">{note || `${H3_MODE_LABEL[mode]} · ${refs.length} 张参考图`}</span>
      {refs.length >= 2 && mode === 'video_standard' && onSwitchSubmode && (
        <button
          data-nodrag
          onClick={() => onSwitchSubmode('multiref')}
          title="当前子模式是图生视频，只会用首帧；切到参考生才能用上全部参考图"
          className="ml-auto shrink-0 rounded border border-white/12 px-1.5 py-0.5 text-[10px] text-amber-200/80 hover:bg-white/8"
        >
          改用参考生
        </button>
      )}
    </div>
  )
}

function ConfigPanel({
  node,
  onPatch,
  onRun,
  onClose,
  upstreamNodes
}: {
  node: CanvasNodeData
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  onClose: () => void
  upstreamNodes?: CanvasNodeData[]
}): JSX.Element {
  const mode = node.genMode ?? 'video'
  const withContent = (upstreamNodes ?? []).filter((n) => n.assetPath || (n.text ?? '').trim())
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2 text-[13px] font-medium text-white/85">
          <Icon name="grid" size={13} className="text-[#13d5ff]" />
          生成配置（枢纽）
        </div>
        <button onClick={onClose} className="text-white/35 hover:text-white/80">
          <Icon name="x" size={13} />
        </button>
      </div>
      <div className="flex gap-1.5">
        {(['video', 'image'] as const).map((m) => (
          <button
            key={m}
            onClick={() => onPatch({ genMode: m })}
            className={`flex-1 rounded-lg px-3 py-1.5 text-[12px] transition-colors ${
              mode === m ? 'bg-[#13d5ff]/15 text-[#13d5ff]' : 'bg-white/[0.04] text-white/45 hover:text-white/75'
            }`}
          >
            {m === 'video' ? '视频（H3 全能）' : '图像（MOSS）'}
          </button>
        ))}
      </div>
      <FixedTextarea
        value={node.text ?? ''}
        onChange={(text) => onPatch({ text })}
        placeholder="描述要生成的画面（Config 的提示词作用于聚合后的所有上游素材）"
        rows={3}
        overlayTitle="编辑生成提示词"
        className="rounded-lg border border-white/8 bg-white/[0.03] px-3 py-2 text-[12.5px] text-white/85 outline-none placeholder:text-white/25 focus:border-[#13d5ff]/40"
      />
      <AiOptimizeRow node={node} draft={node.text ?? ''} upstreamNodes={upstreamNodes} onResult={(text) => onPatch({ text })} />
      {/* 张数：Tela 只在图像端消费 batch_count（视频端字段存在但不生效），所以视频模式只提示不支持 */}
      <div className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-3 py-2">
        <span className="text-[11px] text-white/35">一次生成</span>
        {mode === 'image' ? (
          <div className="flex gap-1">
            {[1, 2, 4].map((n) => (
              <button
                key={n}
                onClick={() => onPatch({ genCount: n })}
                className={`rounded px-2 py-0.5 text-[11px] transition-colors ${
                  (node.genCount ?? 1) === n ? 'bg-[#13d5ff]/20 text-[#13d5ff]' : 'bg-white/[0.04] text-white/45 hover:text-white/75'
                }`}
              >
                {n} 张
              </button>
            ))}
          </div>
        ) : (
          <span className="text-[11px] text-white/30">视频一次 1 条（Tela 视频端不支持批量）</span>
        )}
      </div>
      <div className="rounded-lg bg-white/[0.03] px-3 py-2">
        <div className="mb-1 text-[11px] text-white/35">上游资源（连线即接入，{withContent.length} 项）</div>
        {withContent.length === 0 ? (
          <div className="text-[11.5px] text-white/25">还没有输入：把图片/视频/音频/文本节点连线到本节点</div>
        ) : (
          <div className="flex flex-wrap gap-1">
            {withContent.map((n) => (
              <span key={n.id} className="rounded bg-[#13d5ff]/10 px-1.5 py-0.5 text-[10.5px] text-[#7de6ff]">
                {n.assetName || `${n.kind} ${n.seq}`}
              </span>
            ))}
          </div>
        )}
      </div>
      <Button variant="primary" icon="wand" onClick={onRun}>
        从枢纽生成
      </Button>
    </div>
  )
}

const GROUP_STYLE = EFFECT_GROUPS.find((g) => g.key === 'style')!.items
const GROUP_COLOR = EFFECT_GROUPS.find((g) => g.key === 'color')!.items
const GROUP_COMP = EFFECT_GROUPS.find((g) => g.key === 'composition')!.items
const GROUP_RHYTHM = EFFECT_GROUPS.find((g) => g.key === 'rhythm')!.items
const GROUP_FX = EFFECT_GROUPS.find((g) => g.key === 'fx')!.items

/** 条件类名：关闭时用 hidden 收起 ComfyUI 专属控件（Tela 通道下这些参数由 TelaParams 管） */
const cn2 = (on: boolean, cls: string): string => (on ? cls : `${cls} hidden`)

function AudioPanel({
  node,
  onPatch,
  onClose
}: {
  node: CanvasNodeData
  onPatch: (p: Partial<CanvasNodeData>) => void
  onClose: () => void
}): JSX.Element {
  const path = (node.refs ?? [])[0]
  const pick = async (): Promise<void> => {
    const files = await window.api.system.openFile({
      filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg'] }]
    })
    if (files[0]) onPatch({ refs: [files[0]] })
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[13px] font-medium">音频</span>
        <button className="text-white/35 hover:text-white" onClick={onClose}>
          <Icon name="x" size={13} />
        </button>
      </div>
      {path ? (
        <audio src={assetUrl(path)} controls className="w-full" />
      ) : (
        <button
          onClick={() => void pick()}
          className="flex h-16 w-full flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/12 text-white/40 hover:border-white/30 hover:text-white/70"
        >
          <Icon name="audio" size={16} />
          <span className="text-[12px]">选择音频文件</span>
        </button>
      )}
      <button
        onClick={() => void pick()}
        className="h-8 w-full rounded-lg bg-white/[0.06] text-[12px] text-white/70 hover:bg-white/10 hover:text-white"
      >
        {path ? '更换音频' : '上传音频'}
      </button>
      <div className="rounded-lg bg-white/[0.03] p-2.5 text-[11px] leading-relaxed text-white/35">
        把这个音频节点连到视频节点，生成时会自动走「音频驱动」（drive_audio），画面跟着声音走。
      </div>
    </div>
  )
}

function GeneratePanel({
  node,
  onPatch,
  onRun,
  onDelete,
  onClose,
  upstreamNodes,
  onReorderUpstream,
  onImportLocal
}: {
  node: CanvasNodeData
  onPatch: (patch: Partial<CanvasNodeData>) => void
  onRun: () => void
  onDelete: () => void
  onClose: () => void
  /** 上游连线节点（@ 引用候选来源之一，按连线顺序） */
  upstreamNodes?: CanvasNodeData[]
  onReorderUpstream?: (orderedIds: string[]) => void
  /** 「素材导入 → 本地文件」：打开系统选文件并存为节点内容 */
  onImportLocal?: () => void
}): JSX.Element {
  const isVideo = node.kind === 'video'
  const toast = useApp((s) => s.toast)
  const assets = useApp((s) => s.assets)
  /** 生成中再点一次生成按钮 = 中止这个任务（Tela 按 job 取消，只影响本节点这一单） */
  const cancelRun = (): void => cancelJobOf(node, toast)
  const comfyMode = (useApp((s) => s.config)?.gen.backend ?? 'tela') === 'comfy'
  const patchConfig = useApp((s) => s.patchConfig)
  /** 新手 / 专家两档：对齐 Tela 工作台，切换后整块参数面板即时重排 */
  const cfgGen = useApp((s) => s.config?.gen)
  const expertMode = !!cfgGen?.expertMode
  const toggleExpert = (): void => {
    if (!cfgGen) return
    void patchConfig({ gen: { ...cfgGen, expertMode: !expertMode } })
  }
  const [pickerOpen, setPickerOpen] = useState(false)
  /** 提示词叠层大编辑器（长文本时从「编辑」按钮进入） */
  const [promptOverlay, setPromptOverlay] = useState(false)
  /** 局部重绘遮罩编辑器 */
  const [maskOpen, setMaskOpen] = useState(false)
  /** 画面辅助（风格/构图/光影…）默认收起：只留一行摘要，用过才展开；展开状态按用户选择记在本地 */
  const [visionOpen, setVisionOpen] = useState<boolean>(() => {
    try {
      // 只有用户显式展开过（存成 '1'）才默认展开；没存过 = 收起
      return localStorage.getItem('h3.visionStrip') === '1'
    } catch {
      return false
    }
  })
  const toggleVision = (): void => {
    const next = !visionOpen
    setVisionOpen(next)
    try {
      localStorage.setItem('h3.visionStrip', next ? '1' : '0')
    } catch {
      /* 本地存储被禁用时忽略 */
    }
  }
  /** 折起来时这一行显示已经选了什么，不用展开也能一眼看到 */
  const visionPicks = [
    node.vision?.style,
    node.vision?.color,
    node.vision?.composition,
    node.vision?.rhythm,
    node.vision?.camera,
    node.vision?.fx,
    node.vision?.shotSize,
    node.vision?.cameraAngle,
    node.vision?.lighting,
    node.kind === 'video' ? node.video?.motion : undefined
  ].filter((v): v is string => !!v)
  /** 上游素材拖拽排序：正在拖的那一格下标 */
  const [dragFrom, setDragFrom] = useState<number | null>(null)
  const projectId = useApp((s) => s.currentProjectId)
  const upAssets = (upstreamNodes ?? []).filter((u) => u.assetPath && (u.kind === 'image' || u.kind === 'video'))
  const telaParams = node.tela ?? {}
  const imageInpaint = !isVideo && telaParams.submode === 'inpaint'
  const patchTela = (patch: Partial<NonNullable<CanvasNodeData['tela']>>): void => {
    onPatch({ tela: { ...telaParams, ...patch } })
  }
  const exitImageInpaint = (): void => {
    // 只解除节点与旧遮罩的绑定，不删除已落盘的遮罩 PNG，避免误删用户素材。
    patchTela({ submode: 'standard', maskPath: '' })
    toast('已退出局部重绘；遮罩文件仍保留在项目素材中', 'ok')
  }

  const data = isVideo ? node.video : node.image
  const prompt = isVideo ? node.video?.prompt ?? '' : node.image?.prompt ?? ''
  const mentions = node.mentions ?? []
  const setPrompt = (text: string, chips: MentionChip[]): void => {
    if (isVideo && node.video) onPatch({ video: { ...node.video, prompt: text }, mentions: chips })
    else if (!isVideo && node.image) onPatch({ image: { ...node.image, prompt: text }, mentions: chips })
  }
  const setVision = (key: string, v: string | undefined): void => {
    onPatch({ vision: { ...(node.vision ?? {}), [key]: v } })
  }

  /** 历史提示词（视频 / 图片两套独立，各上限 9999）：点一次生成就落一条，可单删 / 批量删 / 一键填回 */
  const histKind: 'video' | 'image' = isVideo ? 'video' : 'image'
  const [histOpen, setHistOpen] = useState(false)
  /** 保持历史弹层挂载到收缩动画结束 */
  const histShown = useAnimatedPresence(histOpen, 200)
  const [hist, setHist] = useState<PromptHistoryEntry[]>([])
  const [histSel, setHistSel] = useState<Set<string>>(new Set())
  useEffect(() => {
    if (!histOpen || !projectId) return
    let alive = true
    void window.api.promptHistory.list(projectId, histKind).then((list) => {
      if (alive) setHist(list)
    })
    return () => {
      alive = false
    }
  }, [histOpen, projectId, histKind])
  const histToggle = (id: string): void =>
    setHistSel((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const histDelete = async (): Promise<void> => {
    if (!projectId || histSel.size === 0) return
    setHist(await window.api.promptHistory.remove(projectId, histKind, [...histSel]))
    setHistSel(new Set())
  }
  const histClear = async (): Promise<void> => {
    if (!projectId) return
    setHist(await window.api.promptHistory.clear(projectId, histKind))
    setHistSel(new Set())
    toast(`${histKind === 'video' ? '视频' : '图片'}历史提示词已清空`, 'ok')
  }
  const applyHistory = (text: string): void => {
    setPrompt(text, [])
    setHistOpen(false)
  }


  /** @ 引用候选（合并列表，用户口径）：① 上游连线节点内容/refs ② 本节点内容/refs ③ 项目素材库；已在上面的来源进「已引用」组 */
  const atCandidates = useMemo<MentionCandidate[]>(() => {
    const out: MentionCandidate[] = []
    const seen = new Set<string>()
    const push = (nodeId: string, type: MentionCandidate['type'], label: string, path: string | undefined, connected: boolean): void => {
      const key = path ?? `${nodeId}:${label}`
      if (seen.has(key)) return
      seen.add(key)
      out.push({ nodeId, type, label, path, connected })
    }
    const typeOf = (p: string): MentionCandidate['type'] =>
      /\.(mp4|mov|webm|mkv)$/i.test(p) ? 'video' : /\.(mp3|wav|m4a|aac|flac|ogg)$/i.test(p) ? 'audio' : 'image'
    // ① 上游连线节点（connected=true）
    ;(upstreamNodes ?? []).forEach((u) => {
      if (u.assetPath) push(u.id, typeOf(u.assetPath), u.assetName ?? `${u.assetPath.split(/[\\/]/).pop() ?? '素材'}`, u.assetPath, true)
      ;(u.refs ?? []).forEach((r) => push(u.id, typeOf(r), `${u.assetName ?? `节点 ${u.seq}`} 参考图`, r, true))
    })
    // ② 本节点已有内容 / refs：只有存在上游连线时才并入「已引用」；没连线时按要求只给素材库
    const hasUpstream = (upstreamNodes ?? []).some((u) => u.assetPath || (u.refs ?? []).length > 0)
    if (hasUpstream) {
      if (node.assetPath) push(node.id, typeOf(node.assetPath), node.assetName ?? '节点内容', node.assetPath, true)
      ;(node.refs ?? []).forEach((r, i) => push(node.id, typeOf(r), `参考图 ${i + 1}`, r, true))
      if (isVideo) (node.video?.refImages ?? []).forEach((r, i) => push(node.id, typeOf(r), `首帧参考 ${i + 1}`, r, true))
    }
    // ③ 素材库（connected=false，@ 即引用）
    assets
      .filter((a) => a.kind === 'image' || a.kind === 'video')
      .forEach((a) => push(a.id, a.kind === 'video' ? 'video' : 'image', a.fileName, a.filePath, false))
    return out
  }, [upstreamNodes, node, assets, isVideo])

  const ratioLabel = isVideo
    ? node.video && Math.abs(node.video.width / node.video.height - 16 / 9) < 0.06
      ? '16:9'
      : '自定义'
    : Object.entries(RATIO_TO_ASPECT).find(([, v]) => v === node.image?.aspect)?.[0] ?? '16:9'
  const sizeLabel = Object.entries(SIZE_TO_MP).find(([, v]) => v === node.image?.megapixels)?.[0] ?? '2K'
  const lensLabel = `${node.video?.seconds ?? 5}s`

  return (
    <div className="space-y-2.5">
      {/* 内容条：LibTV 图1/图2 —— 左侧文件名，右侧原始像素尺寸 */}
      {node.assetPath && (
        <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1.5">
          <Icon name={isVideo ? 'video' : 'image'} size={12} className="shrink-0 text-white/45" />
          <span className="truncate text-[12px] text-white/70">{node.assetName ?? '内容'}</span>
          {node.assetWidth && node.assetHeight ? (
            <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-white/40">
              {node.assetWidth} × {node.assetHeight}
            </span>
          ) : (
            <span className="ml-auto shrink-0 text-[11.5px] text-white/40">{isVideo ? '视频' : '图片'}</span>
          )}
          <button className="shrink-0 text-white/35 hover:text-white" onClick={() => setPickerOpen(true)} title="更换内容（素材导入）">
            <Icon name="refresh" size={11} />
          </button>
        </div>
      )}

      {/* 工具条（照抄 infinite-canvas 节点构造：素材导入 + 收起/参数） */}
      <div className="flex items-center gap-1.5">
        <ToolButton icon="upload" label="素材导入" onClick={() => setPickerOpen(true)} />
        <div className="ml-auto flex items-center gap-1">
          <button
            className={`flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] transition-colors ${
              expertMode
                ? 'bg-white/[0.09] text-white/65 hover:bg-white/[0.14] hover:text-white'
                : 'bg-[#4df2c8]/15 text-[#4df2c8]/90 hover:bg-[#4df2c8]/25 hover:text-[#4df2c8]'
            }`}
            onClick={toggleExpert}
            title={
              expertMode
                ? '当前：专家模式（采样 / 增强层 / 模型按分区折叠在「更多参数」里）· 点一下切到新手模式，只留模式 / 分辨率 / 比例 / 时长'
                : '当前：新手模式（只常显模式 / 分辨率 / 比例 / 时长，其余收在「更多参数」）· 点一下切到专家模式'
            }
          >
            <Icon name={expertMode ? 'grid' : 'sparkle'} size={12} />
            {expertMode ? '专家' : '新手'}
          </button>
          <button
            className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
            onClick={() => setHistOpen(true)}
            title="历史提示词"
          >
            <Icon name="clock" size={12} />
          </button>
          <button
            className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
            onClick={onClose}
            title="收起面板"
          >
            <Icon name="chevron" size={13} />
          </button>
        </div>
      </div>

      {/* 画面辅助（风格 / 配色 / 构图 / 节奏 / 相机 / 特效 / 景别 / 角度 / 光影）
          默认收起成一行摘要，点开才铺出 pill；已选项在收起状态也能看到，不占面板高度 */}
      <div className="flex items-center gap-1">
        <button
          onClick={toggleVision}
          title={visionOpen ? '收起画面辅助' : '展开画面辅助'}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 text-[11px] text-white/40 transition-colors hover:bg-white/[0.05] hover:text-white/75"
        >
          <Icon name="wand" size={11} className="shrink-0 opacity-70" />
          <span className="shrink-0 text-white/55">画面辅助</span>
          {visionOpen ? (
            <span className="truncate text-white/25">{isVideo ? '风格 · 构图 · 光影 · 运镜' : '风格 · 构图 · 光影'}</span>
          ) : visionPicks.length > 0 ? (
            <span className="truncate text-white/35">
              {visionPicks.slice(0, 3).join(' · ')}
              {visionPicks.length > 3 ? ` +${visionPicks.length - 3}` : ''}
            </span>
          ) : (
            <span className="truncate text-white/20">未选</span>
          )}
          <Icon name="chevron" size={10} className={`ml-auto shrink-0 text-white/25 transition-transform duration-300 ${visionOpen ? '-rotate-90' : 'rotate-90'}`} />
        </button>
      </div>
      {/* 画面辅助：grid-rows 0fr↔1fr 真实高度展开/收缩（内容常驻 DOM，关闭时不闪空） */}
      <div
        className="ui-fold-grid transition-[grid-template-rows,opacity] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
        style={{ gridTemplateRows: visionOpen ? '1fr' : '0fr', opacity: visionOpen ? 1 : 0, pointerEvents: visionOpen ? 'auto' : 'none' }}
        aria-hidden={!visionOpen}
      >
        <div className="min-h-0 overflow-hidden">
          <div className="keep-3 grid grid-cols-3 gap-1.5 pb-1 pt-0.5">
          <PillSelect icon="image" label="风格" options={GROUP_STYLE} value={node.vision?.style} onPick={(v) => setVision('style', v)} />
          <PillSelect icon="sparkle" label="配色" options={GROUP_COLOR} value={node.vision?.color} onPick={(v) => setVision('color', v)} />
          <PillSelect icon="grid" label="构图" options={GROUP_COMP} value={node.vision?.composition} onPick={(v) => setVision('composition', v)} />
          {isVideo && <PillSelect icon="film" label="节奏" options={GROUP_RHYTHM} value={node.vision?.rhythm} onPick={(v) => setVision('rhythm', v)} />}
          {isVideo && <PillSelect icon="eye" label="相机" options={CAMERA_ITEMS} value={node.vision?.camera} onPick={(v) => setVision('camera', v)} />}
          <PillSelect icon="wand" label="特效" options={GROUP_FX} value={node.vision?.fx} onPick={(v) => setVision('fx', v)} />
          {/* LibTV 对齐全的三组：景别 / 角度 / 光影 */}
          <PillSelect icon="maximize" label="景别" options={SHOT_SIZE_ITEMS} value={node.vision?.shotSize} onPick={(v) => setVision('shotSize', v)} />
          <PillSelect icon="eye" label="角度" options={CAMERA_ANGLE_ITEMS} value={node.vision?.cameraAngle} onPick={(v) => setVision('cameraAngle', v)} />
          <PillSelect icon="sparkle" label="光影" options={LIGHTING_ITEMS} value={node.vision?.lighting} onPick={(v) => setVision('lighting', v)} />
          {isVideo && (
            <MotionPill
              value={node.video?.motion}
              onPick={(v) => onPatch({ video: { ...node.video!, motion: v } })}
            />
          )}
          </div>
        </div>
      </div>

      <PromptEditor
        value={prompt}
        chips={mentions}
        candidates={atCandidates}
        placeholder="描述你想要生成的画面，@ 引用素材"
        onChange={setPrompt}
        onEdit={() => setPromptOverlay(true)}
      />
      {/* AI 优化提示词：规则来自 Tela 工作台（H3 官方格式），按参考图数量自动判定模式 */}
      <AiOptimizeRow
        node={node}
        draft={prompt}
        upstreamNodes={upstreamNodes}
        onResult={(t) => setPrompt(t, mentions)}
        onSwitchSubmode={(submode) =>
          onPatch({
            // 换底座就换路线了，旧配方（尤其 LoRA）留着会被 Tela 防呆拦下；
            // 「我的配方」标记也一起撤，否则下拉会挂着一条对不上的配方名
            tela: {
              ...(node.tela ?? {}),
              ...clearRecipePatch(node.tela ?? {}, undefined, { submode, customRecipeId: undefined })
            }
          })
        }
      />
      {promptOverlay && (
        <TextOverlay
          title={isVideo ? '编辑视频提示词' : '编辑图片提示词'}
          value={prompt}
          candidates={atCandidates}
          chips={mentions}
          onChange={(text, chips) => setPrompt(text, chips ?? mentions)}
          onClose={() => setPromptOverlay(false)}
        />
      )}

      {upAssets.length > 1 && onReorderUpstream && (
        <div className="space-y-1 px-1">
          <div className="flex items-center gap-1 text-[10.5px] text-white/35">
            <Icon name="layers" size={10} />
            素材顺序（拖拽调整，决定参考图 Picture 1…{upAssets.length}）
          </div>
          <div className="flex flex-wrap gap-1.5">
            {upAssets.map((u, i) => (
              <div
                key={u.id}
                draggable
                onDragStart={() => setDragFrom(i)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  if (dragFrom === null || dragFrom === i) return
                  const ids = upAssets.map((x) => x.id)
                  const [moved] = ids.splice(dragFrom, 1)
                  ids.splice(i, 0, moved)
                  onReorderUpstream(ids)
                  setDragFrom(null)
                }}
                onDragEnd={() => setDragFrom(null)}
                className={`relative h-11 w-11 cursor-grab overflow-hidden rounded-md border transition-colors ${
                  dragFrom === i ? 'border-[#13d5ff]/70 opacity-60' : 'border-white/10 hover:border-white/25'
                }`}
                title={`${i + 1}. ${u.assetName ?? u.id}`}
              >
                <Thumb path={u.assetPath} size={160} className="h-full w-full object-cover" />
                <span className="absolute left-0 top-0 rounded-br bg-black/75 px-1 text-[9px] tabular-nums text-white/85">
                  {i + 1}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {(node.refs?.length ?? 0) > 0 && (
        <div className="flex gap-1.5 px-1">
          {(node.refs ?? []).map((r) => (
            <div key={r} className="group/ref relative h-10 w-10 overflow-hidden rounded-md border border-white/10">
              <Thumb path={r} size={160} className="h-full w-full object-cover" />
              <button
                className="absolute right-0 top-0 hidden rounded bg-black/80 p-0.5 text-white/70 group-hover/ref:block"
                onClick={() => onPatch({ refs: (node.refs ?? []).filter((x) => x !== r) })}
              >
                <Icon name="x" size={8} />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Tela 通道参数条：子模式/画幅/像素档/时长/采样/种子/批量/配方 */}
      <TelaParams
        node={node}
        isVideo={isVideo}
        onPatch={onPatch}
        hasRefImage={META_IMG.test((node.video?.refImages ?? [])[0] ?? node.refs?.[0] ?? '')}
        hasRefVideo={!!upVideoOf(node, upstreamNodes)}
      />
      {!comfyMode && (
        <NodeTools
          node={node}
          upVideo={upVideoOf(node, upstreamNodes)}
          toast={toast}
          onPatch={onPatch}
        />
      )}

      {imageInpaint && (
        <div
          data-nodrag
          className="mb-2 rounded-lg border border-[#13d5ff]/20 bg-[#13d5ff]/[0.06] px-2 py-1.5"
        >
          <div className="flex items-center gap-2">
            <span className="text-[10.5px] font-medium text-[#7deaff]">局部重绘生效中</span>
            <button
              type="button"
              className="ml-auto rounded border border-white/12 px-1.5 py-0.5 text-[10px] text-white/65 hover:bg-white/10 hover:text-white/90"
              onClick={exitImageInpaint}
              title="清除当前节点的遮罩绑定并切回普通生图；磁盘上的遮罩文件不会删除"
            >
              退出重绘
            </button>
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
            <label className="flex items-center gap-1 text-[10px] text-white/55">
              强度
              <input
                type="number"
                min={0.05}
                max={1}
                step={0.05}
                value={Number(telaParams.denoise ?? 0.75)}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) patchTela({ denoise: Math.min(1, Math.max(0.05, v)) })
                }}
                className="h-6 w-12 rounded border border-white/10 bg-black/30 px-1 text-[10px] text-white/85 outline-none focus:border-[#13d5ff]/50"
              />
            </label>
            <label className="flex items-center gap-1 text-[10px] text-white/55">
              羽化
              <input
                type="number"
                min={0}
                max={64}
                step={1}
                value={Number(telaParams.maskFeather ?? 12)}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) patchTela({ maskFeather: Math.min(64, Math.max(0, Math.round(v))) })
                }}
                className="h-6 w-12 rounded border border-white/10 bg-black/30 px-1 text-[10px] text-white/85 outline-none focus:border-[#13d5ff]/50"
              />
            </label>
            <label className="flex items-center gap-1 text-[10px] text-white/55">
              膨胀
              <input
                type="number"
                min={0}
                max={64}
                step={1}
                value={Number(telaParams.maskGrow ?? 0)}
                onChange={(e) => {
                  const v = Number(e.target.value)
                  if (Number.isFinite(v)) patchTela({ maskGrow: Math.min(64, Math.max(0, Math.round(v))) })
                }}
                className="h-6 w-12 rounded border border-white/10 bg-black/30 px-1 text-[10px] text-white/85 outline-none focus:border-[#13d5ff]/50"
              />
            </label>
            <label className="flex cursor-pointer items-center gap-1 text-[10px] text-white/55">
              <input
                type="checkbox"
                checked={!!telaParams.maskInvert}
                onChange={(e) => patchTela({ maskInvert: e.target.checked })}
                className="h-3 w-3 accent-[#13d5ff]"
              />
              反选
            </label>
          </div>
        </div>
      )}

      <div className="flex items-center gap-1 border-t border-white/[0.06] pt-2.5">
        <span className="truncate text-[11px] text-white/35">
          {comfyMode ? 'ComfyUI 预留通道：参数在生成默认值里配' : 'Tela 通道：参数在节点上方条里'}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {!comfyMode && node.assetPath && (
            <button
              className={`flex h-8 items-center gap-1 rounded-lg px-2 text-[11.5px] ${
                node.tela?.submode === 'inpaint'
                  ? 'bg-[#13d5ff]/15 text-[#13d5ff]'
                  : 'text-white/45 hover:bg-white/8 hover:text-white/80'
              }`}
              onClick={() => setMaskOpen(true)}
              title="涂抹要重画的区域，只改那一块"
            >
              <Icon name="wand" size={11} />
              {imageInpaint ? '重涂遮罩' : '涂抹遮罩'}
            </button>
          )}
          <GenerateButton
            running={node.status === 'running'}
            progress={node.progress ?? 0}
            onClick={onRun}
            onCancel={cancelRun}
          />
        </div>
      </div>

      <AssetPicker
        open={pickerOpen}
        kind={isVideo ? 'video' : 'image'}
        assets={assets}
        onPick={(a) => {
          // 从素材广场挑选：同样作为节点内容铺满显示 + 按原始尺寸自动缩放（LibTV 行为）
          onPatch({
            assetPath: a.filePath,
            assetName: a.fileName,
            assetWidth: a.width,
            assetHeight: a.height,
            ...(a.width && a.height
              ? (() => {
                  const ratio = a.height / a.width
                  const w = Math.min(560, Math.max(220, Math.round(Math.sqrt((480 * 480) / Math.max(0.2, ratio)))))
                  return { w, h: Math.round(w * ratio) }
                })()
              : {})
          })
          setPickerOpen(false)
          toast('已设为节点内容', 'ok')
        }}
        onLocalFile={() => {
          setPickerOpen(false)
          onImportLocal?.()
        }}
        onClose={() => setPickerOpen(false)}
      />

      {maskOpen &&
        node.assetPath &&
        projectId &&
        createPortal(
          <MaskEditor
            projectId={projectId}
            imagePath={node.assetPath}
            onClose={() => setMaskOpen(false)}
            onSaved={(maskPath) => {
              onPatch({
                tela: { ...(node.tela ?? {}), submode: 'inpaint', maskPath }
              })
              setMaskOpen(false)
              toast('遮罩已存好，点运行就只重画涂抹区域', 'ok')
            }}
          />,
          document.body
        )}

      {histShown &&
        createPortal(
          <div className={`ui-dialog-root fixed inset-0 z-[95] flex items-center justify-center bg-black/65 p-8 ${histOpen ? 'ui-dialog-in' : 'ui-dialog-out'}`} onClick={() => setHistOpen(false)}>
            <div
              className="ui-dialog-card flex h-[68vh] w-[620px] flex-col rounded-2xl border border-white/10 bg-[#11131c] p-3 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="mb-2 flex items-center gap-2">
                <Icon name="clock" size={13} className="shrink-0 text-[#13d5ff]" />
                <span className="text-[12.5px] text-white/80">历史提示词 · {histKind === 'video' ? '视频' : '图片'}</span>
                <span className="text-[10.5px] text-white/30">{hist.length} / 9999</span>
                <div className="ml-auto flex items-center gap-1">
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/45 hover:bg-white/8 hover:text-white"
                    onClick={() => setHistSel(new Set(hist.map((h) => h.id)))}
                  >
                    全选
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/45 hover:bg-white/8 hover:text-white disabled:opacity-35"
                    disabled={histSel.size === 0}
                    onClick={() => setHistSel(new Set())}
                  >
                    取消
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-[#ff8a8a] hover:bg-[#ff8a8a]/12 disabled:opacity-35"
                    disabled={histSel.size === 0}
                    onClick={() => void histDelete()}
                  >
                    删除选中{histSel.size > 0 ? ` ${histSel.size}` : ''}
                  </button>
                  <button
                    className="rounded-md px-1.5 py-0.5 text-[10.5px] text-white/35 hover:bg-white/8 hover:text-[#ff8a8a]"
                    onClick={() => void histClear()}
                  >
                    清空
                  </button>
                  <button className="ml-1 flex h-7 w-7 items-center justify-center rounded-md text-white/45 hover:bg-white/10 hover:text-white" onClick={() => setHistOpen(false)} title="关闭">
                    <Icon name="x" size={13} />
                  </button>
                </div>
              </div>
              <div className="min-h-0 flex-1 space-y-1 overflow-auto pr-0.5">
                {hist.map((h) => (
                  <div key={h.id} className="flex items-start gap-2 rounded-lg bg-white/[0.035] px-2 py-1.5 hover:bg-white/[0.07]">
                    <input
                      type="checkbox"
                      className="mt-1 shrink-0 accent-[#13d5ff]"
                      checked={histSel.has(h.id)}
                      onChange={() => histToggle(h.id)}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-3 whitespace-pre-wrap text-[11.5px] leading-[1.6] text-white/75">{h.text}</div>
                      <div className="mt-0.5 text-[10px] text-white/28">{new Date(h.at).toLocaleString()}</div>
                    </div>
                    <button
                      className="shrink-0 rounded-md bg-white/8 px-1.5 py-0.5 text-[10.5px] text-white/70 hover:bg-[#13d5ff]/20 hover:text-white"
                      onClick={() => applyHistory(h.text)}
                      title="填回这个节点的提示词"
                    >
                      填入
                    </button>
                  </div>
                ))}
                {hist.length === 0 && (
                  <div className="py-12 text-center text-[12px] text-white/30">
                    还没有{histKind === 'video' ? '视频' : '图片'}历史提示词：点一次生成就会自动记一条
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
/** 文本 / 脚本节点的 AI：走通用写作逻辑，不套 H3 视频规则（避免串台） */
function AiTextRow({ kind, value, onChange }: { kind: 'text' | 'script'; value: string; onChange: (v: string) => void }): JSX.Element {
  const config = useApp((s) => s.config)
  const toast = useApp((s) => s.toast)
  const [busy, setBusy] = useState(false)
  const run = async (): Promise<void> => {
    if (!llmReady(config)) return toast(llmMissingHint(), 'warn')
    if (!value.trim()) return toast('先写几句素材，再让 AI 展开', 'warn')
    setBusy(true)
    try {
      const system =
        kind === 'script'
          ? '你是竖屏短剧 / 宣传片的分镜编剧。把用户给的素材整理成可直接拍摄的分镜脚本：按「镜头 1 / 2 / 3…」编号，每镜写：时长、景别、画面内容、运镜、台词或旁白。中文输出，信息不足时补合理细节；不要解释，不要输出 JSON。'
          : '你是中文创作助理。把用户文本改写得清晰、具体、可直接使用，保留原意与关键信息；不要解释，不要加标题，只输出正文。'
      const r = await callLlm({ system, user: value, temperature: 0.6, maxTokens: 2500 })
      onChange(stripThink(r.text))
      toast(kind === 'script' ? '已整理成分镜脚本' : '文本已改写', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(false)
    }
  }
  return (
    <button
      data-nodrag
      disabled={busy}
      onClick={() => void run()}
      className="mt-1.5 flex h-7 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.05] px-2.5 text-[11.5px] text-white/70 hover:bg-white/10 disabled:opacity-50"
    >
      <Icon name="sparkle" size={11} />
      {busy ? '处理中…' : kind === 'script' ? 'AI 整理分镜' : 'AI 改写'}
    </button>
  )
}

function TextPanel({
  value,
  onChange,
  onClose,
  kind
}: {
  value: string
  onChange: (v: string) => void
  onClose: () => void
  kind: 'text' | 'script'
}): JSX.Element {
  const [promptOpen, setPromptOpen] = useState(false)
  return (
    <div>
      <div className="mb-2 flex items-center gap-1.5">
        <div className="relative">
          <ToolButton icon="wand" label="预设提示词" onClick={() => setPromptOpen((v) => !v)} active={promptOpen} />
          <Popover open={promptOpen} onClose={() => setPromptOpen(false)} width={260}>
            {PROMPT_PRESETS.map((g) => (
              <div key={g.group}>
                <div className="px-2 pb-1 pt-1.5 text-[10.5px] text-white/30">{g.group}</div>
                {g.items.map((it) => (
                  <MenuItem key={it.label} label={it.label} onClick={() => { onChange(it.prompt); setPromptOpen(false) }} />
                ))}
              </div>
            ))}
          </Popover>
        </div>
        <div className="ml-auto">
          <button className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8" onClick={onClose}>
            <Icon name="chevron" size={13} />
          </button>
        </div>
      </div>
      <FixedTextarea
        value={value}
        onChange={onChange}
        rows={4}
        placeholder="写提示词、笔记、脚本…"
        overlayTitle="编辑节点文本"
        className="bg-transparent px-1 text-[14px] leading-[1.65] text-white/85 outline-none placeholder:text-white/25"
      />
      <AiTextRow kind={kind} value={value} onChange={onChange} />
    </div>
  )
}

function ComingSoon({ kind }: { kind: NodeKind }): JSX.Element {
  const label = kind === 'script' ? '脚本节点' : kind === 'editor' ? '剪辑器节点' : '素材节点'
  return (
    <div className="flex items-center gap-2 py-3 text-[13px] text-white/45">
      <Icon name="clock" size={14} />
      {label}：界面已占位，等后续接入
    </div>
  )
}

/** 素材节点最小面板（P1-7）：换内容 / 设为参考图 / 删除 */
function AssetNodePanel({
  node,
  onPatch,
  onDelete,
  onClose
}: {
  node: CanvasNodeData
  onPatch: (p: Partial<CanvasNodeData>) => void
  onDelete: () => void
  onClose: () => void
}): JSX.Element {
  const assets = useApp((s) => s.assets)
  const [pickerOpen, setPickerOpen] = useState(false)
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[13px] font-medium">
          <Icon name="folder" size={13} className="text-white/55" />
          素材节点
        </span>
        <button className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white" onClick={onClose}>
          <Icon name="x" size={12} />
        </button>
      </div>
      {node.assetPath && (
        <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1.5">
          <Icon name="image" size={12} className="shrink-0 text-white/45" />
          <span className="truncate text-[12px] text-white/70">{node.assetName ?? '内容'}</span>
          {node.assetWidth && node.assetHeight && (
            <span className="ml-auto shrink-0 text-[11.5px] tabular-nums text-white/40">
              {node.assetWidth} × {node.assetHeight}
            </span>
          )}
        </div>
      )}
      <div className="flex gap-1.5">
        <ToolButton
          icon="upload"
          label="更换内容"
          onClick={() => {
            void (async () => {
              const files = await window.api.system.openFile({
                filters: [
                  { name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a', 'aac'] }
                ]
              })
              if (!files[0]) return
              onPatch({
                assetPath: files[0],
                assetName: files[0].split(/[\\/]/).pop() ?? '内容'
              })
            })()
          }}
        />
        <ToolButton icon="grid" label="素材库" onClick={() => setPickerOpen(true)} />
        <ToolButton icon="trash" label="删除节点" onClick={onDelete} />
      </div>
      <AssetPicker
        open={pickerOpen}
        kind="image"
        assets={assets}
        onPick={(a) => {
          const ratio = a.width && a.height ? a.height / a.width : 0.62
          const w = a.width && a.height ? Math.min(560, Math.max(220, Math.round(Math.sqrt((480 * 480) / Math.max(0.2, ratio))))) : node.w
          onPatch({
            assetPath: a.filePath,
            assetName: a.fileName,
            assetWidth: a.width,
            assetHeight: a.height,
            w,
            h: Math.round(w * ratio)
          })
          setPickerOpen(false)
        }}
        onLocalFile={onClose}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  )
}

const VID_EXT = /\.(mp4|mov|webm|mkv|avi)$/i
const META_IMG = /\.(png|jpe?g|webp|bmp)$/i

/** 找这条节点真正能当「参考视频」用的文件：优先上游连入的视频，其次节点自己已有的产物 */
function upVideoOf(node: CanvasNodeData, up?: CanvasNodeData[]): string {
  const hit = (up ?? []).find((u) => u.assetPath && VID_EXT.test(u.assetPath))
  if (hit?.assetPath) return hit.assetPath
  return node.assetPath && VID_EXT.test(node.assetPath) ? node.assetPath : ''
}

/**
 * 视频工具条：检测切镜 / 看片写词。
 * 都是「本地能立刻出结果」的活，不占用渲染队列，所以放在参数条下面单独一行。
 */
function NodeTools({
  node,
  upVideo,
  toast,
  onPatch
}: {
  node: CanvasNodeData
  upVideo: string
  toast: (text: string, kind?: 'ok' | 'error' | 'warn' | 'info') => void
  onPatch: (patch: Partial<CanvasNodeData>) => void
}): JSX.Element | null {
  const [busy, setBusy] = useState<'' | 'cuts' | 'watch'>('')
  const [tip, setTip] = useState('')
  if (!upVideo) return null
  const gen = node.tela ?? {}
  const roleImage = (node.video?.refImages ?? []).find((p) => META_IMG.test(p)) ?? (node.refs ?? []).find((p) => META_IMG.test(p)) ?? ''

  const detect = async (): Promise<void> => {
    setBusy('cuts')
    setTip('')
    try {
      const r = await window.api.tela.detectCuts({ videoPath: upVideo })
      const segs = r.segments ?? []
      if (!segs.length || segs.length < 2) {
        setTip('没检测到切点：这条是单镜头，直接按时长生成即可')
        return
      }
      const plan = segs.map((s) => ({ seconds: Math.max(1, Math.round((s.end - s.start) * 100) / 100) }))
      const total = Math.max(1, Math.round(r.duration || plan.reduce((a, b) => a + b.seconds, 0)))
      onPatch({ tela: { ...gen, submode: 'shots', seconds: total, shotsPlan: plan } })
      toast(`切点 ${r.cuts.length} 个，已写成 ${plan.length} 镜的分镜计划（提示词可用 || 逐镜对应）`, 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy('')
    }
  }

  const watch = async (): Promise<void> => {
    if (!roleImage) {
      toast('看片写词需要一张角色参考图：先放一张图再点', 'warn')
      return
    }
    setBusy('watch')
    setTip('')
    try {
      const r = await window.api.tela.watchPrompt({ videoPath: upVideo, roleImage })
      const p = (r.prompt ?? r.text ?? '').trim()
      if (!p) {
        setTip('后端没返回提示词（检查设置页里 LLM 通道是否已配置）')
        return
      }
      onPatch({ text: p })
      toast('已按参考视频写好提示词', 'ok')
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy('')
    }
  }

  return (
    <div className="space-y-1 rounded-lg border border-white/8 bg-black/20 px-2 py-1.5">
      <div className="flex items-center gap-1.5">
        <span className="text-[10.5px] text-white/45">视频工具</span>
        {gen.submode === 'shots' ? (
          <button
            className="ml-auto flex h-6 items-center gap-1 rounded-md bg-white/8 px-2 text-[10.5px] text-white/75 hover:bg-white/14 disabled:opacity-40"
            disabled={busy !== ''}
            onClick={() => void detect()}
            title="按画面变化找切点，一键写成逐镜分镜"
          >
            <Icon name="wand" size={10} />
            {busy === 'cuts' ? '检测中…' : '检测切镜'}
          </button>
        ) : null}
        <button
          className="flex h-6 items-center gap-1 rounded-md bg-white/8 px-2 text-[10.5px] text-white/75 hover:bg-white/14 disabled:opacity-40"
          disabled={busy !== ''}
          onClick={() => void watch()}
          title="参考视频 + 角色图 → 生成提示词"
        >
          <Icon name="sparkle" size={10} />
          {busy === 'watch' ? '写词中…' : '看片写词'}
        </button>
      </div>
      {tip && <div className="text-[9.5px] leading-relaxed text-white/35">{tip}</div>}
    </div>
  )
}

/** 对比节点：A 铺底、B 裁切叠上，拖节点里的中线看差异 */
function ComparePanel({
  node,
  upstream,
  onPatch,
  onClose
}: {
  node: CanvasNodeData
  upstream?: CanvasNodeData[]
  onPatch: (p: Partial<CanvasNodeData>) => void
  onClose: () => void
}): JSX.Element {
  const c = node.compare ?? {}
  const ups = (upstream ?? []).filter((x) => !!x.assetPath)
  // 与节点里渲染的顺序保持一致：手动优先，空位按连线顺序取上游（第 1 条 → A，第 2 条 → B）
  const upA = c.a ? undefined : ups[0]
  const upB = c.b ? undefined : upA ? ups[1] : ups.find((x) => x.assetPath !== c.a)
  const pick = async (slot: 'a' | 'b'): Promise<void> => {
    const files = await window.api.system.openFile({
      filters: [
        { name: '图片或视频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'mp4', 'mov', 'webm', 'mkv'] }
      ]
    })
    if (!files[0]) return
    const name = files[0].split(/[\\/]/).pop() ?? '素材'
    onPatch({ compare: slot === 'a' ? { ...c, a: files[0], aName: name } : { ...c, b: files[0], bName: name } })
  }
  const row = (slot: 'a' | 'b', manualPath?: string, name?: string, fromUp?: CanvasNodeData): JSX.Element => {
    const text = manualPath
      ? (name ?? manualPath.split(/[\\/]/).pop() ?? '素材')
      : fromUp
        ? `上游「${NODE_CN[fromUp.kind] ?? '节点'} ${fromUp.seq}」`
        : '未选素材'
    return (
      <div className="flex items-center gap-2 rounded-lg bg-white/[0.04] px-2.5 py-1.5">
        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-white/10 text-[11px] font-medium text-white/70">
          {slot.toUpperCase()}
        </span>
        <span className={`truncate text-[12px] ${fromUp && !manualPath ? 'text-[#13d5ff]/80' : 'text-white/70'}`}>
          {text}
        </span>
        {manualPath ? (
          <button
            className="ml-auto shrink-0 rounded px-1.5 py-0.5 text-[10.5px] text-white/40 hover:bg-white/8 hover:text-white"
            onClick={() =>
              onPatch({
                compare:
                  slot === 'a' ? { ...c, a: undefined, aName: undefined } : { ...c, b: undefined, bName: undefined }
              })
            }
            title="清掉这一侧（清掉后会自动用上游）"
          >
            清除
          </button>
        ) : fromUp ? (
          <span className="ml-auto shrink-0 text-[10px] text-[#13d5ff]/60">连线自动</span>
        ) : null}
      </div>
    )
  }

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[13px] font-medium">
          <Icon name="layers" size={13} className="text-white/55" />
          对比节点
        </span>
        <button
          className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/8 hover:text-white"
          onClick={onClose}
        >
          <Icon name="x" size={12} />
        </button>
      </div>
      {row('a', c.a, c.aName, upA)}
      {row('b', c.b, c.bName, upB)}
      <div className="flex gap-1.5">
        <ToolButton icon="upload" label="选 A" onClick={() => void pick('a')} />
        <ToolButton icon="upload" label="选 B" onClick={() => void pick('b')} />
        <ToolButton
          icon="refresh"
          label="交换"
          disabled={!c.a && !c.b}
          onClick={() => onPatch({ compare: { a: c.b, b: c.a, aName: c.bName, bName: c.aName } })}
        />
      </div>
      {ups.length > 0 && (
        <div className="text-[10.5px] text-white/45">
          上游已连 {ups.length} 条（有产物的）：按连线顺序自动排 A / B，手动选的覆盖自动值。
        </div>
      )}
      <div className="text-[10.5px] leading-relaxed text-white/35">
        节点里那条竖线可以左右拖：左边显示 A，右边显示 B。也可以把素材直接从素材广场或系统拖进节点。
        两边都是视频时，B 会跟着 A 的播放进度走。
      </div>
    </div>
  )
}

/** 节点类型的中文称呼，面板里显示「图片 28」这种标题用 */
const NODE_CN: Record<string, string> = {
  image: '图片',
  video: '视频',
  upscale: '超分',
  text: '文本',
  script: '脚本',
  audio: '音频',
  asset: '素材',
  config: '配置',
  compare: '对比'
}