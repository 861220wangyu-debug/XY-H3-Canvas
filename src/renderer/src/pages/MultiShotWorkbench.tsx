import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Icon } from '../components/Icon'
import { SAMPLER_OPTIONS } from '@shared/presets'
import { demoteUnsourcedH3Refs } from '@shared/h3'
import { loadScan, useTelaScan } from '../lib/telaModels'
import { LoraPicker } from '../components/canvas/LoraPicker'
import { LoraStrengthInput } from '../components/canvas/LoraStrengthInput'
import { TelaExpert } from '../components/canvas/TelaExpert'
import { LayersParams } from '../components/canvas/LayersParams'
import { PromptEditor, type MentionCandidate, type MentionChip } from '../components/canvas/PromptEditor'
import { TextOverlay } from '../components/canvas/NodePanel'
import { CanvasLogsPanel } from './SettingsTelaExtras'
import TrumanStage from './TrumanStage'
import type { DirectorPlan } from '../lib/director'
import type { TelaScan } from '@shared/tela'
import { Thumb } from '../components/Thumb'
import { assetUrl, useApp } from '../lib/store'
import { recipeParamsWithHardware } from '@shared/hardwareProfile'
import { callLlm, llmMissingHint, llmReady } from '../lib/ai'
import { shotPromptProblems } from '../lib/drama-graph'
import type { Job, NodeGen } from '@shared/types'

type WbStatus = 'idle' | 'waiting' | 'queued' | 'running' | 'done' | 'error'
type WbMode = 'continuous' | 'independent'

interface WbShot {
  id: string
  title: string
  prompt: string
  /** AI 优化/扩写前保留的原中文提示词（可在「文本对照」里查看、修改、恢复） */
  sourcePrompt?: string
  /** 内置 3D 导演台：AI 解析 / 人工编辑后的白模预演方案（随分镜保存） */
  director?: DirectorPlan
  /** 白模预演导出的 MP4（项目素材库路径） */
  previsVideo?: string
  /** TrumanMap 预演场景最近一次保存时间；场景主体按 shotId 存在工程目录 */
  trumanUpdatedAt?: number
  seconds: number
  extraRefs: string[]
  /** 连续模式：写 shots[].chain；逐镜模式仅在 chainMode=keyframe 时用上一镜尾帧作 --first-frame */
  chainPrev?: boolean
  /**
   * 逐镜承接方式（与其他模式互斥，只能选一个）：
   * off=不承接；keyframe=首尾帧锁定（最后 1 帧 --first-frame）；extend22/extend5=原生抽帧续接 --extend（锚定最后 22/5 帧）
   */
  chainMode?: 'off' | 'keyframe' | 'extend22' | 'extend5'
  /** 旧版兼容字段（归一化到 chainMode 后仅作保存兼容） */
  chainTailFrames?: 5 | 22
  /** 最近一次逐镜提交时从上一镜成片提取的尾帧（项目内资产） */
  softFirstFrame?: string
  resultPath?: string
  /** 本镜实际生成耗时（秒，来自 Tela 任务 elapsed_sec；仅逐镜独立生成时可用） */
  elapsedSec?: number
  jobId?: string
  status?: WbStatus
  error?: string
  progress?: number
  /** 锁定后不参与逐镜自动/批量生成；已有成片仍可作为后续镜头的承接尾帧来源 */
  locked?: boolean
}

interface WbEpisode {
  id: string
  title: string
  mode: WbMode
  shots: WbShot[]
  resultPath?: string
  exportPath?: string
  jobId?: string
  status?: WbStatus
  error?: string
  progress?: number
}

interface WbDoc {
  version: 1
  title: string
  aspect: string
  mp: string
  globalImages: string[]
  globalAudios: string[]
  episodes: WbEpisode[]
  exportPath?: string
  /** 生成参数（整部多分镜共用；逐镜模式下作为每个视频任务的默认值） */
  sampler: string
  steps: number
  cfg: number
  seed: number
  lora: string
  loraStrength: number
  negative: string
  /** 与画布「专家参数」同源的完整 VideoGenReq 参数（副 LoRA、量化、Shift、Spark、Cache、窗口等） */
  recipeParams: Record<string, unknown>
  denoise?: number
  /** 与画布「潜空间二采」和「生成后像素超分」同源字段 */
  latentUpscaler?: string
  latentUpscalerMode?: NodeGen['latentUpscalerMode']
  latentUpscalerS1?: number
  latentUpscalerS2?: number
  latentUpscalerSplitSigma?: number
  latentUpscalerDenoise?: number
  latentUpscalerScale?: number
  latentUpscalerSteps?: number
  latentUpscalerSize?: string
  postUpscale?: boolean
  upscaler?: string
  upscalerScale?: number
  upscalerQuant?: string
  upscalerDetail?: number
  upscalerInterval?: number
  upscalerColorFix?: string
  updatedAt: number
}

/** 可跨项目/跨用户分享的纯生成参数；不得包含分镜正文、项目素材或参考文件。 */
interface WbGenerationConfig {
  aspect: string
  mp: string
  sampler: string
  steps: number
  cfg: number
  seed: number
  lora: string
  loraStrength: number
  negative: string
  recipeParams: Record<string, unknown>
  denoise?: number
  latentUpscaler?: string
  latentUpscalerMode?: NodeGen['latentUpscalerMode']
  latentUpscalerS1?: number
  latentUpscalerS2?: number
  latentUpscalerSplitSigma?: number
  latentUpscalerDenoise?: number
  latentUpscalerScale?: number
  latentUpscalerSteps?: number
  latentUpscalerSize?: string
  postUpscale?: boolean
  upscaler?: string
  upscalerScale?: number
  upscalerQuant?: string
  upscalerDetail?: number
  upscalerInterval?: number
  upscalerColorFix?: string
}

const GEN_CONFIG_KIND = 'h3-multishot-generation-config'
const GEN_CONFIG_KEYS = [
  'aspect', 'mp', 'sampler', 'steps', 'cfg', 'seed',
  'lora', 'loraStrength', 'negative', 'recipeParams', 'denoise',
  'latentUpscaler', 'latentUpscalerMode', 'latentUpscalerS1', 'latentUpscalerS2',
  'latentUpscalerSplitSigma', 'latentUpscalerDenoise', 'latentUpscalerScale',
  'latentUpscalerSteps', 'latentUpscalerSize', 'postUpscale', 'upscaler',
  'upscalerScale', 'upscalerQuant', 'upscalerDetail', 'upscalerInterval', 'upscalerColorFix'
] as const

type WbUpscaleFieldKey =
  | 'latentUpscaler' | 'latentUpscalerMode' | 'latentUpscalerS1' | 'latentUpscalerS2'
  | 'latentUpscalerSplitSigma' | 'latentUpscalerDenoise' | 'latentUpscalerScale'
  | 'latentUpscalerSteps' | 'latentUpscalerSize'
  | 'postUpscale' | 'upscaler' | 'upscalerScale' | 'upscalerQuant'
  | 'upscalerDetail' | 'upscalerInterval' | 'upscalerColorFix'
type WbUpscaleFields = Partial<Pick<WbDoc, WbUpscaleFieldKey>>

function emptyUpscaleFields(): WbUpscaleFields {
  return {
    latentUpscaler: undefined, latentUpscalerMode: undefined, latentUpscalerS1: undefined,
    latentUpscalerS2: undefined, latentUpscalerSplitSigma: undefined, latentUpscalerDenoise: undefined,
    latentUpscalerScale: undefined, latentUpscalerSteps: undefined, latentUpscalerSize: undefined,
    postUpscale: undefined, upscaler: undefined, upscalerScale: undefined, upscalerQuant: undefined,
    upscalerDetail: undefined, upscalerInterval: undefined, upscalerColorFix: undefined
  }
}

/** 从旧文档/导入配置里只挑出合法的二采与超分字段，丢弃空值与非法值。 */
function readUpscaleFields(src: Record<string, unknown>): WbUpscaleFields {
  const out: WbUpscaleFields = {}
  const text = (key: keyof WbDoc, allowOff = false): string | undefined => {
    const v = typeof src[key] === 'string' ? String(src[key]).trim() : ''
    return v && !['none', 'auto'].includes(v.toLowerCase()) && (allowOff || v.toLowerCase() !== 'off') ? v : undefined
  }
  const num = (key: keyof WbDoc): number | undefined => {
    const v = Number(src[key])
    return typeof src[key] !== 'undefined' && src[key] !== '' && Number.isFinite(v) ? v : undefined
  }
  const latent = text('latentUpscaler')
  if (latent) out.latentUpscaler = latent
  const mode = String(src.latentUpscalerMode ?? '').trim()
  if (mode === 'split' || mode === 'refine' || mode === 'upscale_only') out.latentUpscalerMode = mode
  const size = text('latentUpscalerSize')
  if (size) out.latentUpscalerSize = size
  for (const key of ['latentUpscalerS1', 'latentUpscalerS2', 'latentUpscalerSplitSigma', 'latentUpscalerDenoise', 'latentUpscalerScale', 'latentUpscalerSteps', 'upscalerScale', 'upscalerDetail', 'upscalerInterval'] as const) {
    const v = num(key)
    if (v !== undefined) (out as Record<string, unknown>)[key] = v
  }
  const upscaler = text('upscaler')
  if (upscaler) out.upscaler = upscaler
  const quant = text('upscalerQuant')
  if (quant) out.upscalerQuant = quant
  const colorFix = text('upscalerColorFix', true)
  if (colorFix) out.upscalerColorFix = colorFix
  if (src.postUpscale === true || src.postUpscale === 'true' || src.postUpscale === 1) out.postUpscale = true
  return out
}

/** 工作台里的二采/超分字段原样转成 NodeGen 顶层参数，交给 mapping.proBits 下发。 */
function wbUpscaleParams(d: WbDoc): Partial<NodeGen> {
  const fields: WbUpscaleFields = readUpscaleFields(d as unknown as Record<string, unknown>)
  if (!fields.latentUpscaler) {
    delete fields.latentUpscalerMode
    delete fields.latentUpscalerSize
    delete fields.latentUpscalerS1
    delete fields.latentUpscalerS2
    delete fields.latentUpscalerSplitSigma
    delete fields.latentUpscalerDenoise
    delete fields.latentUpscalerScale
    delete fields.latentUpscalerSteps
  }
  if (!fields.postUpscale || !fields.upscaler) {
    delete fields.upscaler
    delete fields.upscalerScale
    delete fields.upscalerQuant
    delete fields.upscalerDetail
    delete fields.upscalerInterval
    delete fields.upscalerColorFix
  }
  return fields as Partial<NodeGen>
}

/** recipeParams 中若混入这些键，一律视为素材/分镜内容，不允许随参数预设分享。 */
const CONTENT_RECIPE_KEYS = new Set([
  'prompt', 'positive_prompt', 'negative_prompt',
  'image', 'images', 'input_image', 'init_image', 'source_image', 'reference_images',
  'first_frame', 'last_frame', 'first_frame_path', 'last_frame_path',
  'video', 'videos', 'source_video', 'reference_videos', 'extend_clip', 'tail_clip',
  'audio', 'audios', 'reference_audios'
])

/**
 * 机器调度/本机环境字段已统一到 H3/Tela 总控，不随多分镜参数配置分享；
 * 旧工程文档中的原值仍保留在项目 JSON 中，但生成映射不会读取。
 */
const GLOBAL_MACHINE_RECIPE_KEYS = new Set([
  'gpu_limit',
  'vram_budget',
  'ram_budget',
  'spill_dir',
  'qkv_chunk',
  'preload_codecs'
])

type ExtraLoraRow = { file: string; strength: number; sigma?: string; blocks?: string }

function readExtraLoras(value: unknown): ExtraLoraRow[] {
  if (!Array.isArray(value)) return []
  return value.map((item) => {
    const row = item && typeof item === 'object' ? (item as Record<string, unknown>) : {}
    const strength = Number(row.strength)
    return {
      file: typeof row.file === 'string' ? row.file : '',
      strength: Number.isFinite(strength) ? strength : 1,
      ...(typeof row.sigma === 'string' && row.sigma.trim() ? { sigma: row.sigma.trim() } : {}),
      ...(typeof row.blocks === 'string' && row.blocks.trim() ? { blocks: row.blocks.trim() } : {})
    }
  })
}

const ASPECTS = ['9:16', '16:9', '1:1', '4:3', '3:4']
const MPS = ['0.4', '0.5', '0.7', '0.98', '1.5', '2.0', 'auto']
const MP_LABELS: Record<string, string> = {
  '0.4': '0.4 百万像素',
  '0.5': '0.5 百万像素',
  '0.7': '0.7 百万像素',
  '0.98': '0.98 百万像素（约 1MP）',
  '1.5': '1.5 百万像素',
  '2.0': '2.0 百万像素（2MP）',
  auto: '自动'
}
const PX_PER_SEC = 34
const IMG_EXT_RE = /\.(png|jpe?g|webp|bmp|gif|avif)$/i
const VID_EXT_RE = /\.(mp4|mov|webm|mkv|avi|h265)$/i
const AUD_EXT_RE = /\.(wav|mp3|m4a|flac|ogg|aac)$/i

type PickerTab = 'project' | 'global'
type PickerOrigin = 'canvas' | 'storyboard' | 'upload' | 'reference' | 'library' | 'global'
interface PickerRow {
  path: string
  label: string
  scope: PickerTab
  origin: PickerOrigin
  media: 'image' | 'audio' | 'video'
  createdAt: number
  /** 视频素材在确认选择时需要先提取最后一帧，再作为图片参考加入 */
  useTailFrame?: boolean
}

const uid = (p: string): string => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
const clampSec = (v: unknown): number => Math.max(1, Math.min(15, Math.round(Number(v) || 5)))
const sumSec = (shots: WbShot[]): number => shots.reduce((a, s) => a + clampSec(s.seconds), 0)
const fileName = (p: string): string => p.split(/[\\/]/).pop() || p
/** 生成耗时角标格式：<60 秒显示 37s；>=60 秒显示 2:15 */
const formatElapsedBadge = (sec: number): string => {
  const n = Math.max(0, Math.round(sec))
  return n < 60 ? `${n}s` : `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`
}
const formatElapsedText = (sec: number): string => {
  const n = Math.max(0, Math.round(sec))
  return n < 60 ? `${n} 秒` : `${Math.floor(n / 60)} 分 ${n % 60} 秒`
}

const H3_EN_SECTIONS = ['subject_definitions:', 'summary:', 'retention_analysis:', 'detailed_description:', 'overall_soundscape:', 'non_diegetic_music:'] as const

/** 校验 H3 官方六段式英文提示词（AI 优化/扩写输出必须通过） */
function h3EnglishPromptProblems(text: string): string[] {
  const problems: string[] = []
  const raw = String(text ?? '').replace(/\r\n/g, '\n').trim()
  if (!raw) return ['提示词为空']
  const lines = raw.split('\n')
  const firstNonEmpty = lines.find((l) => l.trim())?.trim() || ''
  if (firstNonEmpty !== H3_EN_SECTIONS[0]) problems.push('必须以 subject_definitions: 开头，六段之前不能有前言或 Markdown 标题')
  const idx = H3_EN_SECTIONS.map((h) => lines.findIndex((l) => l.trim() === h))
  H3_EN_SECTIONS.forEach((h, i) => {
    if (idx[i] < 0) problems.push(`缺少段首 ${h}`)
    else if (lines.filter((l) => l.trim() === h).length > 1) problems.push(`段首 ${h} 重复`)
  })
  for (let i = 1; i < idx.length; i += 1) {
    if (idx[i] >= 0 && idx[i - 1] >= 0 && idx[i] < idx[i - 1]) {
      problems.push('六段顺序不对，必须是 subject_definitions → summary → retention_analysis → detailed_description → overall_soundscape → non_diegetic_music')
      break
    }
  }
  for (let i = 0; i < idx.length; i += 1) {
    if (idx[i] < 0) continue
    let next = -1
    for (let j = i + 1; j < idx.length; j += 1) {
      if (idx[j] > idx[i]) {
        next = idx[j]
        break
      }
    }
    const body = lines.slice(idx[i] + 1, next >= 0 ? next : lines.length).join('\n').trim()
    if (!body) problems.push(`${H3_EN_SECTIONS[i]} 段内没有内容`)
    if (H3_EN_SECTIONS[i] === 'detailed_description:' && body) {
      if (!/^\[Shot\s+1\]/m.test(body)) problems.push('detailed_description 缺少独占一行的 [Shot 1]')
      if (!/\d{2}:\d{2}\.\d{3}\s*[–-]\s*\d{2}:\d{2}\.\d{3}/.test(body)) problems.push('detailed_description 缺少 MM:SS.mmm–MM:SS.mmm 格式时间码')
    }
  }
  // 对白块 <d>...</d> 默认允许中文台词；中文引号 “...” / 「...」 内的原文（画面文字/引用）也保留中文；其余正文必须英文
  const outsideDialogue = raw
    .replace(/<d>[\s\S]*?<\/d>/g, '')
    .replace(/“[^”]*”/g, '')
    .replace(/「[^」]*」/g, '')
  if (/[\u3400-\u9fff]/.test(outsideDialogue)) problems.push('对白之外的正文仍含中文字符，需要转为英文（<d>...</d> 内台词及 “...” 引号内的中文原文默认保留）')
  return Array.from(new Set(problems))
}

/** 取出六段各自的正文；段首缺失时返回空，交给 h3EnglishPromptProblems 报错 */
function h3SectionBodies(text: string): Record<string, string> {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const idx = H3_EN_SECTIONS.map((h) => lines.findIndex((l) => l.trim() === h))
  const out: Record<string, string> = {}
  for (let i = 0; i < H3_EN_SECTIONS.length; i += 1) {
    if (idx[i] < 0) continue
    let next = lines.length
    for (let j = i + 1; j < H3_EN_SECTIONS.length; j += 1) {
      if (idx[j] > idx[i]) {
        next = idx[j]
        break
      }
    }
    out[H3_EN_SECTIONS[i]] = lines.slice(idx[i] + 1, next).join('\n')
  }
  return out
}

/** 校验已添加素材的 <Picture N>/<Audio N> 是否分别落在 subject_definitions 与 retention_analysis */
function h3ReferenceTagProblems(text: string, tags: string[]): string[] {
  if (!tags.length) return []
  const bodies = h3SectionBodies(text)
  const sub = bodies['subject_definitions:'] ?? ''
  const ret = bodies['retention_analysis:'] ?? ''
  const problems: string[] = []
  for (const tag of tags) {
    if (!sub.includes(tag)) problems.push(`subject_definitions 缺少 ${tag}`)
    if (!ret.includes(tag)) problems.push(`retention_analysis 缺少 ${tag}`)
  }
  return problems
}

/**
 * 对模型输出的轻微漏标做确定性修复：把缺失的 <Picture N> 补进对应定义行，
 * 并把 <Subject N> 行里漏掉的「locked to <Picture N>」补进 retention_analysis。
 * 只在结构完整时动手，不改动模型写的剧情/镜头内容。
 */
function repairH3ReferenceTags(text: string, tags: string[]): string {
  const pictures = tags.filter((t) => /^<Picture \d+>$/.test(t))
  const audios = tags.filter((t) => /^<Audio \d+>$/.test(t))
  if (!pictures.length && !audios.length) return text
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const idx = H3_EN_SECTIONS.map((h) => lines.findIndex((l) => l.trim() === h))
  if (idx.some((i) => i < 0)) return text
  const sectionEnd = (i: number): number => {
    for (let j = i + 1; j < idx.length; j += 1) if (idx[j] > idx[i]) return idx[j]
    return lines.length
  }
  const subStart = idx[0] + 1
  const subEnd = sectionEnd(0)
  const retStart = idx[2] + 1
  const retEnd = sectionEnd(2)

  // 1) subject_definitions：缺 <Picture N> 时，优先补到同编号 <Subject N> 行，其次补到任意未绑定图片的 Subject 行
  const subLines = lines.slice(subStart, subEnd)
  for (const pic of pictures) {
    if (subLines.some((l) => l.includes(pic))) continue
    const n = /\d+/.exec(pic)?.[0] ?? ''
    const sameNum = subLines.findIndex((l) => new RegExp(`<Subject\\s+${n}>`).test(l) && !/<Picture\s+\d+>/.test(l))
    const anyFree = subLines.findIndex((l) => /<Subject\s+\d+>/.test(l) && !/<Picture\s+\d+>/.test(l))
    const at = sameNum >= 0 ? sameNum : anyFree
    if (at >= 0) subLines[at] = `${subLines[at].trim()} Reference image: ${pic}.`
  }
  for (let i = 0; i < subLines.length; i += 1) lines[subStart + i] = subLines[i]

  // 2) retention_analysis：按 subject_definitions 里的 <Subject N> ↔ <Picture N> 映射补全
  const subBody = lines.slice(subStart, subEnd).join('\n')
  const mapping = new Map<string, string>()
  for (const l of subBody.split('\n')) {
    const s = /<Subject\s+\d+>/.exec(l)
    const pic = /<Picture\s+\d+>/.exec(l)
    if (s && pic) mapping.set(s[0], pic[0])
  }
  const retLines = lines.slice(retStart, retEnd)
  for (let i = 0; i < retLines.length; i += 1) {
    const s = /^\s*(<Subject\s+\d+>)/.exec(retLines[i])
    const pic = s ? mapping.get(s[1]) : undefined
    if (pic && !retLines[i].includes(pic)) retLines[i] = `${retLines[i].trim()} Locked to ${pic}.`
  }
  for (const aud of audios) {
    if (!retLines.some((l) => l.includes(aud))) retLines.push(`${aud}: reference - preserved from ${aud}.`)
  }
  lines.splice(retStart, retEnd - retStart, ...retLines)
  return lines.join('\n')
}

type H3SectionKey = (typeof H3_EN_SECTIONS)[number]

const H3_SECTION_PATTERNS: Array<[H3SectionKey, RegExp]> = [
  ['subject_definitions:', /^(?:subject[\s_-]*definitions?|主体(?:定义|设定|描述)|角色(?:定义|设定|描述))$/i],
  ['summary:', /^(?:summary|摘要|概述)$/i],
  ['retention_analysis:', /^(?:retention[\s_-]*analysis|保留分析|一致性分析)$/i],
  ['detailed_description:', /^(?:detailed[\s_-]*description|详细描述|镜头描述)$/i],
  ['overall_soundscape:', /^(?:overall[\s_-]*soundscape|整体声场|声音氛围)$/i],
  ['non_diegetic_music:', /^(?:non[\s_-]*diegetic[\s_-]*music|非剧情音乐|背景音乐)$/i]
]

/** AI 输出偶尔会用 Markdown 标题、编号、全角冒号或中文段首，统一认成 H3 六段段首 */
function matchH3SectionHeading(line: string): { key: H3SectionKey; rest: string } | null {
  let l = line.trim()
  if (!l) return null
  l = l.replace(/^#{1,6}\s*/, '').replace(/^\*\*/, '').replace(/^\d+\s*[).、]\s*/, '').trim()
  if (!l) return null
  const colon = /^([^:：]{1,60})[:：]\s*(.*)$/.exec(l)
  const name = (colon ? colon[1] : l.replace(/\*\*$/, '')).trim().replace(/\*\*$/, '')
  const hit = H3_SECTION_PATTERNS.find(([, re]) => re.test(name))
  if (!hit) return null
  if (!colon) {
    // 只接受「孤立一行段首」，避免把正文里散落的 summary 字样当标题
    if (l.length > 60) return null
    return { key: hit[0], rest: '' }
  }
  return { key: hit[0], rest: (colon[2] || '').trim() }
}

/** 保留原始素材标签前提下，修正越界/未添加的 <Picture N>/<Audio N>，避免整段被校验打回 */
function fixH3RefTagsInText(text: string, allowedPics: string[], allowedAuds: string[]): string {
  const pics = [...allowedPics]
  const auds = [...allowedAuds]
  const usedPics = new Set(Array.from(text.matchAll(/<Picture\s+\d+>/g)).map((m) => m[0]))
  const missingPics = pics.filter((t) => !usedPics.has(t))
  let out = text.replace(/<Picture\s+(\d+)>/g, (m) => {
    if (allowedPics.includes(m)) return m
    if (missingPics.length) return missingPics.shift() as string
    // 没有可一一对应的空位时宁可不写标签，避免把错误参考图硬绑给主体（会造成重影）
    return 'the described subject'
  })
  const usedAuds = new Set(Array.from(out.matchAll(/<Audio\s+\d+>/g)).map((m) => m[0]))
  const missingAuds = auds.filter((t) => !usedAuds.has(t))
  out = out.replace(/<Audio\s+(\d+)>/g, (m) => {
    if (allowedAuds.includes(m)) return m
    if (missingAuds.length) return missingAuds.shift() as string
    return 'the original voice reference'
  })
  return out
}

function h3Timecode(seconds: number): string {
  const total = Math.max(1, Math.round(seconds * 1000))
  const mm = Math.floor(total / 60000)
  const ss = Math.floor((total % 60000) / 1000)
  const ms = total % 1000
  return `${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}.${String(ms).padStart(3, '0')}`
}

function h3FirstSentence(text: string, max = 300): string {
  const plain = text
    .replace(/^\[Shot\s+\d+\].*$/gim, ' ')
    .replace(/\d{2}:\d{2}\.\d{3}\s*[–-]\s*\d{2}:\d{2}\.\d{3}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!plain) return ''
  const m = /^(.{15,300}?[.!?。！？])(?:\s|$)/.exec(plain)
  return (m ? m[1] : plain.slice(0, max)).trim()
}

interface CoerceH3Options {
  durationSec: number
  refTags: string[]
  hasReferences: boolean
}

/**
 * AI 优化/扩写返回没按六段式排版时，不再直接拒绝：根据它已经写出的内容 + 当前分镜素材自动补齐六段，
 * 缺哪段补哪段（标题变体/Markdown/前言/顺序错乱/缺 [Shot 1] 与时间码/漏标签都会修），
 * 让模型输出直接可用；只有正文仍非英文等硬问题才继续走重试/提示。
 */
function coerceH3SixSectionPrompt(raw: string, opts: CoerceH3Options): string {
  let cleaned = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  cleaned = cleaned
    .split('\n')
    .filter((l) => !/^\s*```/.test(l))
    .join('\n')
    .replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\s*\}\}/g, '$1')
    .trim()
  if (!cleaned) return ''

  const allowedPics = opts.refTags.filter((t) => /^<Picture \d+>$/.test(t))
  const allowedAuds = opts.refTags.filter((t) => /^<Audio \d+>$/.test(t))

  const sections: Partial<Record<H3SectionKey, string[]>> = {}
  let current: H3SectionKey | null = null
  let sawHeading = false
  const preamble: string[] = []
  for (const line of cleaned.split('\n')) {
    const head = matchH3SectionHeading(line)
    if (head) {
      current = head.key
      sawHeading = true
      if (!sections[current]) sections[current] = []
      if (head.rest) sections[current]!.push(head.rest)
      continue
    }
    if (current) sections[current]!.push(line)
    else preamble.push(line)
  }

  const bodyOf = (key: H3SectionKey): string => {
    const rawBody = (sections[key] ?? []).join('\n').replace(/\*\*/g, '').trim()
    return rawBody ? fixH3RefTagsInText(rawBody, allowedPics, allowedAuds) : ''
  }

  // 模型完全没写段首（纯正文）时，把去除 Markdown 标题后的正文整体放进 detailed_description；
  // 写了其他段却唯独漏了 detailed_description 时，优先拿 summary / 前言正文兜底，避免塞进一句寒暄
  let detailed = bodyOf('detailed_description:')
  if (!sawHeading) {
    const prose = cleaned
      .split('\n')
      .filter((l) => !/^\s*#{1,6}\s/.test(l))
      .join('\n')
      .trim()
    detailed = fixH3RefTagsInText(prose, allowedPics, allowedAuds)
  } else if (!detailed) {
    const summaryFallback = bodyOf('summary:')
    const preambleFallback = preamble
      .filter((l) => !/^\s*#{1,6}\s/.test(l))
      .join('\n')
      .trim()
    detailed = summaryFallback || preambleFallback
  }
  // 统一 [Shot k] 行格式（去掉模型加的 Markdown 加粗/标题前缀）
  detailed = detailed
    .split('\n')
    .map((l) => (/\[Shot\s+\d+\]/i.test(l) ? l.replace(/^\s*#{1,6}\s*/, '').replace(/\*\*/g, '').trimStart() : l))
    .join('\n')
    .trim()
  if (!detailed) detailed = 'A cinematic shot following the action, characters and camera movement described in the prompt.'

  // 补 detailed_description 必需的 [Shot 1] 与时间码
  const endTc = h3Timecode(opts.durationSec)
  if (!/^\[Shot\s+1\]/m.test(detailed)) {
    detailed = `[Shot 1]\n00:00.000–${endTc}\n${detailed}`
  } else if (!/\d{2}:\d{2}\.\d{3}\s*[–-]\s*\d{2}:\d{2}\.\d{3}/.test(detailed)) {
    detailed = detailed.replace(/^(\[Shot\s+1\][^\n]*)\n?/m, `$1\n00:00.000–${endTc}\n`)
  }

  // subject_definitions：按实际素材标签补齐每个 <Picture N>/<Audio N> 的 <Subject N> 行
  let subjectBody = bodyOf('subject_definitions:')
  const subjLines = subjectBody ? subjectBody.split('\n').filter((l) => l.trim()) : []
  const subjectByPicture = new Map<string, string>()
  for (const l of subjLines) {
    const s = /<Subject\s+\d+>/.exec(l)?.[0]
    const p = /<Picture\s+\d+>/.exec(l)?.[0]
    if (s && p && !subjectByPicture.has(p)) subjectByPicture.set(p, s)
  }
  const pickFreeSubject = (preferred: number): string => {
    const used = new Set(Array.from(subjLines.join('\n').matchAll(/<Subject\s+(\d+)>/g)).map((m) => Number(m[1])))
    if (!used.has(preferred)) return `<Subject ${preferred}>`
    let n = 1
    while (used.has(n)) n += 1
    return `<Subject ${n}>`
  }
  for (const pic of allowedPics) {
    if (subjLines.some((l) => l.includes(pic))) {
      continue
    }
    const pref = Number(/<Picture\s+(\d+)>/.exec(pic)?.[1] ?? subjLines.length + 1)
    const subj = pickFreeSubject(pref)
    subjLines.push(`${subj} is the subject shown in ${pic}, keeping its exact appearance, clothing, and structure from ${pic}.`)
    subjectByPicture.set(pic, subj)
  }
  for (const aud of allowedAuds) {
    if (subjLines.some((l) => l.includes(aud))) continue
    subjLines.push(`${aud} is the voice-timbre reference, preserving the original voice from ${aud}.`)
  }
  if (!subjLines.length) {
    subjLines.push('<Subject 1> is the main subject described in the prompt, keeping a consistent appearance and costume throughout the shot.')
  }
  subjectBody = subjLines.join('\n').trim()

  // retention_analysis：补齐每个素材标签的保留说明
  let retBody = bodyOf('retention_analysis:')
  const retLines = retBody ? retBody.split('\n').filter((l) => l.trim()) : []
  for (const pic of allowedPics) {
    if (retLines.some((l) => l.includes(pic) && /<Subject\s+\d+>/.test(l))) continue
    let subj = subjectByPicture.get(pic)
    if (!subj) {
      // subject_definitions 里可能已有提到该图但没在首行绑定的 <Subject N>，找一个未绑定的
      const bound = new Set(subjectByPicture.values())
      subj = Array.from(subjectBody.matchAll(/<Subject\s+\d+>/g))
        .map((m) => m[0])
        .find((s) => !bound.has(s)) ?? `<Subject ${Number(/<Picture\s+(\d+)>/.exec(pic)?.[1] ?? 1)}>`
      subjectByPicture.set(pic, subj)
    }
    retLines.push(`${subj} (appears in [Shot 1]): fully_preserved - locked to ${pic}, keeping the exact appearance, clothing and structure from ${pic}.`)
  }
  for (const aud of allowedAuds) {
    if (!retLines.some((l) => l.includes(aud))) retLines.push(`${aud}: reference - preserved from ${aud}.`)
  }
  if (!retLines.length) {
    const subjs = Array.from(new Set(subjectBody.match(/<Subject\s+\d+>/g) ?? []))
    if (subjs.length) for (const s of subjs) retLines.push(`${s} (appears in [Shot 1]): fully_preserved - keeping consistent appearance and costume throughout the shot.`)
    else retLines.push('<Subject 1> (appears in [Shot 1]): fully_preserved - keeping consistent appearance and costume throughout the shot.')
  }
  retBody = retLines.join('\n').trim()

  // summary：缺失时从 detailed_description 提炼第一句
  let summaryBody = bodyOf('summary:')
  const prefix = opts.hasReferences ? '[reference generation] ' : '[text generation] '
  if (!summaryBody) {
    const s = h3FirstSentence(detailed)
    summaryBody = `${prefix}${s || 'A cinematic shot following the action described in the prompt.'}`
  } else if (!/^\[(?:reference generation|text generation)[^\]]*\]/i.test(summaryBody)) {
    summaryBody = `${prefix}${summaryBody}`
  }

  const soundBody = bodyOf('overall_soundscape:') || 'Natural ambience and foley synchronized with the action, with clear movement and environment sounds.'
  const musicBody = bodyOf('non_diegetic_music:') || 'N/A'

  return [
    'subject_definitions:',
    subjectBody,
    '',
    'summary:',
    summaryBody,
    '',
    'retention_analysis:',
    retBody,
    '',
    'detailed_description:',
    detailed,
    '',
    'overall_soundscape:',
    soundBody,
    '',
    'non_diegetic_music:',
    musicBody
  ].join('\n')
}

/** 视觉模型不可用或本地图片无法读取时，允许降级为纯标签文本请求。 */
function shouldFallbackWithoutImages(message: string): boolean {
  return /image_url|visual input|vision|multimodal|multi-modal|does not support image|unsupported image|不支持.{0,12}(图片|图像|视觉)|无法.{0,8}(读取|处理).{0,8}(图片|图像)|参考图(不存在|过大)|payload too large|request entity too large|413/i.test(
    message
  )
}

const H3_AI_SYSTEM_PROMPT = [
  'You are an expert MiniMax H3 video prompt writer. Transform the user prompt into a complete, production-ready H3 six-section prompt in ENGLISH.',
  '',
  'OUTPUT FORMAT — follow exactly:',
  '- Output ONLY the final prompt. No explanations, no Markdown, no code fences, no bullet lists, no numbering outside [Shot k].',
  '- Use exactly these six section headers in this exact order, each on its own line:',
  'subject_definitions:',
  'summary:',
  'retention_analysis:',
  'detailed_description:',
  'overall_soundscape:',
  'non_diegetic_music:',
  '- Separate sections with one blank line. No preamble before subject_definitions, no seventh section, never rename the headers.',
  '- Write all scene descriptions, actions, camera language, lighting, ambience, soundscape and music in natural English. Translate all non-dialogue Chinese content to English, EXCEPT text enclosed in Chinese quotation marks “...” (on-screen text, signage, letters, quoted wording): keep the exact Chinese inside “...” untouched and always keep the quotation marks; transliterate proper names with pinyin if needed.',
  '- DIALOGUE DEFAULT RULE: Keep all dialogue in its original Chinese wording inside <d>[Chinese] ...</d>. NEVER translate Chinese dialogue to English unless the original prompt explicitly requests English dialogue (e.g. “用英文台词 / English dialogue / say it in English”). If and only if English dialogue is explicitly requested, write that dialogue as <d>[English] ...</d>. Do not leave Chinese anywhere outside <d>...</d> or “...” quoted text.',
  '- Keep only these technical tags exactly as-is: <Subject N>, <Picture N>, <Audio N>, <Video N>, [Shot k], fully_preserved, [reference generation], [text generation], [English], <d>...</d>.',
  '',
  'SECTION RULES:',
  '1. subject_definitions: define every tracked subject on its own line. When reference materials are supplied, write e.g. "<Subject 1> is the character in <Picture 1>, with the exact appearance, face, hair and clothing details ...". Match <Subject N> to <Picture N> when referring to that picture. For audio, write "<Audio 1> is the voice-timbre reference for <Subject 1> (S1), containing ...". Use ONLY reference tags listed in the user message; never invent tags or numbers. If there are no reference materials, define subjects with concrete textual constraints (identity, age, face, hair, clothing, environment structure, props) instead of picture tags.',
  '2. summary: start with "[reference generation] " when reference materials are supplied (use "[reference generation + audio reference] " when audio references are supplied), or "[text generation] " when no references are supplied; then give 1–3 concise English sentences describing the event of this shot using <Subject N>.',
  '3. retention_analysis: one line for every defined <Subject N>, in the form "<Subject N> (appears in [Shot 1]): fully_preserved - locked to <Picture N>, keeping ...". The matching <Picture N> tag MUST be written literally on the same line after "locked to". List every shot where it appears. Add one "<Audio N>: reference - ..." line for each audio reference. Never omit a defined subject.',
  '4. detailed_description: first line is an English style overview (cinematic look, lighting, color palette, lens, texture, depth of field). Then for every beat/shot write [Shot 1], [Shot 2] ... each on its own line, followed by a timecode line in the form 00:00.000–00:03.000 on its own line, then the full English shot description. Timecodes must start at 00:00.000, increase, and fit within the given shot duration. Describe framing, camera position and movement, subject actions, facial expression, light, prop interaction and sound cues concretely. Refer to subjects as <Subject N>. Dialogue must be inside <d>...</d> in detailed_description and give the speaking subject a stable voice label such as (S1); do not repeat dialogue in other sections. Keep the dialogue text in its original Chinese as <d>[Chinese] ...</d> by default; translate it to <d>[English] ...</d> ONLY when the original prompt explicitly asks for English dialogue.',
  '5. overall_soundscape: a concrete English description of ambience, room tone, foley, voices and reverb. Do not leave it empty or only N/A.',
  '6. non_diegetic_music: English description of score mood, instrumentation and rhythm, or N/A if there is no music.',
  '',
  'QUALITY RULES:',
  '- MANDATORY REFERENCE TAG RULE: Every tag listed in "Available reference tags" MUST be preserved exactly as written (same type, same number, same angle brackets). Never delete, translate, merge, renumber, or replace a tag with a description. Each listed <Picture N> and <Audio N> must appear at least twice: once in subject_definitions and once in retention_analysis; also keep it in detailed_description where the referenced subject/voice is used. Never invent a <Picture N> or <Audio N> number that is not in the supplied list.',
  '- If the original prompt contains <Picture N> / <Audio N> tags for supplied materials, keep those tags (do not strip them while translating); the H3 prompt must still apply the same reference images and audio REF sources.',
  '- Preserve every key story intent, character, action, prop, line of dialogue, lighting note and sound cue from the user prompt; fill gaps only with details consistent with it.',
  '- A complete prompt is detailed and shootable. Do not collapse it into a single line or omit sections.',
  '- FINAL SELF-CHECK before returning: for every listed <Picture N>, confirm it literally appears in subject_definitions AND on its matching <Subject N> line in retention_analysis; for every listed <Audio N>, confirm it appears in subject_definitions AND in retention_analysis.',
  '- When rewriting, keep the original structure of events. When expanding, enrich visual, performance, camera, lighting, atmosphere and audio details without changing the core intent.',
  '- Return the final six-section prompt immediately.'
].join('\n')

function newShot(i = 0): WbShot {
  return { id: uid('sh'), title: `镜头 ${i + 1}`, prompt: '', seconds: 5, extraRefs: [], chainPrev: true, chainTailFrames: 22, chainMode: 'extend22', status: 'idle', locked: false }
}

function defaultDoc(): WbDoc {
  return {
    version: 1,
    title: '未命名多分镜',
    aspect: '9:16',
    mp: '0.98',
    globalImages: [],
    globalAudios: [],
    episodes: [{ id: uid('ep'), title: '第 1 集', mode: 'continuous', shots: [newShot(0)] }],
    sampler: 'auto',
    steps: 0,
    cfg: 1,
    seed: -1,
    lora: 'auto',
    loraStrength: 1,
    negative: '',
    recipeParams: {},
    denoise: undefined,
    updatedAt: Date.now()
  }
}

function normalizeDoc(raw: unknown): WbDoc {
  const base = defaultDoc()
  if (!raw || typeof raw !== 'object') return base
  const r = raw as Record<string, unknown>
  if (!Array.isArray(r.episodes) || !r.episodes.length) return base
  const episodes: WbEpisode[] = (r.episodes as unknown[])
    .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
    .map((e, ei) => {
      const shotsRaw = Array.isArray(e.shots) ? (e.shots as unknown[]) : []
      const shots: WbShot[] = shotsRaw
        .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
        .map((s, si) => ({
          id: typeof s.id === 'string' && s.id ? s.id : uid('sh'),
          title: String(s.title ?? `镜头 ${si + 1}`),
          prompt: String(s.prompt ?? '').replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\s*\}\}/g, '$1'),
          sourcePrompt: typeof s.sourcePrompt === 'string' ? s.sourcePrompt : undefined,
          director: s.director && typeof s.director === 'object' ? (s.director as DirectorPlan) : undefined,
          previsVideo: typeof s.previsVideo === 'string' ? s.previsVideo : undefined,
          trumanUpdatedAt: typeof s.trumanUpdatedAt === 'number' ? s.trumanUpdatedAt : undefined,
          seconds: clampSec(s.seconds),
          extraRefs: Array.isArray(s.extraRefs) ? (s.extraRefs as unknown[]).map(String).filter(Boolean) : [],
          chainPrev: s.chainPrev !== false,
          chainTailFrames: s.chainTailFrames === 5 ? 5 : 22,
          chainMode: (['off', 'keyframe', 'extend22', 'extend5'] as const).includes(s.chainMode as never)
            ? (s.chainMode as WbShot['chainMode'])
            : (s.chainTailFrames === 5 ? 'extend5' : s.chainPrev !== false ? 'extend22' : 'off'),
          softFirstFrame: typeof s.softFirstFrame === 'string' ? s.softFirstFrame : undefined,
          resultPath: typeof s.resultPath === 'string' ? s.resultPath : undefined,
          elapsedSec: typeof s.elapsedSec === 'number' && Number.isFinite(s.elapsedSec) && s.elapsedSec >= 0 ? s.elapsedSec : undefined,
          jobId: typeof s.jobId === 'string' ? s.jobId : undefined,
          status: (s.status as WbStatus) || (typeof s.resultPath === 'string' && s.resultPath ? 'done' : 'idle'),
          error: typeof s.error === 'string' ? s.error : undefined,
          progress: typeof s.progress === 'number' ? s.progress : undefined,
          locked: s.locked === true
        }))
      return {
        id: typeof e.id === 'string' && e.id ? e.id : uid('ep'),
        title: String(e.title ?? `第 ${ei + 1} 集`),
        mode: e.mode === 'independent' ? 'independent' : 'continuous',
        shots: shots.length ? shots : [newShot(0)],
        resultPath: typeof e.resultPath === 'string' ? e.resultPath : undefined,
        exportPath: typeof e.exportPath === 'string' ? e.exportPath : undefined,
        jobId: typeof e.jobId === 'string' ? e.jobId : undefined,
        status: (e.status as WbStatus) || 'idle',
        error: typeof e.error === 'string' ? e.error : undefined,
        progress: typeof e.progress === 'number' ? e.progress : undefined
      }
    })
  if (!episodes.length) return base
  return {
    version: 1,
    title: String(r.title ?? base.title),
    aspect: typeof r.aspect === 'string' && ASPECTS.includes(r.aspect) ? r.aspect : '9:16',
    mp: typeof r.mp === 'string' && MPS.includes(r.mp) ? r.mp : '0.98',
    globalImages: Array.isArray(r.globalImages) ? (r.globalImages as unknown[]).map(String).filter(Boolean) : [],
    globalAudios: Array.isArray(r.globalAudios) ? (r.globalAudios as unknown[]).map(String).filter(Boolean) : [],
    episodes,
    exportPath: typeof r.exportPath === 'string' ? r.exportPath : undefined,
    sampler: typeof r.sampler === 'string' && r.sampler ? r.sampler : 'auto',
    steps: typeof r.steps === 'number' && Number.isFinite(r.steps) ? Math.max(0, Math.min(100, Math.round(r.steps))) : 0,
    cfg: typeof r.cfg === 'number' && Number.isFinite(r.cfg) ? Math.max(0, Math.min(20, r.cfg)) : 1,
    seed: typeof r.seed === 'number' && Number.isFinite(r.seed) ? Math.round(r.seed) : -1,
    lora: typeof r.lora === 'string' ? (r.lora === '' ? 'none' : r.lora) : 'auto',
    loraStrength: typeof r.loraStrength === 'number' && Number.isFinite(r.loraStrength) ? r.loraStrength : 1,
    negative: typeof r.negative === 'string' ? r.negative : '',
    recipeParams: r.recipeParams && typeof r.recipeParams === 'object' && !Array.isArray(r.recipeParams) ? { ...(r.recipeParams as Record<string, unknown>) } : {},
    denoise: typeof r.denoise === 'number' && Number.isFinite(r.denoise) ? r.denoise : undefined,
    ...readUpscaleFields(r),
    updatedAt: typeof r.updatedAt === 'number' ? r.updatedAt : Date.now()
  }
}

function stripContentRecipeParams(value: unknown): Record<string, unknown> {
  const clean = (input: unknown): unknown => {
    if (Array.isArray(input)) return input.map(clean)
    if (!input || typeof input !== 'object') return input
    const out: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(input as Record<string, unknown>)) {
      if (CONTENT_RECIPE_KEYS.has(key) || GLOBAL_MACHINE_RECIPE_KEYS.has(key)) continue
      out[key] = clean(item)
    }
    return out
  }
  const result = clean(value)
  return result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : {}
}

function generationConfigFromDoc(d: WbDoc): WbGenerationConfig {
  return {
    aspect: d.aspect,
    mp: d.mp,
    sampler: d.sampler,
    steps: d.steps,
    cfg: d.cfg,
    seed: d.seed,
    lora: d.lora,
    loraStrength: d.loraStrength,
    negative: d.negative,
    recipeParams: stripContentRecipeParams(d.recipeParams),
    ...(typeof d.denoise === 'number' && Number.isFinite(d.denoise) ? { denoise: d.denoise } : {}),
    ...readUpscaleFields(d as unknown as Record<string, unknown>)
  }
}

function parseGenerationConfig(text: string): WbGenerationConfig {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('文件不是合法 JSON')
  }
  if (!raw || typeof raw !== 'object') throw new Error('配置文件内容无效')
  const wrapper = raw as Record<string, unknown>
  const source = wrapper.kind === GEN_CONFIG_KIND && wrapper.generation && typeof wrapper.generation === 'object'
    ? wrapper.generation as Record<string, unknown>
    : wrapper

  if (Array.isArray(source.episodes) || Array.isArray(source.shots) || typeof source.shotsJson === 'string') {
    throw new Error('这是分镜内容文件，不是生成参数配置；请使用「短剧工厂导入」')
  }
  if (!GEN_CONFIG_KEYS.some((key) => key in source)) {
    throw new Error('未找到可导入的生成参数字段')
  }

  const num = (key: string, fallback: number, min: number, max: number): number => {
    const n = Number(source[key])
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fallback
  }
  const str = (key: string, fallback: string): string => {
    const v = source[key]
    return typeof v === 'string' ? v : fallback
  }
  const sampler = str('sampler', 'auto')
  const aspect = str('aspect', '9:16')
  const mp = str('mp', '0.98')
  const denoise = Number(source.denoise)

  const rawLoraStrength = Number(source.loraStrength)
  return {
    aspect: ASPECTS.includes(aspect) ? aspect : '9:16',
    mp: MPS.includes(mp) ? mp : '0.98',
    sampler: SAMPLER_OPTIONS.some((o) => o.id === sampler) ? sampler : 'auto',
    steps: Math.round(num('steps', 0, 0, 200)),
    cfg: num('cfg', 1, 0, 100),
    seed: Math.trunc(num('seed', -1, -1, Number.MAX_SAFE_INTEGER)),
    lora: str('lora', 'auto') || 'none',
    loraStrength: Number.isFinite(rawLoraStrength) ? rawLoraStrength : 1,
    negative: str('negative', '').slice(0, 20000),
    recipeParams: stripContentRecipeParams(source.recipeParams),
    ...(Number.isFinite(denoise) ? { denoise: Math.max(0, Math.min(1, denoise)) } : {}),
    ...readUpscaleFields(source)
  }
}

const CHAIN_MODES = ['off', 'keyframe', 'extend22', 'extend5'] as const
type ChainMode = (typeof CHAIN_MODES)[number]

function effectiveChainMode(shot: Pick<WbShot, 'chainMode' | 'chainTailFrames' | 'chainPrev'>): ChainMode {
  if ((CHAIN_MODES as readonly string[]).includes(shot.chainMode || '')) return shot.chainMode as ChainMode
  if (shot.chainTailFrames === 5) return 'extend5'
  return shot.chainPrev === false ? 'off' : 'extend22'
}

function chainTailFramesFor(mode: ChainMode): 5 | 22 {
  return mode === 'extend5' ? 5 : 22
}

/** 切换整集生成引擎时，把旧 chain 开关和新版 chainMode 双向同步，避免 UI 选项与提交回退规则不一致。 */
function syncShotChainForEpisodeMode<T extends WbShot>(shot: T, episodeMode: WbEpisode['mode']): T {
  const mode = effectiveChainMode(shot)
  const chainPrev = mode !== 'off'
  const chainTailFrames = chainTailFramesFor(mode)
  if (episodeMode === 'continuous') return { ...shot, chainPrev, chainTailFrames }
  return { ...shot, chainMode: mode, chainPrev, chainTailFrames }
}

type ChainSource = {
  path?: string
  source?: WbShot
  /** 最近的未锁定前置镜无成片：按顺序仍需等待它，不能跨过它抢跑 */
  blockedBy?: WbShot
  /** 中间跳过的都是锁定镜，且没有任何可用成片 */
  lockedGap?: boolean
}

/**
 * 找本镜的承接尾帧来源：
 * - 优先最近一个已有成片的镜头（它可能是被锁定的上一镜，锁定只代表不重新生成，不影响尾帧读取）；
 * - 若遇到未锁定且无成片的前置镜，则按队列顺序被它阻塞；
 * - 锁定但无成片的占位镜直接跳过，继续向前找可用尾帧。
 */
function resolveChainSource(shots: WbShot[], targetIndex: number): ChainSource {
  for (let i = targetIndex - 1; i >= 0; i -= 1) {
    const candidate = shots[i]
    if (candidate.resultPath) return { path: candidate.resultPath, source: candidate }
    if (!candidate.locked) return { blockedBy: candidate }
  }
  return targetIndex > 0 ? { lockedGap: true } : {}
}

/** 分镜秒数输入：允许自由输入，失焦/回车再钳制到 1–15 */
function SecInput({ value, onCommit }: { value: number; onCommit: (n: number) => void }): JSX.Element {
  const [draft, setDraft] = useState(String(value))
  useEffect(() => setDraft(String(value)), [value])
  const commit = (): void => {
    const v = clampSec(draft)
    setDraft(String(v))
    onCommit(v)
  }
  return (
    <input
      type="number"
      min={1}
      max={15}
      step={1}
      value={draft}
      onChange={(e) => {
        setDraft(e.target.value)
        const n = Number(e.target.value)
        if (Number.isInteger(n) && n >= 1 && n <= 15) onCommit(n)
      }}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          setDraft(String(value))
          e.currentTarget.blur()
        }
      }}
      className="h-7 w-[64px] rounded-lg border border-white/10 bg-white/[0.04] px-2 text-[12px] tabular-nums text-white/85 outline-none focus:border-[#35e6c2]/50"
    />
  )
}

function StatusPill({ status, progress, error }: { status?: WbStatus; progress?: number; error?: string }): JSX.Element {
  const map: Record<string, { t: string; c: string }> = {
    idle: { t: '未生成', c: 'bg-white/10 text-white/40' },
    waiting: { t: '等待上一镜', c: 'bg-amber-400/15 text-amber-200' },
    queued: { t: '排队中', c: 'bg-amber-400/15 text-amber-200' },
    running: { t: '生成中', c: 'bg-[#35e6c2]/15 text-[#35e6c2]' },
    done: { t: '已完成', c: 'bg-emerald-400/15 text-emerald-200' },
    error: { t: '失败', c: 'bg-rose-400/15 text-rose-200' }
  }
  const st = map[status || 'idle'] || map.idle
  return (
    <span title={error || ''} className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] ${st.c}`}>
      {st.t}
      {status === 'running' && typeof progress === 'number' ? ` ${Math.round(progress * 100)}%` : ''}
    </span>
  )
}

/** 资产原始文件已被删除时的统一占位：保留分镜/参考槽位与流程，只提示替换或重新生成 */
function MissingAssetNotice({ compact }: { compact?: boolean }): JSX.Element {
  if (compact) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-0.5 bg-[#1a1014] px-1 text-center" title="资产已删除，需要替换或重新生成">
        <Icon name="alert" size={14} className="text-rose-200/80" />
        <span className="text-[8.5px] leading-tight text-rose-100/80">资产已删除</span>
      </div>
    )
  }
  return (
    <div className="flex max-w-[380px] flex-col items-center gap-2 rounded-2xl border border-rose-400/20 bg-rose-400/[0.04] px-6 py-7 text-center">
      <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-rose-400/30 bg-rose-400/10 text-rose-200">
        <Icon name="alert" size={20} />
      </span>
      <div className="text-[13px] font-medium text-rose-100">资产已删除</div>
      <div className="text-[11px] leading-relaxed text-rose-200/65">原始文件不存在，需要替换或重新生成</div>
    </div>
  )
}

export default function MultiShotWorkbench({ projectId, onBack }: { projectId: string; onBack: () => void }): JSX.Element {
  const toast = useApp((s) => s.toast)
  const config = useApp((s) => s.config)
  const tela = useApp((s) => s.tela)
  const projects = useApp((s) => s.projects)
  const storeAssets = useApp((s) => s.assets)
  const missingAssets = useApp((s) => s.missingAssets)
  const refreshAssets = useApp((s) => s.refreshAssets)
  const missingSet = useMemo(
    () => new Set((missingAssets ?? []).map((p) => p.toLowerCase())),
    [missingAssets]
  )
  const isMissingPath = (p?: string): boolean => !!p && missingSet.has(p.toLowerCase())
  const [doc, setDoc] = useState<WbDoc>(() => defaultDoc())
  const docRef = useRef(doc)
  docRef.current = doc
  const [loaded, setLoaded] = useState(false)
  const [savedAt, setSavedAt] = useState(0)
  const [selectedEpId, setSelectedEpId] = useState('')
  const [selectedShotId, setSelectedShotId] = useState('')
  const [previews, setPreviews] = useState<Record<string, string>>({})
  /** 每个节点已显示预览的最高画质：预览流后段偶尔会回退成低分辨率 HUD/占位帧，不能覆盖前面的清晰真帧 */
  const previewQualityRef = useRef<Record<string, { area: number; w: number; h: number }>>({})
  const [aiBusy, setAiBusy] = useState<'' | 'optimize' | 'expand'>('')
  const [busy, setBusy] = useState<'' | 'concat' | 'film' | 'episode' | 'shot' | 'import' | 'config'>('')
  const [dragging, setDragging] = useState<{ epId: string; shotId: string } | null>(null)
  const [dragOver, setDragOver] = useState<{ epId: string; shotId: string } | null>(null)
  /** 素材选择弹窗：全局图片 / 全局音色 / 本镜额外参考，统一支持外部文件与画布最终资产 */
  const [picker, setPicker] = useState<'' | 'globalImages' | 'globalAudios' | 'shotRefs'>('')
  const [pickerTab, setPickerTab] = useState<PickerTab>('project')
  const [pickerLoading, setPickerLoading] = useState(false)
  const [pickerBusy, setPickerBusy] = useState(false)
  const [pickerItems, setPickerItems] = useState<PickerRow[]>([])
  const [pickerPicked, setPickerPicked] = useState<string[]>([])
  /** 参考素材缩略图卡片拖拽重排：全局图片 / 全局音色 / 本镜额外参考图 */
  const [assetDrag, setAssetDrag] = useState<{ kind: 'globalImages' | 'globalAudios' | 'shotRefs'; path: string } | null>(null)
  const [assetDragOver, setAssetDragOver] = useState<{ kind: 'globalImages' | 'globalAudios' | 'shotRefs'; path: string } | null>(null)
  /** 覆盖已有分镜时使用应用内确认框（不用原生 window.confirm，避免关闭后焦点丢失导致输入框打不了字） */
  const [pendingImport, setPendingImport] = useState<{ episodes: WbEpisode[]; title?: string } | null>(null)
  const hookScan = useTelaScan()
  const [scanData, setScanData] = useState<TelaScan | null>(hookScan)
  const [loraLoading, setLoraLoading] = useState(false)
  const [paramsOpen, setParamsOpen] = useState(false)
  const [logsOpen, setLogsOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [promptOverlay, setPromptOverlay] = useState(false)
  const [directorOpen, setDirectorOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const mentionPopupRef = useRef<HTMLDivElement>(null)
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null)
  const [mentionPos, setMentionPos] = useState<{ left: number; top: number; width: number; up: boolean } | null>(null)

  useEffect(() => {
    if (hookScan) setScanData(hookScan)
  }, [hookScan])

  /** 主动刷新模型清单；LoRA 为空（或缓存过期）时强制重扫 /api/status 的 models */
  const refreshLoras = async (force = false): Promise<void> => {
    setLoraLoading(true)
    try {
      const s = await loadScan(force)
      if (s) setScanData(s)
    } finally {
      setLoraLoading(false)
    }
  }
  const videoRef = useRef<HTMLVideoElement>(null)
  const timelineScrollRef = useRef<HTMLDivElement>(null)
  /** 逐镜整集生成时的续拍队列：上一镜完成后自动提交下一镜（带上一镜尾帧引导） */
  const autoRunRef = useRef<{ epId: string } | null>(null)
  /** 用户已点取消、但取消时任务还在取尾帧/提交请求中的镜头；拿到 jobId 后立即补取消，防止异步提交复活。 */
  const cancelRequestedShotIdsRef = useRef<Set<string>>(new Set())
  /** 用户主动取消且已收到 canceled 事件的 job：不按失败标红，回到可重新生成的 idle。 */
  const canceledJobIdsRef = useRef<Set<string>>(new Set())
  const continueRunRef = useRef<(epId: string, doneShotId: string, donePath?: string) => void>(() => {})
  const projectName = projects.find((p) => p.id === projectId)?.name || '项目'

  const mutate = useCallback((fn: (d: WbDoc) => WbDoc): void => {
    setDoc((prev) => ({ ...fn(prev), updatedAt: Date.now() }))
  }, [])

  /** 载入工作台数据，并对账已有任务 */
  useEffect(() => {
    let alive = true
    setLoaded(false)
    void (async () => {
      let d = defaultDoc()
      let hasSaved = false
      try {
        const raw = await window.api.project.loadTimeline(projectId)
        const ro = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : null
        hasSaved = !!ro && Array.isArray(ro.episodes) && ro.episodes.length > 0
        d = normalizeDoc(raw)
      } catch {
        d = defaultDoc()
      }
      if (!hasSaved) {
        // 新建工作台项目时，生成参数默认跟随「设置 → 生成」里的全局默认值
        const g = useApp.getState().config?.gen
        if (g) {
          d = {
            ...d,
            ...(g.mp && MPS.includes(g.mp) ? { mp: g.mp } : {}),
            sampler: g.sampler || 'auto',
            steps: Number.isFinite(g.steps) ? Number(g.steps) : 0,
            cfg: Number.isFinite(g.cfg) ? Number(g.cfg) : 1,
            seed: Number.isFinite(g.seed) ? Number(g.seed) : -1,
            lora: g.lora || 'auto',
            loraStrength: typeof g.loraStrength === 'number' ? g.loraStrength : 1,
            negative: g.negative || ''
          }
        }
      }
      try {
        const jobs = await window.api.job.list(projectId)
        d = reconcileJobs(d, jobs)
      } catch {
        /* ignore */
      }
      if (!alive) return
      setDoc(d)
      setSelectedEpId(d.episodes[0]?.id || '')
      setSelectedShotId(d.episodes[0]?.shots[0]?.id || '')
      setLoaded(true)
    })()
    return () => {
      alive = false
    }
  }, [projectId])

  /** 打开工作台时触发一次失效资产清理与缺失清单刷新（不改动时间线已保存的分镜结构） */
  useEffect(() => {
    if (useApp.getState().currentProjectId === projectId) void refreshAssets()
  }, [projectId, refreshAssets])

  /** 自动保存（防抖 450ms） */
  useEffect(() => {
    if (!loaded) return
    const t = window.setTimeout(() => {
      void window.api.project.saveTimeline(projectId, doc).then((ok) => {
        if (ok) setSavedAt(Date.now())
      })
    }, 450)
    return () => window.clearTimeout(t)
  }, [doc, loaded, projectId])

  /** 监听 Tela 任务事件，回写分镜 / 整集状态与预览 */
  useEffect(() => {
    const off = window.api.tela.on((e) => {
      const nodeId = e.nodeId || ''
      const isEp = nodeId.startsWith('wbep:')
      const isSh = nodeId.startsWith('wb:')
      if (!isEp && !isSh) return
      const id = isEp ? nodeId.slice(5) : nodeId.slice(3)
      if (e.type === 'preview' && e.preview) {
        // 只接收仍在生成中的任务预览：完成后的迟到帧/错挂帧不能覆盖已经切出的正式成片
        const cur = docRef.current
        const curEp = cur.episodes.find((x) => x.id === id)
        const curShot = isSh ? cur.episodes.flatMap((x) => x.shots).find((x) => x.id === id) : undefined
        const activeStatus = isEp ? curEp?.status : curShot?.status
        if (activeStatus !== 'queued' && activeStatus !== 'running') return
        const sz = e.previewSize
        const newArea = sz && sz.w > 0 && sz.h > 0 ? sz.w * sz.h : 0
        const best = previewQualityRef.current[nodeId]
        // 后段突然回退成低分辨率帧（面积明显缩小或高度缩水）时保留已显示的清晰预览，不来回闪糊
        if (best && newArea > 0 && (newArea < best.area * 0.95 || (sz && sz.h < best.h * 0.9))) return
        if (newArea > 0) previewQualityRef.current[nodeId] = { area: newArea, w: sz!.w, h: sz!.h }
        setPreviews((p) => ({ ...p, [nodeId]: e.preview as string }))
        return
      }
      if (e.type === 'queued') {
        // 新任务开始：清掉上一次的预览与画质记录，允许新任务从第一帧重新建立预览
        delete previewQualityRef.current[nodeId]
        setPreviews((p) => {
          if (!(nodeId in p)) return p
          const n = { ...p }
          delete n[nodeId]
          return n
        })
      }
      if (e.type === 'succeeded' || e.type === 'failed' || e.type === 'canceled') {
        delete previewQualityRef.current[nodeId]
        setPreviews((p) => {
          const n = { ...p }
          delete n[nodeId]
          return n
        })
      }
      setDoc((prev) => {
        const next: WbDoc = {
          ...prev,
          updatedAt: Date.now(),
          episodes: prev.episodes.map((ep) => {
            if (isEp && ep.id === id) {
              if (e.type === 'queued') return { ...ep, jobId: e.jobId, status: 'queued', error: undefined }
              if (e.type === 'progress') return { ...ep, jobId: e.jobId, status: 'running', progress: e.progress ?? ep.progress }
              if (e.type === 'succeeded') return { ...ep, jobId: e.jobId, status: 'done', progress: 1, resultPath: e.assetPaths?.[0] || ep.resultPath, error: undefined }
              if (e.type === 'failed' || e.type === 'canceled') {
                // 重试任务失败/取消时，旧成片仍然有效：保持 done，不显示假失败
                if (ep.resultPath) return { ...ep, status: 'done', progress: 1, error: undefined }
                if (e.type === 'canceled' && canceledJobIdsRef.current.has(e.jobId)) {
                  return { ...ep, jobId: undefined, status: 'idle', progress: undefined, error: undefined }
                }
                return { ...ep, jobId: e.jobId, status: 'error', error: e.error || (e.type === 'canceled' ? '已取消' : '生成失败') }
              }
              return ep
            }
            if (isSh && ep.shots.some((s) => s.id === id)) {
              return {
                ...ep,
                shots: ep.shots.map((s) => {
                  if (s.id !== id) return s
                  if (e.type === 'queued') return { ...s, jobId: e.jobId, status: 'queued', error: undefined }
                  if (e.type === 'progress') return { ...s, jobId: e.jobId, status: 'running', progress: e.progress ?? s.progress }
                  if (e.type === 'succeeded') return { ...s, jobId: e.jobId, status: 'done', progress: 1, resultPath: e.assetPaths?.[0] || s.resultPath, elapsedSec: typeof e.elapsedSec === 'number' ? e.elapsedSec : s.elapsedSec, error: undefined }
                  if (e.type === 'failed' || e.type === 'canceled') {
                    // 最新重试失败/取消但已有成功成片：维持已完成状态与耗时，避免已完成分镜被标红
                    if (s.resultPath) return { ...s, status: 'done', progress: 1, error: undefined }
                    if (e.type === 'canceled' && canceledJobIdsRef.current.has(e.jobId)) {
                      return { ...s, jobId: undefined, status: 'idle', progress: undefined, error: undefined }
                    }
                    return { ...s, jobId: e.jobId, status: 'error', error: e.error || (e.type === 'canceled' ? '已取消' : '生成失败') }
                  }
                  return s
                })
              }
            }
            return ep
          })
        }
        return next
      })
      if (e.type === 'succeeded') void refreshAssets()
      if (e.type === 'succeeded' && isSh) {
        const donePath = e.assetPaths?.[0] || ''
        // 等本轮 React 状态提交后再推进逐镜续拍队列。
        // continueRun 的第一个参数是 epId；事件 nodeId 只带 shotId，必须反查所属分集，不能把 shotId 当 epId。
        window.setTimeout(() => {
          const epId = docRef.current.episodes.find((ep) => ep.shots.some((s) => s.id === id))?.id
          if (epId) continueRunRef.current(epId, id, donePath)
          // 同时推进任意手动点击生成的「等待上一镜」队列（不依赖整集自动队列是否在跑）
          pumpWaitingRef.current()
        }, 80)
      }
      if ((e.type === 'failed' || e.type === 'canceled') && isSh && autoRunRef.current) {
        const auto = autoRunRef.current
        const ep = docRef.current.episodes.find((x) => x.id === auto.epId)
        if (ep?.shots.some((s) => s.id === id)) {
          autoRunRef.current = null
          toast('当前分镜生成失败/取消，逐镜续拍队列已停止', 'warn')
        }
      }
    })
    return off
  }, [refreshAssets, toast])

  const selectedEp = doc.episodes.find((e) => e.id === selectedEpId) || doc.episodes[0]
  const selectedShot = selectedEp?.shots.find((s) => s.id === selectedShotId) || selectedEp?.shots[0]
  const selectedChainMode = selectedShot ? effectiveChainMode(selectedShot) : 'off'
  const totalShots = doc.episodes.reduce((a, e) => a + e.shots.length, 0)
  const totalDuration = doc.episodes.reduce((a, e) => a + sumSec(e.shots), 0)

  /**
   * @ 菜单只列出「已添加」的素材：
   * - 图片：全局参考 + 当前分镜额外参考（整集连续模式只用全局，按全局编号）；独立模式按请求顺序去重编号 <Picture 1..N>；
   * - 音频：全局音色 <Audio 1..N>。
   */
  const mentionItems = useMemo(() => {
    const out: Array<{ tag: string; kind: 'image' | 'audio' | 'video'; path: string; label: string }> = []
    // 图片编号与 Studio 一致：全局参考在前，当前分镜额外参考图接在后面（连续/逐镜两种模式都可用）
    const imgPaths = Array.from(
      new Set([
        ...doc.globalImages,
        ...(selectedShot ? selectedShot.extraRefs : [])
      ])
    ).slice(0, 9)
    imgPaths.forEach((p, i) => out.push({ tag: `<Picture ${i + 1}>`, kind: 'image', path: p, label: fileName(p) }))
    doc.globalAudios.slice(0, 16).forEach((p, i) => out.push({ tag: `<Audio ${i + 1}>`, kind: 'audio', path: p, label: fileName(p) }))
    // 3D 导演台导出的白模预演：逐镜模式下可作为该镜的视频参考 <Video 1>
    if (selectedEp?.mode === 'independent' && selectedShot?.previsVideo) {
      out.push({ tag: '<Video 1>', kind: 'video', path: selectedShot.previsVideo, label: fileName(selectedShot.previsVideo) })
    }
    return out
  }, [doc.globalImages, doc.globalAudios, selectedEp?.mode, selectedShot])
  const filteredMentions = useMemo(() => {
    if (!mention) return []
    const q = mention.query.trim().toLowerCase()
    if (!q) return mentionItems
    return mentionItems.filter((it) => `${it.tag} ${it.label}`.toLowerCase().includes(q))
  }, [mention, mentionItems])

  /** PromptEditor H3 模式：已添加素材作为 @ 候选与行内缩略图 chip 的查找表 */
  const editorChips = useMemo<MentionChip[]>(
    () => mentionItems.map((it) => ({ nodeId: `material:${it.kind}:${it.path}`, type: it.kind, label: it.label, path: it.path, tag: it.tag })),
    [mentionItems]
  )
  const editorCandidates = useMemo<MentionCandidate[]>(
    () => editorChips.map((c) => ({ ...c, connected: true })),
    [editorChips]
  )

  useEffect(() => {
    if (!mention) return
    const onResize = (): void => setMention(null)
    const onDown = (e: MouseEvent): void => {
      const t = e.target as Node | null
      if (!t) return
      if (textareaRef.current?.contains(t)) return
      if (mentionPopupRef.current?.contains(t)) return
      setMention(null)
    }
    window.addEventListener('resize', onResize)
    document.addEventListener('mousedown', onDown)
    return () => {
      window.removeEventListener('resize', onResize)
      document.removeEventListener('mousedown', onDown)
    }
  }, [mention])

  // 选择失效时兜底 & 切换分集自动选中第一镜
  useEffect(() => {
    if (!loaded || !doc.episodes.length) return
    if (!doc.episodes.some((e) => e.id === selectedEpId)) {
      setSelectedEpId(doc.episodes[0].id)
      setSelectedShotId(doc.episodes[0].shots[0]?.id || '')
      return
    }
    const ep = doc.episodes.find((e) => e.id === selectedEpId)
    if (ep && !ep.shots.some((s) => s.id === selectedShotId)) setSelectedShotId(ep.shots[0]?.id || '')
  }, [doc.episodes, loaded, selectedEpId, selectedShotId])

  const selectEpisode = (epId: string): void => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep) return
    setSelectedEpId(epId)
    setSelectedShotId(ep.shots[0]?.id || '')
  }
  const selectShot = (epId: string, shotId: string): void => {
    setSelectedEpId(epId)
    setSelectedShotId(shotId)
  }

  const updateEpisode = (epId: string, fn: (ep: WbEpisode) => WbEpisode): void =>
    mutate((d) => ({ ...d, episodes: d.episodes.map((ep) => (ep.id === epId ? fn(ep) : ep)) }))
  const updateShot = (epId: string, shotId: string, fn: (s: WbShot) => WbShot): void =>
    updateEpisode(epId, (ep) => ({ ...ep, shots: ep.shots.map((s) => (s.id === shotId ? fn(s) : s)) }))

  const switchEpisodeMode = (epId: string, mode: WbEpisode['mode']): void => {
    updateEpisode(epId, (ep) => {
      if (ep.mode === mode) return ep
      return { ...ep, mode, shots: ep.shots.map((s) => syncShotChainForEpisodeMode(s, mode)) }
    })
  }

  const addEpisode = (): void => {
    const id = uid('ep')
    mutate((d) => {
      const ep: WbEpisode = { id, title: `第 ${d.episodes.length + 1} 集`, mode: 'continuous', shots: [newShot(0)], status: 'idle' }
      return { ...d, episodes: [...d.episodes, ep] }
    })
    setSelectedEpId(id)
    setSelectedShotId('')
  }
  const duplicateEpisode = (epId: string): void => {
    mutate((d) => {
      const idx = d.episodes.findIndex((e) => e.id === epId)
      if (idx < 0) return d
      const src = d.episodes[idx]
      const cp: WbEpisode = {
        ...src,
        id: uid('ep'),
        title: `${src.title} 副本`,
        jobId: undefined,
        status: 'idle',
        progress: undefined,
        error: undefined,
        resultPath: undefined,
        exportPath: undefined,
        shots: src.shots.map((s) => ({ ...s, id: uid('sh'), prompt: s.prompt, chainPrev: s.chainPrev !== false, chainTailFrames: s.chainTailFrames === 5 ? 5 : 22, chainMode: s.chainMode || (s.chainTailFrames === 5 ? 'extend5' : s.chainPrev !== false ? 'extend22' : 'off'), jobId: undefined, status: 'idle', progress: undefined, error: undefined, resultPath: undefined, locked: s.locked === true, extraRefs: [...s.extraRefs] }))
      }
      const eps = [...d.episodes]
      eps.splice(idx + 1, 0, cp)
      return { ...d, episodes: eps }
    })
    toast('已复制分集', 'ok')
  }
  const deleteEpisode = (epId: string): void => {
    if (docRef.current.episodes.length <= 1) {
      toast('至少保留 1 个分集', 'warn')
      return
    }
    mutate((d) => ({ ...d, episodes: d.episodes.filter((e) => e.id !== epId) }))
  }
  const moveEpisode = (epId: string, dir: -1 | 1): void => {
    mutate((d) => {
      const i = d.episodes.findIndex((e) => e.id === epId)
      const j = i + dir
      if (i < 0 || j < 0 || j >= d.episodes.length) return d
      const eps = [...d.episodes]
      ;[eps[i], eps[j]] = [eps[j], eps[i]]
      return { ...d, episodes: eps }
    })
  }

  const addShot = (epId: string): void => {
    const id = uid('sh')
    updateEpisode(epId, (ep) => ({ ...ep, shots: [...ep.shots, { ...newShot(ep.shots.length), id }] }))
    setSelectedEpId(epId)
    setSelectedShotId(id)
  }
  const duplicateShot = (epId: string, shotId: string): void => {
    const id = uid('sh')
    updateEpisode(epId, (ep) => {
      const i = ep.shots.findIndex((s) => s.id === shotId)
      if (i < 0) return ep
      const src = ep.shots[i]
      const cp: WbShot = { ...src, id, title: `${src.title} 副本`, extraRefs: [...src.extraRefs], sourcePrompt: src.sourcePrompt, director: src.director ? JSON.parse(JSON.stringify(src.director)) as DirectorPlan : undefined, previsVideo: undefined, trumanUpdatedAt: undefined, chainPrev: src.chainPrev !== false, softFirstFrame: undefined, resultPath: undefined, elapsedSec: undefined, jobId: undefined, status: 'idle', progress: undefined, error: undefined }
      const shots = [...ep.shots]
      shots.splice(i + 1, 0, cp)
      return { ...ep, shots }
    })
    setSelectedEpId(epId)
    setSelectedShotId(id)
  }
  const deleteShot = (epId: string, shotId: string): void => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep || !ep.shots.some((s) => s.id === shotId)) return
    const rest = ep.shots.filter((s) => s.id !== shotId)
    updateEpisode(epId, (e) => ({ ...e, shots: e.shots.filter((s) => s.id !== shotId) }))
    if (selectedShotId === shotId) setSelectedShotId(rest[0]?.id || '')
  }

  /** Delete / Backspace 删除当前选中的分镜；输入框、文本域里正常编辑文字时不触发 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Delete' && e.key !== 'Backspace') return
      const t = e.target as HTMLElement | null
      if (t) {
        const tag = t.tagName
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || t.isContentEditable) return
      }
      if (!selectedEpId || !selectedShotId) return
      const ep = docRef.current.episodes.find((x) => x.id === selectedEpId)
      if (!ep?.shots.some((s) => s.id === selectedShotId)) return
      e.preventDefault()
      deleteShot(selectedEpId, selectedShotId)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEpId, selectedShotId])
  const moveShotTo = (dragEpId: string, shotId: string, targetEpId: string, targetShotId?: string): void => {
    if (dragEpId === targetEpId && shotId === targetShotId) return
    mutate((d) => {
      const srcEp = d.episodes.find((e) => e.id === dragEpId)
      const shot = srcEp?.shots.find((s) => s.id === shotId)
      if (!srcEp || !shot) return d
      const eps = d.episodes.map((ep) => {
        if (ep.id === dragEpId && ep.id !== targetEpId) return { ...ep, shots: ep.shots.filter((s) => s.id !== shotId) }
        return ep
      })
      const tgtIdx = eps.findIndex((e) => e.id === targetEpId)
      if (tgtIdx < 0) return d
      const tgt = eps[tgtIdx]
      let shots: WbShot[]
      if (dragEpId === targetEpId) {
        shots = tgt.shots.filter((s) => s.id !== shotId)
      } else {
        shots = [...tgt.shots]
      }
      const insertAt = targetShotId ? Math.max(0, shots.findIndex((s) => s.id === targetShotId)) : shots.length
      shots.splice(insertAt < 0 ? shots.length : insertAt, 0, shot)
      eps[tgtIdx] = { ...tgt, shots }
      return { ...d, episodes: eps.filter((e) => e.shots.length > 0) }
    })
    setSelectedEpId(targetEpId)
    setSelectedShotId(shotId)
  }

  const appendPaths = (kind: 'globalImages' | 'globalAudios' | 'shotRefs', paths: string[]): number => {
    const clean = Array.from(new Set(paths.filter(Boolean)))
    if (!clean.length) return 0
    const targetKind = kind === 'globalAudios' ? 'audio' : 'image'
    const valid = clean.filter((p) => (targetKind === 'audio' ? AUD_EXT_RE.test(p) : IMG_EXT_RE.test(p)))
    if (!valid.length) {
      toast(targetKind === 'audio' ? '请选择 wav / mp3 / m4a / flac / ogg 音频' : '请选择 png / jpg / webp / bmp / gif / avif 图片', 'warn')
      return 0
    }
    if (kind === 'globalImages') {
      mutate((d) => ({ ...d, globalImages: Array.from(new Set([...d.globalImages, ...valid])).slice(0, 9) }))
    } else if (kind === 'globalAudios') {
      mutate((d) => ({ ...d, globalAudios: Array.from(new Set([...d.globalAudios, ...valid])).slice(0, 16) }))
    } else {
      const ep = docRef.current.episodes.find((e) => e.id === selectedEpId)
      const sh = ep?.shots.find((s) => s.id === selectedShotId)
      if (!ep || !sh) return 0
      updateShot(ep.id, sh.id, (s) => ({ ...s, extraRefs: Array.from(new Set([...s.extraRefs, ...valid])).slice(0, 9) }))
    }
    return valid.length
  }

  /** 打开素材选择弹窗：项目页只列最终产物、手动导入和当前工程已引用素材；全局页列跨项目素材库。 */
  const openPicker = (kind: 'globalImages' | 'globalAudios' | 'shotRefs'): void => {
    setPicker(kind)
    setPickerTab('project')
    setPickerPicked([])
    setPickerItems([])
    setPickerLoading(true)
    void (async () => {
      const currentDoc = docRef.current
      const wantAudio = kind === 'globalAudios'
      const rows: PickerRow[] = []
      const rowMaps: Record<PickerTab, Map<string, PickerRow>> = {
        project: new Map<string, PickerRow>(),
        global: new Map<string, PickerRow>()
      }
      const finalKeys = new Set<string>()
      const referencedKeys = new Set<string>()
      const norm = (p: string): string => p.replace(/\\/g, '/').toLowerCase()
      const mediaOf = (p: string): PickerRow['media'] | null => {
        if (AUD_EXT_RE.test(p)) return 'audio'
        if (VID_EXT_RE.test(p)) return 'video'
        if (IMG_EXT_RE.test(p)) return 'image'
        return null
      }
      const originRank: Record<PickerOrigin, number> = {
        storyboard: 5,
        canvas: 4,
        upload: 3,
        reference: 2,
        library: 1,
        global: 1
      }
      const registerReferenced = (p: unknown): void => {
        if (typeof p === 'string' && p) referencedKeys.add(norm(p))
      }
      currentDoc.globalImages.forEach(registerReferenced)
      currentDoc.globalAudios.forEach(registerReferenced)
      currentDoc.episodes.forEach((ep) => ep.shots.forEach((s) => s.extraRefs.forEach(registerReferenced)))

      const push = (
        scope: PickerTab,
        path: string,
        label: string,
        origin: PickerOrigin,
        createdAt = 0
      ): void => {
        if (!path) return
        const media = mediaOf(path)
        if (!media) return
        if (wantAudio ? media !== 'audio' : media === 'audio') return
        const key = norm(path)
        if (origin === 'canvas' || origin === 'storyboard') finalKeys.add(key)
        if (origin === 'reference') referencedKeys.add(key)
        const map = rowMaps[scope]
        const existing = map.get(key)
        if (existing) {
          existing.createdAt = Math.max(existing.createdAt, createdAt)
          if (originRank[origin] > originRank[existing.origin]) existing.origin = origin
          return
        }
        const row: PickerRow = {
          path,
          label: label || fileName(path),
          scope,
          origin,
          media,
          createdAt,
          useTailFrame: media === 'video' && !wantAudio
        }
        map.set(key, row)
        rows.push(row)
      }

      try {
        const canvas = (await window.api.project.loadCanvas(projectId)) as { nodes?: Array<Record<string, unknown>> } | null
        const nodes = Array.isArray(canvas?.nodes) ? (canvas?.nodes as Array<Record<string, unknown>>) : []
        for (const n of nodes) {
          const refs = Array.isArray(n.refs) ? n.refs.filter((x): x is string => typeof x === 'string') : []
          const mentions = Array.isArray(n.mentions)
            ? n.mentions
                .map((m) => (m && typeof m === 'object' && 'path' in m ? (m as { path?: unknown }).path : undefined))
                .filter((x): x is string => typeof x === 'string')
            : []
          refs.forEach(registerReferenced)
          mentions.forEach(registerReferenced)

          const nodeLabel = String(n.alias || n.assetName || (wantAudio ? '画布音频' : n.kind === 'video' ? '画布视频' : '画布图片'))
          if (wantAudio) {
            const audioCandidates: string[] = [
              typeof n.assetPath === 'string' ? n.assetPath : '',
              ...refs,
              ...mentions
            ]
            const audioPath = audioCandidates.find((p) => AUD_EXT_RE.test(p))
            if (audioPath) push('project', audioPath, nodeLabel, 'canvas')
          } else {
            if (typeof n.assetPath === 'string' && (IMG_EXT_RE.test(n.assetPath) || VID_EXT_RE.test(n.assetPath))) {
              push('project', n.assetPath, nodeLabel, 'canvas')
            }
            for (const p of [...refs, ...mentions]) {
              if (IMG_EXT_RE.test(p) || VID_EXT_RE.test(p)) push('project', p, fileName(p), 'reference')
            }
          }
        }
      } catch {
        /* 读取画布失败时仍可使用分镜成片、项目素材与全局库 */
      }

      if (!wantAudio) {
        for (const ep of currentDoc.episodes) {
          if (ep.mode === 'continuous') {
            if (ep.resultPath) {
              push('project', ep.resultPath, `连续段落成片 · ${ep.title}`, 'storyboard')
            }
            continue
          }
          for (const s of ep.shots) {
            if (s.resultPath) {
              push('project', s.resultPath, `分镜成片 · ${ep.title} / ${s.title}`, 'storyboard')
            }
          }
        }
      }

      try {
        const assets = await window.api.asset.list(projectId)
        for (const a of assets) {
          const media = mediaOf(a.filePath)
          if (!media || (wantAudio ? media !== 'audio' : media === 'audio')) continue
          const key = norm(a.filePath)
          const isImport = a.source === 'upload'
          const isReferenced = referencedKeys.has(key)
          const isFinal = finalKeys.has(key)
          // 自动生成的历史抽卡默认不展示；只有手动导入、当前工程仍引用或画布/分镜最终版本才进入项目页。
          if (!isImport && !isReferenced && !isFinal) continue
          const origin: PickerOrigin = isImport
            ? 'upload'
            : isReferenced
              ? 'reference'
              : isFinal
                ? 'canvas'
                : 'library'
          push('project', a.filePath, a.fileName || fileName(a.filePath), origin, a.createdAt || 0)
        }
      } catch {
        /* ignore */
      }

      const docRefPaths = wantAudio
        ? currentDoc.globalAudios
        : [
            ...currentDoc.globalImages,
            ...currentDoc.episodes.flatMap((ep) => ep.shots.flatMap((s) => s.extraRefs))
          ]
      for (const p of docRefPaths) push('project', p, fileName(p), 'reference')

      try {
        const globalItems = await window.api.library.list()
        for (const a of globalItems) {
          const media = mediaOf(a.filePath)
          if (!media || (wantAudio ? media !== 'audio' : media === 'audio')) continue
          push('global', a.filePath, a.fileName || fileName(a.filePath), 'global', a.createdAt || 0)
        }
      } catch {
        /* 全局库不可用时不阻塞项目选择 */
      }

      rows.sort((a, b) => b.createdAt - a.createdAt || a.label.localeCompare(b.label))
      setPickerItems(rows)
      setPickerLoading(false)
    })()
  }

  const pickLocalFiles = (): void => {
    const kind = picker
    if (!kind || pickerBusy) return
    const targetTab = pickerTab
    void (async () => {
      setPickerBusy(true)
      try {
        const pick = await window.api.system.openFile({
          multi: true,
          filters:
            kind === 'globalAudios'
              ? [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg'] }]
              : [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif', 'avif'] }]
        })
        if (!pick.length) return
        let pathsToAppend = pick
        try {
          if (targetTab === 'project') {
            const imported: string[] = []
            for (const filePath of pick) {
              try {
                const asset = await window.api.asset.import(projectId, filePath)
                imported.push(asset.filePath)
              } catch {
                /* 单个文件复制失败时保留原路径引用 */
                imported.push(filePath)
              }
            }
            pathsToAppend = imported
            await refreshAssets()
          } else {
            const imported = await window.api.library.importPaths(pick, projectId)
            if (imported.items.length) pathsToAppend = imported.items.map((x) => x.filePath)
          }
        } catch {
          /* 入库失败时仍允许直接引用本次选择的原文件 */
        }
        const n = appendPaths(kind, pathsToAppend)
        if (n) {
          toast(`已导入${targetTab === 'project' ? '项目素材' : '全局库'}并添加 ${n} 个${kind === 'globalAudios' ? '音色' : kind === 'globalImages' ? '全局图片' : '本镜'}参考`, 'ok')
          setPicker('')
        }
      } finally {
        setPickerBusy(false)
      }
    })()
  }

  const confirmPicker = async (): Promise<void> => {
    if (!picker || pickerBusy) return
    if (!pickerPicked.length) {
      toast('请先勾选要添加的素材', 'warn')
      return
    }
    setPickerBusy(true)
    try {
      const selectedRows = pickerItems.filter((it) => pickerPicked.includes(it.path))
      const resolvedPaths: string[] = []
      let videoCount = 0
      for (const row of selectedRows) {
        if (row.media === 'video' || (row.useTailFrame && VID_EXT_RE.test(row.path))) {
          videoCount += 1
          const frame = await window.api.tela.lastFrame({ projectId, videoPath: row.path })
          if (!frame?.ok || !frame.path) throw new Error(`无法从「${row.label}」提取视频尾帧`)
          resolvedPaths.push(frame.path)
        } else {
          resolvedPaths.push(row.path)
        }
      }
      const n = appendPaths(picker, resolvedPaths)
      if (!n) {
        toast('请先勾选要添加的素材', 'warn')
        return
      }
      const targetLabel = picker === 'globalAudios' ? '全局音色参考' : picker === 'globalImages' ? '全局图片参考' : '本镜额外参考'
      toast(videoCount ? `已提取 ${videoCount} 个视频尾帧并添加 ${n} 个${targetLabel}` : `已添加 ${n} 个${targetLabel}`, 'ok')
      setPicker('')
    } catch (e) {
      toast(e instanceof Error ? e.message : '视频尾帧提取失败', 'error')
    } finally {
      setPickerBusy(false)
    }
  }

  const visiblePickerItems = pickerItems.filter((it) => it.scope === pickerTab)
  const pickerOriginMeta: Record<PickerOrigin, { label: string; className: string }> = {
    canvas: { label: '画布最终', className: 'bg-[#7c5cff]/75 text-white' },
    storyboard: { label: '分镜成片', className: 'bg-[#7c5cff]/75 text-white' },
    upload: { label: '手动导入', className: 'bg-[#35e6c2]/80 text-[#06231f]' },
    reference: { label: '已引用', className: 'bg-[#35e6c2]/25 text-[#a6f4e2]' },
    library: { label: '项目素材', className: 'bg-black/60 text-white/65' },
    global: { label: '全局库', className: 'bg-[#ffd166]/85 text-black' }
  }

  const removeGlobal = (kind: 'globalImages' | 'globalAudios', path: string): void => {
    mutate((d) => ({ ...d, [kind]: d[kind].filter((p) => p !== path) }))
  }
  const removeShotRef = (epId: string, shotId: string, path: string): void =>
    updateShot(epId, shotId, (s) => ({ ...s, extraRefs: s.extraRefs.filter((p) => p !== path) }))

  /** 移除白模预演视频引用；只解除本镜关联并清掉提示词里的 <Video 1>，不删除已导出的 MP4 文件。 */
  const removePrevisVideo = (epId: string, shotId: string): void =>
    updateShot(epId, shotId, (s) => ({
      ...s,
      previsVideo: undefined,
      prompt: s.prompt
        .replace(/\{\{\s*<Video\s+1>\s*\}\}|<Video\s+1>/gi, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim(),
    }))

  /** 拖拽移动素材位置：把 dragged 从列表取出，插到 target 之前/之后（after 由鼠标落在卡片左/右半边决定） */
  const moveAssetPath = (list: string[], dragged: string, target: string, after: boolean): string[] => {
    if (dragged === target) return list
    const from = list.indexOf(dragged)
    if (from < 0) return list
    const rest = list.filter((p) => p !== dragged)
    const to = rest.indexOf(target)
    if (to < 0) return list
    rest.splice(after ? to + 1 : to, 0, dragged)
    return rest
  }
  const reorderAsset = (kind: 'globalImages' | 'globalAudios' | 'shotRefs', dragged: string, target: string, after: boolean): void => {
    if (dragged === target) return
    if (kind === 'globalImages') mutate((d) => ({ ...d, globalImages: moveAssetPath(d.globalImages, dragged, target, after) }))
    else if (kind === 'globalAudios') mutate((d) => ({ ...d, globalAudios: moveAssetPath(d.globalAudios, dragged, target, after) }))
    else {
      const ep = docRef.current.episodes.find((e) => e.id === selectedEpId)
      const sh = ep?.shots.find((s) => s.id === selectedShotId)
      if (!ep || !sh) return
      updateShot(ep.id, sh.id, (s) => ({ ...s, extraRefs: moveAssetPath(s.extraRefs, dragged, target, after) }))
    }
  }
  const assetCardProps = (kind: 'globalImages' | 'globalAudios' | 'shotRefs', path: string): React.HTMLAttributes<HTMLDivElement> & { draggable: boolean } => ({
    draggable: true,
    title: `${path}\n\n拖拽卡片可调整位置（松在目标卡片左/右半边 = 放到它前面/后面）`,
    onDragStart: (e) => {
      e.stopPropagation()
      setAssetDrag({ kind, path })
      e.dataTransfer.effectAllowed = 'move'
      try { e.dataTransfer.setData('text/plain', path) } catch { /* ignore */ }
    },
    onDragEnd: () => {
      setAssetDrag(null)
      setAssetDragOver(null)
    },
    onDragOver: (e) => {
      if (!assetDrag || assetDrag.kind !== kind || assetDrag.path === path) return
      e.preventDefault()
      e.stopPropagation()
      e.dataTransfer.dropEffect = 'move'
      setAssetDragOver({ kind, path })
    },
    onDragLeave: () => setAssetDragOver((o) => (o && o.kind === kind && o.path === path ? null : o)),
    onDrop: (e) => {
      e.preventDefault()
      e.stopPropagation()
      const drag = assetDrag
      setAssetDrag(null)
      setAssetDragOver(null)
      if (!drag || drag.kind !== kind) return
      const rect = e.currentTarget.getBoundingClientRect()
      const after = e.clientX > rect.left + rect.width / 2
      reorderAsset(kind, drag.path, path, after)
    }
  })
  const assetDropRing = (kind: 'globalImages' | 'globalAudios' | 'shotRefs', path: string): string =>
    assetDragOver && assetDragOver.kind === kind && assetDragOver.path === path ? 'ring-2 ring-[#35e6c2]/70 ring-offset-1 ring-offset-[#0b0d13]' : ''
  const assetDraggingCls = (kind: 'globalImages' | 'globalAudios' | 'shotRefs', path: string): string =>
    assetDrag && assetDrag.kind === kind && assetDrag.path === path ? 'opacity-35' : 'cursor-grab active:cursor-grabbing'

  const updateShotPrompt = (epId: string, shotId: string, prompt: string, immediate = true): void => {
    if (!immediate) return
    updateShot(epId, shotId, (s) => ({ ...s, prompt }))
  }

  /** 检测光标前是否正在输入 @/＠ 查询；是则展开已添加素材菜单 */
  const syncMention = (value: string, caret: number): void => {
    const before = value.slice(0, caret)
    const m = /[@＠]([^\s@＠]*)$/.exec(before)
    if (!m) {
      setMention(null)
      return
    }
    const start = caret - m[0].length
    const r = textareaRef.current?.getBoundingClientRect()
    if (r) {
      const up = r.bottom + 230 > window.innerHeight
      setMentionPos({ left: r.left, top: up ? Math.max(8, r.top - 212) : r.bottom + 6, width: r.width, up })
    }
    setMention((prev) => ({ start, query: m[1], index: prev && prev.start === start ? Math.min(prev.index, Math.max(0, mentionItems.length - 1)) : 0 }))
  }

  const insertMention = (item: { tag: string; kind: 'image' | 'audio' | 'video'; path: string; label: string }): void => {
    if (!selectedEp || !selectedShot || !mention) return
    const el = textareaRef.current
    const value = selectedShot.prompt
    const caret = el?.selectionStart ?? mention.start + 1 + mention.query.length
    const before = value.slice(0, mention.start)
    const after = value.slice(Math.max(caret, mention.start))
    const inserted = `${item.tag} `
    const next = before + inserted + after
    updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, prompt: next }))
    setMention(null)
    const pos = before.length + inserted.length
    requestAnimationFrame(() => {
      const e = textareaRef.current
      if (!e) return
      e.focus()
      try {
        e.setSelectionRange(pos, pos)
      } catch {
        /* ignore */
      }
    })
  }

  const applyImportedEpisodes = (episodes: WbEpisode[], title?: string): void => {
    setPendingImport(null)
    setMention(null)
    mutate((d) => ({ ...d, episodes, title: title || d.title }))
    setSelectedEpId(episodes[0].id)
    setSelectedShotId(episodes[0].shots[0].id)
    toast(`已导入 ${episodes.length} 集 / ${episodes.reduce((a, e) => a + e.shots.length, 0)} 镜`, 'ok')
    // 导入后焦点回到新分镜的提示词输入框；textarea 同时用 key 重新挂载，清掉旧输入状态/输入法组合态
    requestAnimationFrame(() => {
      const el = textareaRef.current
      if (el) {
        el.focus()
        try { el.setSelectionRange(0, 0) } catch { /* ignore */ }
      }
    })
  }

  const ingestStoryboardText = (text: string, fallbackTitle?: string): boolean => {
    const raw = JSON.parse(text) as Record<string, unknown>
    const rawEps = Array.isArray(raw?.episodes) ? (raw.episodes as unknown[]) : Array.isArray(raw?.shots) ? [raw] : null
    if (!rawEps || !rawEps.length) throw new Error('JSON 里没有 episodes / shots 数组')
    const episodes: WbEpisode[] = []
    rawEps.forEach((re, ei) => {
      if (!re || typeof re !== 'object') return
      const r = re as Record<string, unknown>
      const rs = Array.isArray(r.shots) ? (r.shots as unknown[]) : []
      const shots: WbShot[] = []
      rs.forEach((rsw, si) => {
        if (!rsw || typeof rsw !== 'object') return
        const s = rsw as Record<string, unknown>
        const prompt = String(s.prompt ?? '').trim().replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\s*\}\}/g, '$1')
        if (!prompt) return
        const chainPrev = s.chainPrev !== false
        const chainTailFrames = s.chainTailFrames === 5 ? 5 : 22
        const chainMode: ChainMode = CHAIN_MODES.find((m) => m === s.chainMode)
          ?? (chainTailFrames === 5 ? 'extend5' : chainPrev ? 'extend22' : 'off')
        shots.push({
          ...newShot(si),
          id: uid('sh'),
          title: String(s.title ?? `镜头 ${si + 1}`),
          prompt,
          seconds: clampSec(s.seconds),
          extraRefs: [],
          chainPrev,
          chainTailFrames,
          chainMode
        })
      })
      if (shots.length) {
        episodes.push({
          id: uid('ep'),
          title: String(r.title ?? `第 ${ei + 1} 集`),
          mode: r.mode === 'independent' ? 'independent' : 'continuous',
          shots,
          status: 'idle'
        })
      }
    })
    if (!episodes.length) throw new Error('没有可导入的分镜（每个分镜需要 prompt）')
    const title = typeof raw.title === 'string' ? raw.title : fallbackTitle
    const hasContent = docRef.current.episodes.some((e) => e.shots.some((s) => s.prompt.trim()))
    if (hasContent) {
      setPendingImport({ episodes, title })
      return false
    }
    applyImportedEpisodes(episodes, title)
    return true
  }

  const exportGenerationConfig = async (): Promise<void> => {
    setBusy('config')
    try {
      const dir = await window.api.system.storyboardDir().catch(() => '')
      const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
      const defaultPath = dir
        ? `${dir}\\H3-多分镜生成参数-${stamp}.json`
        : `H3-多分镜生成参数-${stamp}.json`
      const target = await window.api.system.saveFile({
        defaultPath,
        filters: [{ name: 'H3 生成参数 JSON', extensions: ['json'] }]
      })
      if (!target) return
      const payload = {
        kind: GEN_CONFIG_KIND,
        configVersion: 1,
        exportedAt: new Date().toISOString(),
        notice: '仅包含多分镜生成参数；不包含分镜正文、项目素材、参考文件或短剧工厂内容。LoRA 文件名需导入方本机已存在。',
        generation: generationConfigFromDoc(docRef.current)
      }
      const ok = await window.api.system.writeText(target, JSON.stringify(payload, null, 2))
      if (!ok) throw new Error('写入文件失败')
      toast('已导出纯生成参数副本，可分享给其他用户导入', 'ok')
    } catch (e) {
      toast(`导出配置失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  const importGenerationConfig = async (): Promise<void> => {
    const files = await window.api.system.openFile({
      multi: false,
      filters: [{ name: 'H3 生成参数 JSON', extensions: ['json'] }]
    })
    if (!files.length) return
    setBusy('config')
    try {
      const text = await window.api.system.readText(files[0])
      const config = parseGenerationConfig(text)
      mutate((d) => ({ ...d, ...config }))
      toast('生成参数已导入；当前分镜、素材和提示词未改动', 'ok')
    } catch (e) {
      toast(`导入配置失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  /** 直接读取当前项目短剧工厂已自动保存的分镜（localStorage: h3:drama:<projectId>），无需先导出文件 */
  const importFromDramaLocal = (): void => {
    let saved: Record<string, unknown> | null = null
    try {
      const raw = localStorage.getItem(`h3:drama:${projectId}`)
      if (raw) saved = JSON.parse(raw) as Record<string, unknown>
    } catch {
      saved = null
    }
    const shotsJson = saved && typeof saved.shotsJson === 'string' ? saved.shotsJson.trim() : ''
    if (!shotsJson) {
      toast('当前项目没有已保存的短剧工厂分镜：请在「画布 → 短剧工厂 → ④ 分镜提示词」生成，并确认打开的是生成时所在的项目', 'warn')
      return
    }
    setBusy('import')
    try {
      const brief = saved && saved.brief && typeof saved.brief === 'object' ? (saved.brief as Record<string, unknown>) : null
      ingestStoryboardText(shotsJson, brief && typeof brief.idea === 'string' ? brief.idea : undefined)
    } catch (e) {
      toast(`导入失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  const aiRewrite = async (kind: 'optimize' | 'expand'): Promise<void> => {
    if (!selectedEp || !selectedShot) return
    if (!llmReady(config)) {
      toast(llmMissingHint(), 'warn')
      return
    }
    const prompt = selectedShot.prompt.trim()
    if (!prompt) {
      toast('先写一段分镜提示词，再用 AI 优化/扩写', 'warn')
      return
    }
    const materials = mentionItems.length
      ? mentionItems.map((it) => `- ${it.tag} (${it.kind}): ${it.label}`).join('\n')
      : '(none — no reference materials have been added to this shot; use textual subject constraints and do not output <Picture> tags)'
    const imagePaths = mentionItems.filter((it) => it.kind === 'image').map((it) => it.path)
    const task =
      kind === 'optimize'
        ? 'TASK: Rewrite and optimize the original prompt into a complete, polished MiniMax H3 six-section prompt. Keep every key story beat, character, prop, action, dialogue, lighting note and sound cue; improve clarity, cinematic detail and shootable camera language. Write all non-dialogue content in English, but keep any text inside Chinese quotation marks “...” in its original Chinese with the quotes intact. Keep dialogue in Chinese as <d>[Chinese] ...</d> unless the original prompt explicitly requests English dialogue.'
        : 'TASK: Expand the original prompt into a complete, richer MiniMax H3 six-section prompt. Preserve the original intent, characters, dialogue and all key information; enrich framing, camera movement, action details, facial performance, lighting, atmosphere, texture, continuity and audio cues. Write all non-dialogue content in English, but keep any text inside Chinese quotation marks “...” in its original Chinese with the quotes intact. Keep dialogue in Chinese as <d>[Chinese] ...</d> unless the original prompt explicitly requests English dialogue.'
    const baseUser = [
      task,
      `Shot duration: ${clampSec(selectedShot.seconds)} seconds`,
      'Available reference tags (use ONLY these already-added materials; never invent other reference numbers):',
      materials,
      ...(imagePaths.length
        ? [
            'The actual image files are attached in the exact <Picture N> order above. Visually inspect identity, face, hair, clothing, scene layout, props, composition and continuity, but still reference them only with the listed tags.'
          ]
        : []),
      'Original prompt (may be Chinese; final non-dialogue content must be English, while dialogue defaults to original Chinese unless this prompt explicitly requests English dialogue; text inside Chinese quotation marks “...” must remain original Chinese with the quotes intact):',
      prompt
    ].join('\n')
    setAiBusy(kind)
    try {
      let text = ''
      let problems: string[] = []
      let sendImages = imagePaths.length > 0
      let imageFallbackNotified = false
      const requestRewrite = async (user: string) => {
        try {
          return await callLlm({
            system: H3_AI_SYSTEM_PROMPT,
            user,
            ...(sendImages ? { images: imagePaths } : {}),
            temperature: kind === 'optimize' ? 0.35 : 0.5,
            maxTokens: 4000
          })
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e)
          if (sendImages && shouldFallbackWithoutImages(message)) {
            sendImages = false
            if (!imageFallbackNotified) {
              imageFallbackNotified = true
              toast('当前模型不能直接读取参考图或图片读取失败，已回退为标签文本模式继续处理', 'warn')
            }
            return await callLlm({
              system: H3_AI_SYSTEM_PROMPT,
              user,
              temperature: kind === 'optimize' ? 0.35 : 0.5,
              maxTokens: 4000
            })
          }
          throw e
        }
      }
      const mentionTags = mentionItems.map((it) => it.tag)
      // <Video N> 不强制写进六段式；只校验已添加的 <Picture N> / <Audio N>
      const refTags = mentionItems.filter((it) => it.kind !== 'video').map((it) => it.tag)
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const user = attempt === 0 ? baseUser : `${baseUser}\n\nFORMAT CORRECTION REQUIRED: Your previous answer failed these checks: ${problems.join('; ')}. Return a complete corrected H3 six-section English prompt only. Every listed <Picture N> must appear in subject_definitions AND on its matching <Subject N> line in retention_analysis as "fully_preserved - locked to <Picture N>"; every <Audio N> must appear in both sections.`
        const resp = await requestRewrite(user)
        text = String(resp.text || '').trim()
        text = text.replace(/^```[a-zA-Z]*\s*\n?/, '').replace(/\n?```$/, '').trim()
        // 清掉模型偶尔多包的 {{<Picture N>}}，H3 正确写法是裸标签 <Picture N>
        text = text.replace(/\{\{\s*(<(?:Picture|Audio|Video)\s+\d+>)\s*\}\}/g, '$1')
        if (!text) {
          problems = ['模型没有返回内容']
          continue
        }
        // 缺六段段首 / Markdown 标题 / 顺序错乱 / 缺 [Shot 1] 时间码时，按已有内容和参考素材自动补齐，
        // 不再因为排版不合规直接拒绝写入
        text = coerceH3SixSectionPrompt(text, {
          durationSec: clampSec(selectedShot.seconds),
          refTags,
          hasReferences: refTags.length > 0
        })
        if (!text) {
          problems = ['模型没有返回内容']
          continue
        }
        // 结构合法但个别标签漏写时先做确定性补齐，避免一次小漏标让整次 AI 优化失败
        if (refTags.length) text = repairH3ReferenceTags(text, refTags)
        problems = h3EnglishPromptProblems(text)
        // 已添加的参考素材标签必须保留并真正应用到六段式里（不能优化时被模型删成纯文字描述）
        if (refTags.length) {
          problems.push(...h3ReferenceTagProblems(text, refTags))
          const allowed = new Set(mentionTags)
          const badTags = new Set<string>()
          for (const m of text.matchAll(/<(?:Picture|Audio)\s+\d+>/g)) {
            if (!allowed.has(m[0])) badTags.add(m[0])
          }
          if (badTags.size) problems.push(`引用了未添加的素材标签：${Array.from(badTags).join('、')}`)
        } else if (/<(?:Picture|Audio)\s+\d+>/.test(text)) {
          problems.push('没有已添加素材，不应输出 <Picture N> / <Audio N> 标签')
        }
        problems = Array.from(new Set(problems))
        if (!problems.length) break
      }
      if (problems.length) {
        toast(`AI 返回未通过 H3 六段式英文校验（${problems.slice(0, 2).join('；')}），已保留原提示词，请重试或更换模型`, 'warn')
        return
      }
      updateShot(selectedEp.id, selectedShot.id, (s) => ({
        ...s,
        // 第一次 AI 改写前的中文原文留存；之后重复优化/扩写不覆盖原稿，方便在「文本对照」里继续修改
        sourcePrompt: s.sourcePrompt ?? prompt,
        prompt: text
      }))
      toast(kind === 'optimize' ? '已按 H3 六段式重写：描述转英文，台词默认保留中文（原文已留存，可点「文本对照」查看）' : '已按 H3 六段式扩写：描述转英文，台词默认保留中文（原文已留存，可点「文本对照」查看）', 'ok')
    } catch (e) {
      toast(`AI 处理失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setAiBusy('')
    }
  }

  const validatePrompt = (): void => {
    if (!selectedShot) return
    if (!selectedShot.prompt.trim()) {
      toast('提示词为空', 'warn')
      return
    }
    const refsCount = doc.globalImages.length + selectedShot.extraRefs.length
    const enProbs = h3EnglishPromptProblems(selectedShot.prompt)
    if (!enProbs.length) {
      toast('H3 六段式英文格式检查通过', 'ok')
      return
    }
    const zhProbs = shotPromptProblems(selectedShot.prompt, refsCount > 0)
    if (!zhProbs.length) {
      toast('H3 六段式中文格式检查通过', 'ok')
      return
    }
    const hasCJK = /[\u3400-\u9fff]/.test(selectedShot.prompt)
    const show = hasCJK ? zhProbs : enProbs
    toast(`H3 六段式格式检查：${show.slice(0, 2).join('；')}`, 'warn')
  }

  const baseParams = (): Record<string, unknown> => {
    const d = docRef.current
    return {
      aspect: d.aspect,
      mp: d.mp,
      sampler: d.sampler || 'auto',
      steps: Number.isFinite(d.steps) ? d.steps : 0,
      cfg: Number.isFinite(d.cfg) ? d.cfg : 1,
      lora: d.lora,
      // 工作台的「自动匹配」走 auto；映射层默认会把无配方的 auto 改成 none，这里给一个配方标记让 auto 原样透传
      ...(d.lora === 'auto' ? { recipeId: 'workbench' } : {}),
      loraStrength: d.loraStrength ?? 1,
      seed: Number.isFinite(d.seed) ? d.seed : -1,
      batchCount: 1,
      negative: d.negative || '',
      ...(() => {
        const mergedRecipe = recipeParamsWithHardware(config?.hardwareProfile, d.recipeParams, 'video')
        return Object.keys(mergedRecipe).length ? { recipeParams: mergedRecipe } : {}
      })(),
      ...(typeof d.denoise === 'number' && Number.isFinite(d.denoise) ? { denoise: d.denoise } : {}),
      ...wbUpscaleParams(d)
    }
  }

  const canGenerate = (): boolean => {
    if (!tela?.online) {
      toast('Tela 后端离线：请确认 Tela 已连接后再生成', 'warn')
      return false
    }
    return true
  }

  /**
   * 提交单个逐镜任务。
   * 若本镜开启「承接上一镜」，先取上一镜成片的最后一帧（项目内资产），
   * 通过 softFirstFrame → Ref2VA/multiref/standard 的 --first-frame 引导作为本镜首帧软锁。
   */
  const submitIndependentShot = async (epId: string, shot: WbShot, prevPathOverride?: string): Promise<'submitted' | 'waiting' | 'failed' | 'canceled' | 'locked'> => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep) return 'failed'
    if (shot.locked) return 'locked'
    const idx = ep.shots.findIndex((s) => s.id === shot.id)
    // 队列 effect 会随进度事件反复触发；已经在等待且本轮没有新的上一镜成片路径时直接幂等返回，
    // 不能再次 updateShot/toast，否则状态更新会继续触发 effect，形成排队提示刷屏。
    if (!prevPathOverride && ep.shots[idx]?.status === 'waiting') return 'waiting'
    // 严格保持分镜顺序：前面还有「等待上一镜」的镜头时，后面的镜头不能抢跑进入 Tela 队列，
    // 否则续接镜头要等上一镜完成才提交，会被已经排队的后镜插队。
    const earlierWaiting = ep.shots.slice(0, idx).find((s) => s.status === 'waiting')
    if (earlierWaiting) {
      updateShot(epId, shot.id, (s) => ({ ...s, status: 'waiting', jobId: undefined, elapsedSec: undefined, error: undefined, progress: undefined }))
      toast(`已按顺序排队：等待前面的「${earlierWaiting.title}」完成后自动开始「${shot.title}」`, 'info')
      return 'waiting'
    }
    const mode = effectiveChainMode(shot)
    let softFirstFrame: string | undefined
    let extendClip: string | undefined
    let extendFrames = 0
    if (idx > 0 && mode !== 'off') {
      const chainSource = resolveChainSource(ep.shots, idx)
      // 实时成功事件可能早于 docRef 中的 resultPath 落盘；调用方显式传入的新成片路径作为兜底。
      const prevPath = chainSource.path || prevPathOverride
      const waitShot = chainSource.blockedBy || ep.shots[idx - 1]
      if (!prevPath) {
        if (chainSource.lockedGap) {
          const msg = '前面的锁定镜头没有成片，无法提取承接尾帧；请先手动生成/上传该镜头，或关闭本镜承接'
          updateShot(epId, shot.id, (s) => ({ ...s, status: 'error', progress: undefined, error: msg }))
          toast(msg, 'error')
          return 'failed'
        }
        // 上一镜还没成片：本镜先进入「等待上一镜」队列，不占用 Tela 队列也不报错；上一镜完成后由等待队列泵提交。
        updateShot(epId, shot.id, (s) => ({ ...s, status: 'waiting', jobId: undefined, elapsedSec: undefined, error: undefined, progress: undefined, softFirstFrame: undefined }))
        toast(`已加入等待队列：等待上一镜「${waitShot?.title || '上一镜'}」完成，完成后会自动${mode === 'keyframe' ? '锁定尾帧' : '抽帧续接'}并开始生成「${shot.title}」`, 'info')
        return 'waiting'
      }
      if (mode === 'keyframe') {
        // 方式一：首尾帧锁定 —— 只提取最后 1 帧，给 --first-frame，绝不再附带尾段参考视频
        try {
          const lf = await window.api.tela.lastFrame({ projectId, videoPath: prevPath })
          if (lf.ok && lf.path) softFirstFrame = lf.path
          else throw new Error('尾帧文件未生成')
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          updateShot(epId, shot.id, (s) => ({ ...s, status: 'error', progress: undefined, error: `提取上一镜尾帧失败：${msg}` }))
          toast(`提取上一镜尾帧失败：${msg}`, 'error')
          return 'failed'
        }
        if (!softFirstFrame) {
          const msg = '无法用首尾帧锁定续接本镜'
          updateShot(epId, shot.id, (s) => ({ ...s, status: 'error', progress: undefined, error: msg }))
          toast(`提取上一镜尾帧失败，${msg}`, 'error')
          return 'failed'
        }
      } else {
        // 方式二：原生抽帧续接 —— 先只裁出上一镜最后 22/5 帧，再作为 Tela --extend 的输入 clip；
        // 不提取也不发送 --first-frame，和首尾帧锁定彻底分开（:soft 支持 22/5 任意锚定帧数）
        extendFrames = mode === 'extend5' ? 5 : 22
        try {
          const tf = await window.api.tela.tailFrames({ projectId, videoPath: prevPath, frames: extendFrames as 5 | 22 })
          if (!tf.ok || !tf.path) throw new Error(tf.error || '尾段裁剪失败')
          extendClip = tf.path
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          updateShot(epId, shot.id, (s) => ({ ...s, status: 'error', progress: undefined, error: `抽取上一镜最后 ${extendFrames} 帧失败：${msg}` }))
          toast(`抽取上一镜最后 ${extendFrames} 帧失败：${msg}`, 'error')
          return 'failed'
        }
      }
    }
    if (cancelRequestedShotIdsRef.current.has(shot.id)) {
      cancelRequestedShotIdsRef.current.delete(shot.id)
      updateShot(epId, shot.id, (s) => ({ ...s, status: 'idle', jobId: undefined, progress: undefined, error: undefined }))
      return 'canceled'
    }
    const refs = Array.from(new Set([...docRef.current.globalImages, ...shot.extraRefs])).slice(0, 9)
    // 用户取消参考图但没删提示词：未上传素材对应的 <Picture N>/<Subject N> 降级成纯文字主体（文生），不再阻断生成
    const demotedRefs = demoteUnsourcedH3Refs(shot.prompt.trim(), refs.length)
    const prompt =
      demotedRefs.text.trim() ||
      (refs.length ? 'Follow the uploaded reference visuals to generate the shot.' : 'Generate a cinematic shot based on the scene.')
    if (demotedRefs.droppedPictures.length || demotedRefs.demotedSubjects.length || demotedRefs.droppedKeyframeLines) {
      const desc: string[] = []
      if (demotedRefs.droppedPictures.length) desc.push(`移除未上传的 Picture ${demotedRefs.droppedPictures.join('、')}`)
      if (demotedRefs.demotedSubjects.length) desc.push(`Subject ${demotedRefs.demotedSubjects.join('、')} 按纯文字主体处理`)
      if (demotedRefs.droppedKeyframeLines) desc.push(`移除 ${demotedRefs.droppedKeyframeLines} 行未上传的关键帧占位`)
      toast(`提示词引用了未上传的参考图，已按文生处理：${desc.join('；')}`, 'info')
      updateShot(epId, shot.id, (s) => ({ ...s, prompt }))
    }
    // 白模预演视频只有在提示词明确写了 <Video 1> 时才作为视频参考下发；
    // 否则 H3 会把白模/上一版运动叠进生成画面（重影）。
    const usePrevis = !extendClip && !!shot.previsVideo && /<Video\s+1\s*>/.test(prompt)
    const hasRefs = refs.length > 0 || docRef.current.globalAudios.length > 0 || usePrevis
    const isExtend = !!extendClip
    const job = await window.api.tela.generate({
      projectId,
      nodeId: `wb:${shot.id}`,
      kind: 'video',
      prompt,
      params: isExtend
        ? {
            ...baseParams(),
            submode: 'extend',
            seconds: clampSec(shot.seconds),
            extendFrames,
            // 22/5 都不在默认的 5+17k 对齐点上，必须开启软引导才能用任意锚定帧数；
            // videoFile 传的是只含最后 N 帧的裁剪片段，:at 默认 0 从新镜开头锚定续写
            extendSoft: true
          }
        : {
            ...baseParams(),
            submode: hasRefs ? 'multiref' : 'standard',
            seconds: clampSec(shot.seconds),
            ...(softFirstFrame ? { softFirstFrame } : {})
          },
      refs,
      audioFiles: docRef.current.globalAudios,
      ...(isExtend ? { videoFile: extendClip } : usePrevis ? { videoFile: shot.previsVideo } : {}),
      title: `多分镜 · ${ep.title} · ${shot.title}`
    })
    if (cancelRequestedShotIdsRef.current.has(shot.id)) {
      cancelRequestedShotIdsRef.current.delete(shot.id)
      await window.api.tela.cancel(job.id).catch(() => undefined)
      updateShot(epId, shot.id, (s) => ({ ...s, jobId: job.id, status: 'idle', elapsedSec: undefined, progress: undefined, error: undefined }))
      return 'canceled'
    }
    updateShot(epId, shot.id, (s) => ({ ...s, jobId: job.id, status: 'queued', elapsedSec: undefined, error: undefined, progress: undefined, softFirstFrame }))
    return 'submitted'
  }

  /** 等待队列泵：扫描所有「等待上一镜」的独立分镜，上一镜已有成片就自动提交本镜 */
  const pumpingShotIds = useRef<Set<string>>(new Set())
  const pumpWaitingRef = useRef<() => void>(() => {})
  pumpWaitingRef.current = (): void => {
    const d = docRef.current
    for (const ep of d.episodes) {
      if (ep.mode !== 'independent') continue
      for (let i = 1; i < ep.shots.length; i += 1) {
        const shot = ep.shots[i]
        if (shot.locked || shot.status !== 'waiting') continue
        const chain = resolveChainSource(ep.shots, i)
        const chainShot = chain.source || chain.blockedBy
        // 前置镜正在重抽时可能仍保留旧 resultPath；必须等它真正结束，不能拿旧尾帧推进下一镜。
        if (!chain.path || !chainShot || chainShot.status === 'waiting' || chainShot.status === 'queued' || chainShot.status === 'running') continue
        if (pumpingShotIds.current.has(shot.id)) continue
        pumpingShotIds.current.add(shot.id)
        void (async () => {
          try {
            await submitIndependentShot(ep.id, shot, chain.path)
            // failed / canceled 时 submitIndependentShot 或 cancelTarget 已写入具体状态与错误，不能再覆盖。
          } catch (e) {
            updateShot(ep.id, shot.id, (s) => ({ ...s, status: 'error', error: e instanceof Error ? e.message : String(e) }))
          } finally {
            pumpingShotIds.current.delete(shot.id)
          }
        })()
        // 每集每轮只放行最靠前的一个等待镜头；后续镜头等它提交/完成后的状态变化再继续泵
        break
      }
    }
  }

  /** 逐镜整集队列的推进器：上一镜 succeeded 后由事件回调触发，取尾帧再提交下一镜 */
  continueRunRef.current = (epId: string, doneShotId: string, donePath?: string): void => {
    const auto = autoRunRef.current
    if (!auto || auto.epId !== epId) return
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep) {
      autoRunRef.current = null
      return
    }
    const idx = ep.shots.findIndex((s) => s.id === doneShotId)
    let nextIdx = idx + 1
    // 锁定镜不参与自动生成；但它的成片仍会在 submitIndependentShot 中作为后续镜头的尾帧来源。
    while (nextIdx < ep.shots.length && ep.shots[nextIdx].locked) nextIdx += 1
    const next = idx >= 0 ? ep.shots[nextIdx] : undefined
    if (!next) {
      autoRunRef.current = null
      updateEpisode(epId, (e) => ({ ...e, status: 'done', error: undefined }))
      toast('逐镜续拍队列完成', 'ok')
      return
    }
    // 下一镜已经在「等待上一镜」：交给统一的按序泵提交，避免与自动续拍同时提交产生重复任务
    if (next.status === 'waiting') {
      pumpWaitingRef.current()
      return
    }
    // 重复完成事件或上一镜回调延迟时，下一镜可能已经在队列/生成中，不能重复提交。
    if (next.status === 'queued' || next.status === 'running') return
    void (async () => {
      try {
        const res = await submitIndependentShot(epId, next, donePath)
        if (res === 'failed') {
          autoRunRef.current = null
          updateEpisode(epId, (e) => ({ ...e, status: 'error', error: `第 ${nextIdx + 1} 镜提交失败，自动续跑已停止` }))
        } else if (res === 'canceled' || res === 'locked') {
          autoRunRef.current = null
        }
        // waiting 由统一等待队列泵接管；submitted 后等下一镜 succeeded 再推进。
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        autoRunRef.current = null
        updateShot(epId, next.id, (s) => ({ ...s, status: 'error', progress: undefined, error: `提交下一镜失败：${msg}` }))
        updateEpisode(epId, (ep) => ({ ...ep, status: 'error', error: msg }))
        toast(`提交下一镜失败：${msg}`, 'error')
      }
    })()
  }

  const runEpisode = async (epId: string): Promise<void> => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep || !canGenerate()) return
    if (!ep.shots.length) {
      toast('本集还没有分镜：请先点击时间轴末尾的「添加」新建分镜', 'warn')
      return
    }
    const shots = ep.shots.map((s) => ({ ...s, prompt: s.prompt.trim() }))
    const generatableShots = ep.mode === 'independent' ? shots.filter((s) => !s.locked) : shots
    if (ep.mode === 'independent' && !generatableShots.length) {
      toast('本集分镜均已锁定，没有需要提交生成的镜头；解锁后才能重新生成', 'warn')
      return
    }
    if (generatableShots.some((s) => !s.prompt)) {
      toast('待生成分镜中还有提示词为空，请先填写、删除空分镜或锁定该镜', 'warn')
      return
    }
    setBusy('episode')
    try {
      if (ep.mode === 'continuous') {
        const total = sumSec(shots)
        const job = await window.api.tela.generate({
          projectId,
          nodeId: `wbep:${ep.id}`,
          kind: 'video',
          prompt: shots[0].prompt,
          params: {
            ...baseParams(),
            submode: 'shots',
            seconds: total,
            // 从第二镜起才带 chain：Tela Storyboard 中 chain=true 时从上一镜尾帧承接（分段引导），false 时硬切
            // 本镜额外参考图作为该镜 per-shot ref 提交（编号接在全局图片之后，与 @ 的 <Picture N> 一致）
            shotsPlan: shots.map((s, idx) => ({
              prompt: s.prompt,
              seconds: clampSec(s.seconds),
              ...(idx > 0 ? { chain: s.chainPrev !== false } : {}),
              ...(() => {
                const extra = s.extraRefs.slice(0, Math.max(0, 9 - docRef.current.globalImages.length))
                return extra.length ? { ref: extra } : {}
              })()
            })),
            shotsFollowFirst: true,
            shotsSplitExport: true
          },
          refs: docRef.current.globalImages,
          audioFiles: docRef.current.globalAudios,
          title: `多分镜 · ${ep.title}`
        })
        updateEpisode(ep.id, (e) => ({ ...e, jobId: job.id, status: 'queued', error: undefined, progress: undefined }))
        const chainCount = shots.slice(1).filter((s) => s.chainPrev !== false).length
        toast(`已提交整集连续生成：${ep.title}（${shots.length} 镜 / ${total}s，其中 ${chainCount} 处承接上一镜）`, 'ok')
      } else {
        // 逐镜生成：按顺序逐镜提交；锁定镜跳过，但锁定镜已有成片时仍可作为后续镜头的尾帧来源。
        const firstIdx = shots.findIndex((s) => !s.locked)
        const firstShot = shots[firstIdx]
        if (!firstShot) {
          setBusy('')
          return
        }
        const lockedCount = shots.filter((s) => s.locked).length
        autoRunRef.current = { epId: ep.id }
        shots.forEach((s) => cancelRequestedShotIdsRef.current.delete(s.id))
        updateEpisode(ep.id, (e) => ({ ...e, status: 'running', error: undefined }))
        const res = await submitIndependentShot(ep.id, firstShot)
        if (res !== 'submitted') {
          autoRunRef.current = null
          if (res !== 'waiting') {
            updateEpisode(ep.id, (e) => ({ ...e, status: 'error', error: `第 ${firstIdx + 1} 镜提交失败` }))
          }
          return
        }
        const chainCount = generatableShots.slice(1).filter((s) => effectiveChainMode(s) !== 'off').length
        toast(`已提交第 ${firstIdx + 1} 镜，逐镜续拍队列已启动（${generatableShots.length} 镜待生成${lockedCount ? `，跳过 ${lockedCount} 个锁定镜` : ''}，其中 ${chainCount} 处承接）`, 'ok')
      }
    } catch (e) {
      autoRunRef.current = null
      updateEpisode(ep.id, (e) => ({ ...e, status: 'error', error: e instanceof Error ? e.message : String(e) }))
      toast(`提交失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  const runShot = async (epId: string, shotId: string): Promise<void> => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    const shot = ep?.shots.find((s) => s.id === shotId)
    if (!ep || !shot || !canGenerate()) return
    if (ep.mode !== 'independent') {
      toast('当前分集是「整集连续生成」模式；要单独重抽某一镜，请先切换到「逐镜生成后拼接」', 'info')
      return
    }
    if (shot.locked) {
      toast('该分镜已锁定，不会参与生成；请先点击解锁按钮再手动重抽', 'info')
      return
    }
    if (!shot.prompt.trim()) {
      toast('请先填写本镜提示词', 'warn')
      return
    }
    if (shot.status === 'waiting') {
      toast('本镜已在等待上一镜完成，上一镜出片后会自动开始；可点旁边的「取消等待」', 'info')
      return
    }
    autoRunRef.current = null
    cancelRequestedShotIdsRef.current.delete(shotId)
    setBusy('shot')
    try {
      const res = await submitIndependentShot(epId, { ...shot, prompt: shot.prompt.trim() })
      if (res === 'submitted') toast('已提交本镜生成任务', 'ok')
      // res === 'waiting' 时 submitIndependentShot 已提示「已加入等待队列」，等上一镜完成后自动提交
    } catch (e) {
      toast(`提交失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  const cancelRemoteJob = async (jobId: string, silent = false): Promise<void> => {
    const res = await window.api.tela.cancel(jobId)
    if (res.ok) {
      canceledJobIdsRef.current.add(jobId)
      if (!silent) toast('已从 Tela 队列取消任务', 'ok')
      return
    }
    // Tela 的 DELETE /queue/:id 只能移除 pending；活动任务必须走无 task_id 的全局中止接口。
    // 主进程已确认当前 active.id 就是这个 remoteId，这里再让用户明确确认一次。
    if (res.reason?.includes('正在渲染')) {
      const force = window.confirm(`${res.reason}\n\n是否立即中止 Tela 当前正在渲染的任务？`)
      if (!force) return
      const current = await window.api.tela.taskCancel()
      if (!current.ok) throw new Error(current.message || 'Tela 拒绝中止当前渲染')
      canceledJobIdsRef.current.add(jobId)
      if (!silent) toast('已请求中止当前渲染', 'ok')
      return
    }
    throw new Error(res.reason || 'Tela 取消失败')
  }

  const cancelLocalShot = (epId: string, shotId: string, waiting: boolean, silent = false): void => {
    cancelRequestedShotIdsRef.current.add(shotId)
    updateShot(epId, shotId, (s) => ({
      ...s,
      status: 'idle',
      jobId: undefined,
      elapsedSec: undefined,
      progress: undefined,
      error: undefined
    }))
    if (autoRunRef.current?.epId === epId) autoRunRef.current = null
    if (!silent) toast(waiting ? '已取消等待上一镜' : '已取消提交中的任务，拿到 Tela 任务后会自动撤回', 'ok')
  }

  const cancelTarget = async (epId: string, shotId?: string): Promise<void> => {
    const ep = docRef.current.episodes.find((e) => e.id === epId)
    if (!ep) return

    if (shotId) {
      const shot = ep.shots.find((s) => s.id === shotId)
      if (!shot) return
      if (autoRunRef.current?.epId === epId) autoRunRef.current = null

      if (shot.status === 'waiting' || (['queued', 'running'].includes(shot.status || '') && !shot.jobId)) {
        cancelLocalShot(epId, shotId, shot.status === 'waiting')
        return
      }
      if (!shot.jobId) return
      try {
        await cancelRemoteJob(shot.jobId)
      } catch (e) {
        toast(`取消失败：${e instanceof Error ? e.message : String(e)}`, 'error')
      }
      return
    }

    // 取消整集：逐镜模式下 episode 本身没有单一 jobId，必须取消本集所有等待/排队/渲染中的镜头。
    if (autoRunRef.current?.epId === epId) autoRunRef.current = null
    const activeShots = ep.shots.filter((s) => ['waiting', 'queued', 'running'].includes(s.status || ''))
    if (ep.mode === 'independent') {
      if (!activeShots.length) {
        updateEpisode(epId, (e) => ({ ...e, status: 'idle', progress: undefined }))
        return
      }
      const errors: string[] = []
      for (const shot of activeShots) {
        if (shot.status === 'waiting' || !shot.jobId) {
          cancelLocalShot(epId, shot.id, shot.status === 'waiting', true)
          continue
        }
        try {
          await cancelRemoteJob(shot.jobId, true)
        } catch (e) {
          errors.push(`${shot.title}：${e instanceof Error ? e.message : String(e)}`)
        }
      }
      updateEpisode(epId, (e) => ({ ...e, status: 'idle', progress: undefined }))
      if (errors.length) toast(`部分任务取消失败：${errors.slice(0, 2).join('；')}`, 'error')
      else toast(`已取消本集 ${activeShots.length} 个等待/生成任务`, 'ok')
      return
    }

    if (!ep.jobId) return
    try {
      await cancelRemoteJob(ep.jobId)
    } catch (e) {
      toast(`取消失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    }
  }

  const concatClips = async (scope: 'episode' | 'film'): Promise<void> => {
    const d = docRef.current
    const eps = scope === 'episode' && selectedEp ? [selectedEp] : d.episodes
    const clips: string[] = []
    const missing: string[] = []
    for (let i = 0; i < eps.length; i += 1) {
      const ep = eps[i]
      if (ep.mode === 'continuous') {
        if (ep.resultPath) clips.push(ep.resultPath)
        else missing.push(`${ep.title}（整集成片）`)
      } else {
        for (const s of ep.shots) {
          if (s.resultPath) clips.push(s.resultPath)
          else missing.push(`${ep.title}/${s.title}`)
        }
      }
    }
    if (!clips.length) {
      toast('还没有可拼接的成片，请先生成', 'warn')
      return
    }
    if (missing.length) {
      toast(`还有 ${missing.length} 个片段未生成：${missing.slice(0, 3).join('、')}${missing.length > 3 ? '…' : ''}`, 'warn')
      return
    }
    setBusy(scope === 'episode' ? 'concat' : 'film')
    try {
      const res = await window.api.tela.concat({
        clips,
        outName: `多分镜_${scope === 'episode' ? (selectedEp?.title || '本集') : '整片'}_${Date.now()}`,
        reencode: false,
        projectId
      })
      if (!res.ok) throw new Error(String((res as { message?: string; error?: string }).message || (res as { error?: string }).error || '拼接失败'))
      const path = res.path || res.output_path || res.output_url || ''
      if (scope === 'episode' && selectedEp) updateEpisode(selectedEp.id, (e) => ({ ...e, exportPath: path }))
      else mutate((doc0) => ({ ...doc0, exportPath: path }))
      toast(scope === 'episode' ? '本集拼接完成，已存入素材库' : '整片拼接完成，已存入素材库', 'ok')
      void refreshAssets()
    } catch (e) {
      toast(`拼接失败：${e instanceof Error ? e.message : String(e)}`, 'error')
    } finally {
      setBusy('')
    }
  }

  /** 任意分镜状态变化提交后都检查一遍等待队列：上一镜一旦有 resultPath，就自动提交等待中的下一镜 */
  useEffect(() => {
    if (!loaded) return
    const hasWaiting = doc.episodes.some((e) => e.mode === 'independent' && e.shots.some((s) => s.status === 'waiting'))
    if (!hasWaiting) return
    const t = window.setTimeout(() => pumpWaitingRef.current(), 120)
    return () => window.clearTimeout(t)
  }, [doc, loaded])

  /** 时间轴鼠标滚轮映射：纵向滚轮 → 横向滚动分镜（Shift+滚轮同样有效；触控板横向滑动直接用 deltaX） */
  useEffect(() => {
    if (!loaded) return
    const el = timelineScrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      const delta = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX
      if (!delta || el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += delta
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [loaded])

  const stagePath = selectedShot?.resultPath || ((selectedEp?.mode === 'continuous' ? selectedEp.resultPath : undefined) || '')
  // 当前分镜关联的失效资产（本镜成片、承接尾帧、白模预演、参考图、整集成片），只提示不删分镜/引用
  const selectedMissingPaths = (() => {
    if (!selectedShot) return [] as string[]
    const raw: Array<string | undefined> = [
      selectedShot.resultPath,
      selectedShot.softFirstFrame,
      selectedShot.previsVideo,
      ...selectedShot.extraRefs,
      ...doc.globalImages,
      ...doc.globalAudios,
      selectedEp?.mode === 'continuous' ? selectedEp.resultPath : undefined
    ]
    const seen = new Set<string>()
    const out: string[] = []
    for (const p of raw) {
      if (!p || !isMissingPath(p)) continue
      const key = p.toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      out.push(p)
    }
    return out
  })()
  const selectedStatus = selectedShot?.status || 'idle'
  const selectedRunning = selectedStatus === 'queued' || selectedStatus === 'running'
  const selectedWaiting = selectedStatus === 'waiting'
  const episodeRunning = selectedEp?.status === 'queued' || selectedEp?.status === 'running'
  // 预览只在生成进行中显示；任务一完成立即让位给正式视频，迟到的低清预览帧不会再盖住成片
  const stagePreview = selectedRunning
    ? (selectedShot ? previews[`wb:${selectedShot.id}`] || '' : '')
    : episodeRunning && selectedEp && selectedEp.mode === 'continuous'
      ? previews[`wbep:${selectedEp.id}`] || ''
      : ''
  const selectedOffset = useMemo(() => {
    if (!selectedEp || selectedEp.mode !== 'continuous' || !selectedShot) return 0
    let sum = 0
    for (const s of selectedEp.shots) {
      if (s.id === selectedShot.id) break
      sum += clampSec(s.seconds)
    }
    return sum
  }, [selectedEp, selectedShot])
  const extraLoras = readExtraLoras(doc.recipeParams.extra_loras)
  const selectedExtraLoraCount = extraLoras.filter((l) => l.file).length
  /** LayersParams 复用画布同一套二采/超分 UI；这里只暴露工作台文档已有字段，并映射回顶层 NodeGen 参数 */
  const wbEnhanceGen = {
    ...doc,
    submode: 'shots',
    seconds: selectedEp?.mode === 'continuous' ? sumSec(selectedEp.shots) : clampSec(selectedShot?.seconds ?? 5),
    recipeParams: doc.recipeParams
  } as unknown as NodeGen
  const onWbUpscaleChange = (patch: NodeGen): void => {
    const next: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(patch as Record<string, unknown>)) {
      if (key === 'postUpscale' || key.startsWith('latentUpscaler') || key.startsWith('upscaler')) next[key] = value
    }
    if (!Object.keys(next).length) return
    mutate((d) => ({ ...d, ...(next as WbUpscaleFields) }))
  }

  useEffect(() => {
    const v = videoRef.current
    if (!v || !stagePath) return
    if (selectedEp?.mode === 'continuous' && selectedEp.resultPath === stagePath && selectedOffset > 0) {
      try {
        v.currentTime = selectedOffset
      } catch {
        /* metadata 未就绪时由 onLoadedMetadata 再定位 */
      }
    }
  }, [stagePath, selectedShot?.id, selectedOffset, selectedEp?.mode, selectedEp?.resultPath])

  if (!loaded) {
    return <div className="flex h-full items-center justify-center bg-[#0a0c12] text-[13px] text-white/40">正在载入多分镜工作台…</div>
  }

  // 直接显示 Tela /api/status 里的 preview_mode，证明工作台与「设置 → 实时预览解码」是同一份配置
  const previewModeRaw = String((tela?.config as Record<string, unknown> | undefined)?.preview_mode ?? 'auto').toLowerCase()
  const previewModeLabel =
    previewModeRaw === 'taeh3_24' ? 'TAEH3 24fps 神经预览'
      : previewModeRaw === 'taeh3_12' ? 'TAEH3 12fps 神经预览'
        : previewModeRaw === 'linear' ? '线性关键帧预览'
          : previewModeRaw === 'off' ? '预览关闭'
            : '自动（有 TAEH3 时 12fps）'
  return (
    <div className="flex h-full flex-col overflow-hidden bg-[#090b10] text-white">
      {/* 顶部栏 */}
      <header className="relative flex h-12 shrink-0 items-center gap-2 border-b border-white/[0.07] bg-gradient-to-r from-[#111524] via-[#0e111a] to-[#0b1116] px-3">
        <button onClick={onBack} className="flex h-8 items-center gap-1.5 rounded-lg px-2 text-[12px] text-white/55 hover:bg-white/[0.07] hover:text-white" title="返回工作台所属项目的画布">
          <Icon name="chevron" size={13} className="rotate-180" />
          返回
        </button>
        <div className="mx-1 h-5 w-px bg-white/10" />
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#7c5cff] to-[#35e6c2] text-black"><Icon name="film" size={15} /></span>
        <input
          value={doc.title}
          onChange={(e) => mutate((d) => ({ ...d, title: e.target.value }))}
          className="h-7 w-[210px] rounded-lg bg-transparent px-1.5 text-[13px] font-medium text-white/90 outline-none hover:bg-white/[0.04] focus:bg-white/[0.06]"
          placeholder="多分镜项目名"
        />
        <span className="truncate text-[10.5px] text-white/30">项目：{projectName}</span>
        <span className="ml-1 text-[10.5px] text-[#35e6c2]/70">{savedAt ? `已自动保存 ${new Date(savedAt).toLocaleTimeString('zh-CN', { hour12: false })}` : '自动保存'}</span>
        <div className="ml-auto flex items-center gap-2">
          <label className="flex items-center gap-1.5 text-[11px] text-white/40">
            画幅
            <select className="h-7 rounded-lg border border-white/10 bg-[#121622] px-1.5 text-[11.5px] text-white/80 outline-none" value={doc.aspect} onChange={(e) => mutate((d) => ({ ...d, aspect: e.target.value }))}>
              {ASPECTS.map((a) => <option key={a}>{a}</option>)}
            </select>
          </label>
          <label className="flex items-center gap-1.5 text-[11px] text-white/40">
            像素档
            <select className="h-7 rounded-lg border border-white/10 bg-[#121622] px-1.5 text-[11.5px] text-white/80 outline-none" value={doc.mp} onChange={(e) => mutate((d) => ({ ...d, mp: e.target.value }))}>
              {MPS.map((m) => <option key={m} value={m}>{MP_LABELS[m] || m}</option>)}
            </select>
          </label>
          <button
            onClick={() => { const next = !paramsOpen; setParamsOpen(next); if (next) void refreshLoras(!(scanData?.available_loras?.length)) }}
            className={`relative z-50 flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors ${paramsOpen ? 'border-[#8b6cff]/50 bg-[#8b6cff]/15 text-[#d6ccff]' : 'border-white/10 bg-white/[0.04] text-white/70 hover:bg-white/[0.08] hover:text-white'}`}
            title="生成参数：采样器 / 步数 / CFG / 种子 / LoRA / 负向提示词"
          >
            <Icon name="settings" size={12} />
            生成参数
          </button>
          <button onClick={importFromDramaLocal} disabled={busy === 'import'} className="flex h-8 items-center gap-1.5 rounded-lg border border-[#8b6cff]/25 bg-[#8b6cff]/10 px-2.5 text-[11.5px] text-[#d6ccff] hover:bg-[#8b6cff]/20 disabled:opacity-40" title="直接读取当前项目「短剧工厂」里已自动保存的分镜（无需先导出文件）">
            <Icon name="film" size={13} />
            短剧工厂导入
          </button>
          <button onClick={() => void importGenerationConfig()} disabled={busy === 'config'} className="flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-[11.5px] text-white/70 hover:bg-white/[0.08] hover:text-white disabled:opacity-40" title="仅导入采样器、步数、CFG、种子、LoRA、专家参数等生成配置，不改动分镜和素材">
            <Icon name="upload" size={13} />
            {busy === 'config' ? '处理中…' : '导入配置'}
          </button>
          <button onClick={() => void exportGenerationConfig()} disabled={busy === 'config'} className="flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-[11.5px] text-white/70 hover:bg-white/[0.08] hover:text-white disabled:opacity-40" title="把当前生成参数另存为 JSON 副本，可分享给其他用户导入；不包含分镜、素材和分镜提示词">
            <Icon name="download" size={13} />
            导出配置
          </button>
          <button
            onClick={() => setLogsOpen((v) => !v)}
            className={`flex h-8 items-center gap-1.5 rounded-lg border px-2.5 text-[11.5px] transition-colors ${logsOpen ? 'border-[#35e6c2]/45 bg-[#35e6c2]/15 text-[#a6f4e2]' : 'border-white/10 bg-white/[0.04] text-white/70 hover:bg-white/[0.08] hover:text-white'}`}
            title="打开生成日志：Tela 实时日志 + 历史日志，可观察队列、进度、报错与完成情况"
          >
            <Icon name="clock" size={12} />
            生成日志
          </button>
          <span className={`flex h-7 items-center gap-1.5 rounded-lg px-2 text-[11px] ${tela?.online ? 'bg-[#35e6c2]/10 text-[#35e6c2]' : 'bg-rose-400/10 text-rose-300'}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${tela?.online ? 'bg-[#35e6c2]' : 'bg-rose-400'}`} />
            Tela {tela?.online ? '在线' : '离线'}
          </span>

          {paramsOpen ? (
            <>
              <button className="fixed inset-0 z-40 cursor-default" title="关闭生成参数" onClick={() => setParamsOpen(false)} />
              <div className="scroll-area absolute right-3 top-[50px] z-50 max-h-[calc(100vh-82px)] w-[580px] max-w-[calc(100vw-24px)] overflow-y-auto rounded-2xl border border-white/12 bg-[#12151f]/98 p-3 shadow-[0_24px_70px_rgba(0,0,0,.6)] backdrop-blur-xl" onMouseDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
                <div className="mb-2.5 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-[12px] font-medium text-white/85">生成参数</div>
                    <div className="text-[10px] text-white/30">基础参数 + 与画布「专家参数」同源的后端 VideoGenReq 选项；整部多分镜共用</div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button onClick={() => void refreshLoras(true)} disabled={loraLoading} className="rounded-md px-2 py-1 text-[10px] text-[#35e6c2]/75 hover:bg-[#35e6c2]/10 hover:text-[#35e6c2] disabled:opacity-40" title="重新扫描 /api/status 的模型清单（含 LoRA 文件与缩略图信息）">
                      {loraLoading ? '扫描中…' : '刷新 LoRA 清单'}
                    </button>
                    <button
                      onClick={() => {
                        const g = config?.gen
                        if (!g) return
                        mutate((d) => ({
                          ...d,
                          sampler: g.sampler || 'auto',
                          steps: Number.isFinite(g.steps) ? Number(g.steps) : 0,
                          cfg: Number.isFinite(g.cfg) ? Number(g.cfg) : 1,
                          seed: Number.isFinite(g.seed) ? Number(g.seed) : -1,
                          lora: g.lora || 'auto',
                          loraStrength: typeof g.loraStrength === 'number' ? g.loraStrength : 1,
                          negative: g.negative || '',
                          recipeParams: {},
                          denoise: undefined,
                          ...emptyUpscaleFields()
                        }))
                      }}
                      className="rounded-md px-2 py-1 text-[10px] text-white/40 hover:bg-white/[0.07] hover:text-white"
                      title="恢复为「设置 → 生成」里的全局默认参数（同时清空专家参数、二采与超分）"
                    >恢复默认</button>
                    <button
                      type="button"
                      onClick={() => setParamsOpen(false)}
                      className="flex h-6 w-6 items-center justify-center rounded-md text-white/40 hover:bg-white/[0.08] hover:text-white"
                      title="关闭生成参数"
                    >
                      <Icon name="x" size={12} />
                    </button>
                  </div>
                </div>

                <div className="mb-2 flex items-center gap-2 rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 py-1 text-[10px] text-white/35">
                  <Icon name="layers" size={11} className="text-[#8b6cff]" />
                  <span>已扫描 LoRA：<b className={scanData?.available_loras?.length ? 'text-[#a6f4e2]' : 'text-amber-200/80'}>{scanData?.available_loras?.length ?? 0}</b> 个</span>
                  <span>·</span>
                  <span>主/副 LoRA 下拉带搜索，悬停项右侧显示同目录同名缩略图</span>
                  {!loraLoading && !(scanData?.available_loras?.length) ? <span className="text-amber-200/65">未读取到清单，请确认 Tela 在线后点上方「刷新 LoRA 清单」</span> : null}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="text-[10.5px] text-white/45">
                    采样器
                    <select
                      className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-1.5 text-[11.5px] text-white/80 outline-none focus:border-[#8b6cff]/50"
                      value={doc.sampler}
                      onChange={(e) => mutate((d) => ({ ...d, sampler: e.target.value }))}
                    >
                      {!SAMPLER_OPTIONS.some((o) => o.id === doc.sampler) ? <option value={doc.sampler}>{doc.sampler || 'auto'}</option> : null}
                      {SAMPLER_OPTIONS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                    </select>
                  </label>
                  <label className="text-[10.5px] text-white/45">
                    步数（0 = 引擎自动）
                    <input
                      type="number"
                      min={0}
                      max={100}
                      step={1}
                      value={doc.steps}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        mutate((d) => ({ ...d, steps: Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : 0 }))
                      }}
                      className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50"
                    />
                  </label>
                  <label className="text-[10.5px] text-white/45">
                    CFG
                    <input
                      type="number"
                      min={0}
                      max={20}
                      step={0.1}
                      value={doc.cfg}
                      onChange={(e) => {
                        const n = Number(e.target.value)
                        mutate((d) => ({ ...d, cfg: Number.isFinite(n) ? Math.max(0, Math.min(20, n)) : 1 }))
                      }}
                      className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50"
                    />
                  </label>
                  <label className="text-[10.5px] text-white/45">
                    随机种子（-1 = 每次随机）
                    <div className="mt-1 flex items-center gap-1">
                      <input
                        type="number"
                        step={1}
                        value={doc.seed}
                        onChange={(e) => {
                          const n = Number(e.target.value)
                          mutate((d) => ({ ...d, seed: Number.isFinite(n) ? Math.round(n) : -1 }))
                        }}
                        className="h-7 min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50"
                      />
                      <button onClick={() => mutate((d) => ({ ...d, seed: Math.floor(Math.random() * 2147483647) }))} className="h-7 shrink-0 rounded-lg border border-white/10 px-2 text-[10px] text-white/50 hover:bg-white/[0.07] hover:text-white" title="随机生成一个固定种子">随机</button>
                    </div>
                  </label>

                  <div className="col-span-2 grid grid-cols-[1fr_110px] gap-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
                    <div className="min-w-0 text-[10.5px] text-white/45">
                      主 LoRA
                      <div className="mt-1">
                        <LoraPicker
                          value={doc.lora}
                          loras={scanData?.available_loras ?? []}
                          details={scanData?.available_loras_detail}
                          leadingOption={{ value: 'auto', label: '自动匹配推荐 LoRA' }}
                          extraOption={{ value: 'none', label: '不使用 LoRA' }}
                          onChange={(v) => mutate((d) => ({ ...d, lora: v || 'none' }))}
                        />
                      </div>
                    </div>
                    <label className="text-[10.5px] text-white/45">
                      主 LoRA 强度
                      <LoraStrengthInput
                        disabled={!doc.lora || doc.lora === 'auto' || doc.lora === 'none'}
                        value={doc.loraStrength}
                        onChange={(v) => mutate((d) => ({ ...d, loraStrength: v }))}
                        className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50 disabled:opacity-35"
                      />
                    </label>
                    <div className="min-w-0 text-[10.5px] text-white/45">
                      副 LoRA（lora2）
                      <div className="mt-1">
                        <LoraPicker
                          value={typeof doc.recipeParams.lora2 === 'string' ? doc.recipeParams.lora2 : ''}
                          loras={scanData?.available_loras ?? []}
                          details={scanData?.available_loras_detail}
                          noneLabel="不使用副 LoRA"
                          onChange={(v) => mutate((d) => ({ ...d, recipeParams: { ...d.recipeParams, lora2: v } }))}
                        />
                      </div>
                    </div>
                    <label className="text-[10.5px] text-white/45">
                      副 LoRA 强度
                      <LoraStrengthInput
                        disabled={!doc.recipeParams.lora2}
                        value={typeof doc.recipeParams.lora2_strength === 'number' ? doc.recipeParams.lora2_strength : 1}
                        onChange={(v) => mutate((d) => ({ ...d, recipeParams: { ...d.recipeParams, lora2_strength: v } }))}
                        className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50 disabled:opacity-35"
                      />
                    </label>
                  </div>

                  <div className="col-span-2 rounded-xl border border-white/[0.06] bg-white/[0.02] p-2">
                    <div className="mb-1.5 flex items-center gap-2 text-[10.5px] text-white/55">
                      <span>更多自定义 LoRA</span>
                      <span className="text-white/25">extra_loras，可继续追加多条；空文件行不会提交</span>
                      <button
                        type="button"
                        onClick={() => mutate((d) => ({
                          ...d,
                          recipeParams: {
                            ...d.recipeParams,
                            extra_loras: [...readExtraLoras(d.recipeParams.extra_loras), { file: '', strength: 1 }]
                          }
                        }))}
                        className="ml-auto rounded-md bg-white/8 px-2 py-1 text-[10px] text-white/70 hover:bg-white/14"
                      >
                        + 添加 LoRA
                      </button>
                    </div>
                    {extraLoras.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-white/10 px-2 py-2 text-[10px] text-white/28">
                        暂无追加项。主 LoRA 和副 LoRA 之外的风格、角色或细节 LoRA 可在这里叠加。
                      </div>
                    ) : (
                      <div className="space-y-1">
                        {extraLoras.map((lora, index) => (
                          <div key={index} className="grid grid-cols-[minmax(0,1fr)_84px_68px_76px_50px] items-center gap-1.5">
                            <LoraPicker
                              value={lora.file}
                              loras={scanData?.available_loras ?? []}
                              details={scanData?.available_loras_detail}
                              noneLabel="选择 LoRA 文件"
                              onChange={(file) => mutate((d) => {
                                const next = readExtraLoras(d.recipeParams.extra_loras)
                                next[index] = { ...next[index], file }
                                return { ...d, recipeParams: { ...d.recipeParams, extra_loras: next } }
                              })}
                            />
                            <LoraStrengthInput
                              value={lora.strength}
                              onChange={(v) => mutate((d) => {
                                const next = readExtraLoras(d.recipeParams.extra_loras)
                                next[index] = { ...next[index], strength: v }
                                return { ...d, recipeParams: { ...d.recipeParams, extra_loras: next } }
                              })}
                              className="h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11.5px] tabular-nums text-white/80 outline-none focus:border-[#8b6cff]/50"
                            />
                            <input
                              value={lora.sigma ?? ''}
                              placeholder="sigma"
                              title="v0.6.3 sigma 门控：lo..hi，如 0..0.5；填了自动按 branch 挂载"
                              onChange={(e) => mutate((d) => {
                                const next = readExtraLoras(d.recipeParams.extra_loras)
                                const v = e.target.value.trim()
                                next[index] = { ...next[index], sigma: v || undefined }
                                return { ...d, recipeParams: { ...d.recipeParams, extra_loras: next } }
                              })}
                              className="h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11px] text-white/80 outline-none placeholder:text-white/20 focus:border-[#8b6cff]/50"
                            />
                            <input
                              value={lora.blocks ?? ''}
                              placeholder="blocks"
                              title="v0.6.3 blocks 门控：如 0..41 或 0,5..12"
                              onChange={(e) => mutate((d) => {
                                const next = readExtraLoras(d.recipeParams.extra_loras)
                                const v = e.target.value.trim()
                                next[index] = { ...next[index], blocks: v || undefined }
                                return { ...d, recipeParams: { ...d.recipeParams, extra_loras: next } }
                              })}
                              className="h-7 w-full rounded-lg border border-white/10 bg-black/30 px-2 text-[11px] text-white/80 outline-none placeholder:text-white/20 focus:border-[#8b6cff]/50"
                            />
                            <button
                              type="button"
                              onClick={() => mutate((d) => {
                                const next = readExtraLoras(d.recipeParams.extra_loras).filter((_, i) => i !== index)
                                const recipeParams = { ...d.recipeParams }
                                if (next.length) recipeParams.extra_loras = next
                                else delete recipeParams.extra_loras
                                return { ...d, recipeParams }
                              })}
                              className="h-7 rounded-lg bg-white/8 text-[10px] text-white/50 hover:bg-rose-500/20 hover:text-rose-200"
                            >
                              移除
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                    {selectedExtraLoraCount >= 2 && (
                      <div className="mt-1.5 text-[9.5px] leading-relaxed text-amber-200/70">
                        已选择 {selectedExtraLoraCount} 条追加 LoRA。多条加速 LoRA 叠加容易造成画质塌陷或闪烁；通常“一条加速 + 一条风格/角色”更稳。
                      </div>
                    )}
                  </div>

                  <label className="col-span-2 text-[10.5px] text-white/45" title="Spectral 频谱轨迹缓存：off 关闭；on 频域渐进加速（tela v0.5.23+）；speed 极速，连密集参考一起频域压缩（tela v0.5.24+，最省显存/时间，粗步会降低分辨率）">
                    Spectral 频谱轨迹缓存（--spectral）
                    <select
                      className="mt-1 h-7 w-full rounded-lg border border-white/10 bg-black/30 px-1.5 text-[11.5px] text-white/80 outline-none focus:border-[#8b6cff]/50"
                      value={typeof doc.recipeParams.spectral === 'string' ? doc.recipeParams.spectral : 'off'}
                      onChange={(e) => mutate((d) => ({ ...d, recipeParams: { ...d.recipeParams, spectral: e.target.value } }))}
                    >
                      <option value="off">off · 关闭（默认）</option>
                      <option value="on">on · 开启频域渐进加速（需 tela v0.5.23+）</option>
                      <option value="speed">speed · 极速（连密集参考一起缩 · 最省 · 需 tela v0.5.24+）</option>
                    </select>
                  </label>
                  <label className="col-span-2 text-[10.5px] text-white/45">
                    负向提示词（可选）
                    <textarea
                      value={doc.negative}
                      onChange={(e) => mutate((d) => ({ ...d, negative: e.target.value }))}
                      placeholder="不希望出现的画面、文字、水印、变形等"
                      rows={2}
                      className="scroll-area mt-1 w-full resize-none rounded-lg border border-white/10 bg-black/30 p-2 text-[11.5px] leading-relaxed text-white/80 outline-none placeholder:text-white/20 focus:border-[#8b6cff]/50"
                    />
                  </label>
                </div>

                <div className="mt-3">
                  <LayersParams
                    gen={wbEnhanceGen}
                    kind="video"
                    hasRefImage={doc.globalImages.length > 0 || (selectedShot?.extraRefs.length ?? 0) > 0}
                    caps={tela?.caps}
                    sections="upscale"
                    defaultOpen
                    onChange={onWbUpscaleChange}
                  />
                  <div className="mt-1.5 text-[9.5px] leading-relaxed text-white/25">
                    与画布视频节点共用同一套「潜空间二采 / 生成后像素超分」参数与校验。逐镜模式作用于每个镜头；整集连续模式随整段分镜任务执行（潜空间二采与像素超分串联时会额外吃显存）。注意：Tela 中 Spectral 与潜空间二采互斥（旧 Studio 对齐预设默认开 Spectral speed），同时开启会被引擎拒绝，请关闭其一。
                  </div>
                </div>

                <div className="mt-3">
                  <TelaExpert
                    gen={{ recipeParams: doc.recipeParams, denoise: doc.denoise, submode: 'shots' } as NodeGen}
                    kind="video"
                    onChange={(patch) => mutate((d) => ({
                      ...d,
                      recipeParams: patch.recipeParams ? { ...patch.recipeParams } : d.recipeParams,
                      denoise: typeof patch.denoise === 'number' ? patch.denoise : d.denoise
                    }))}
                  />
                  <div className="mt-1.5 text-[9.5px] leading-relaxed text-white/25">
                    专家参数与画布视频节点共用同一套后端字段（模型、LoRA 挂载模式、DiT 量化、VAE、CUDA Graph、Shift / Sigma knots、Spark、Step Cache、长视频窗口、CRF、注意力 / Refiner 等）。具体可用项取决于当前 Tela 引擎版本与已安装模型。
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {/* 左侧：分集管理 + 全局参考素材 */}
        <aside className="flex w-[238px] shrink-0 flex-col border-r border-white/[0.07] bg-[#0d1017]">
          <div className="flex items-center justify-between px-3 pb-1.5 pt-3">
            <span className="text-[11.5px] font-medium text-white/75">分集管理</span>
            <button onClick={addEpisode} className="flex h-6 items-center gap-1 rounded-md bg-[#7c5cff]/20 px-2 text-[10.5px] text-[#c9b8ff] hover:bg-[#7c5cff]/30">
              <Icon name="plus" size={10} /> 新建分集
            </button>
          </div>
          <div className="scroll-area min-h-0 flex-1 space-y-1.5 overflow-y-auto px-2 pb-2">
            {doc.episodes.map((ep, i) => {
              const active = ep.id === (selectedEp?.id || '')
              const dur = sumSec(ep.shots)
              return (
                <div
                  key={ep.id}
                  onClick={() => selectEpisode(ep.id)}
                  className={`cursor-pointer rounded-xl border p-2 transition-all ${active ? 'border-[#8b6cff]/55 bg-[#7c5cff]/[0.12] shadow-[0_0_18px_rgba(124,92,255,0.1)]' : 'border-white/[0.06] bg-white/[0.025] hover:border-white/12 hover:bg-white/[0.045]'}`}
                >
                  <div className="flex items-center gap-1.5">
                    <span className="flex h-5 shrink-0 items-center rounded-md bg-white/[0.07] px-1.5 text-[10px] tabular-nums text-white/50">第 {i + 1} 集</span>
                    <input
                      value={ep.title}
                      onChange={(e) => updateEpisode(ep.id, (x) => ({ ...x, title: e.target.value }))}
                      onClick={(e) => e.stopPropagation()}
                      className="min-w-0 flex-1 rounded bg-transparent px-1 py-0.5 text-[12px] text-white/85 outline-none hover:bg-white/[0.05] focus:bg-black/30"
                    />
                  </div>
                  <div className="mt-1 flex items-center gap-1.5 text-[10px] text-white/35">
                    <span>{ep.shots.length} 镜</span><span>·</span><span className="tabular-nums">{dur}s</span><span>·</span>
                    <span className={ep.mode === 'continuous' ? 'text-[#35e6c2]/80' : 'text-[#c9b8ff]/80'}>{ep.mode === 'continuous' ? '整集连续' : '逐镜拼接'}</span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-1">
                    <StatusPill status={ep.mode === 'continuous' ? ep.status : deriveEpStatus(ep)} error={ep.error} />
                    <div className="ml-auto flex items-center gap-0.5 text-white/35">
                      <button onClick={(e) => { e.stopPropagation(); moveEpisode(ep.id, -1) }} title="上移分集" className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white"><span className="rotate-180 text-[11px]">↓</span></button>
                      <button onClick={(e) => { e.stopPropagation(); moveEpisode(ep.id, 1) }} title="下移分集" className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white"><span className="text-[11px]">↓</span></button>
                      <button onClick={(e) => { e.stopPropagation(); duplicateEpisode(ep.id) }} title="复制分集" className="flex h-6 w-6 items-center justify-center rounded hover:bg-white/[0.08] hover:text-white"><Icon name="copy" size={11} /></button>
                      <button onClick={(e) => { e.stopPropagation(); deleteEpisode(ep.id) }} title="删除分集" className="flex h-6 w-6 items-center justify-center rounded hover:bg-rose-500/15 hover:text-rose-300"><Icon name="trash" size={11} /></button>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="shrink-0 border-t border-white/[0.07] px-2.5 py-2">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="text-[11px] font-medium text-white/65">全局参考素材</span>
              <span className="text-[9.5px] text-white/25">整集/整片生效</span>
            </div>
            <div className="space-y-1.5">
              <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] p-1.5">
                <div className="flex items-center justify-between text-[10px] text-white/40">
                  <span>全局图片参考（角色/场景） <span className="text-[9px] text-white/20">可拖拽排序</span></span>
                  <button onClick={() => openPicker('globalImages')} className="rounded px-1.5 py-0.5 text-[10px] text-[#35e6c2]/80 hover:bg-[#35e6c2]/10">＋ 添加</button>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {doc.globalImages.length === 0 ? <span className="col-span-2 text-[10px] leading-relaxed text-white/20">未添加；按 &lt;Picture 1..N&gt; 顺序引用</span> : null}
                  {doc.globalImages.map((p, i) => (
                    <div key={p} {...assetCardProps('globalImages', p)} className={`group overflow-hidden rounded-lg border border-[#7c5cff]/20 bg-black/25 transition-all ${assetDraggingCls('globalImages', p)} ${assetDropRing('globalImages', p)}`}>
                      <div className="relative aspect-square overflow-hidden bg-black/35">
                        {isMissingPath(p) ? (
                          <MissingAssetNotice compact />
                        ) : (
                          <Thumb path={p} size={180} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
                        )}
                        <span className="absolute left-1 top-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[9px] font-medium text-[#cfc3ff]">P{i + 1}</span>
                        <button onClick={() => removeGlobal('globalImages', p)} title="移除该全局图片" className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 text-white/55 opacity-70 transition-all hover:bg-rose-500/80 hover:text-white group-hover:opacity-100"><Icon name="x" size={10} /></button>
                      </div>
                      <div className="truncate px-1.5 py-1 text-[9px] text-white/45">{fileName(p)}</div>
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] p-1.5">
                <div className="flex items-center justify-between text-[10px] text-white/40">
                  <span>全局音色参考（&lt;Audio 1..N&gt;） <span className="text-[9px] text-white/20">可拖拽排序</span></span>
                  <button onClick={() => openPicker('globalAudios')} className="rounded px-1.5 py-0.5 text-[10px] text-[#35e6c2]/80 hover:bg-[#35e6c2]/10">＋ 添加</button>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {doc.globalAudios.length === 0 ? <span className="col-span-2 text-[10px] leading-relaxed text-white/20">未添加；支持多条音频参考</span> : null}
                  {doc.globalAudios.map((p, i) => (
                    <div key={p} {...assetCardProps('globalAudios', p)} className={`group overflow-hidden rounded-lg border border-[#35e6c2]/20 bg-black/25 transition-all ${assetDraggingCls('globalAudios', p)} ${assetDropRing('globalAudios', p)}`}>
                      <div className="relative flex aspect-square items-center justify-center overflow-hidden bg-gradient-to-br from-[#17312f] via-[#121a24] to-[#0f1118]">
                        {isMissingPath(p) ? <div className="absolute inset-0 z-10"><MissingAssetNotice compact /></div> : null}
                        <span className="flex h-9 w-9 items-center justify-center rounded-full border border-[#35e6c2]/25 bg-[#35e6c2]/10 text-[#35e6c2]/80"><Icon name="audio" size={16} /></span>
                        <span className="absolute left-1 top-1 z-20 rounded-md bg-black/70 px-1.5 py-0.5 text-[9px] font-medium text-[#a6f4e2]">A{i + 1}</span>
                        <button onClick={() => removeGlobal('globalAudios', p)} title="移除该全局音色" className="absolute right-1 top-1 z-20 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 text-white/55 opacity-70 transition-all hover:bg-rose-500/80 hover:text-white group-hover:opacity-100"><Icon name="x" size={10} /></button>
                      </div>
                      <div className={`truncate px-1.5 py-1 text-[9px] ${isMissingPath(p) ? 'text-rose-300/80' : 'text-white/45'}`}>{fileName(p)}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </aside>

        {/* 中间：预览 + 编辑 + 时间轴 */}
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1">
            {/* 舞台预览 */}
            <section className="flex min-w-0 flex-1 flex-col bg-[#080a0e]">
              <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/[0.05] px-3 text-[11px] text-white/45">
                <Icon name="video" size={12} className="text-white/35" />
                <span className="truncate">{selectedEp ? `${selectedEp.title} · ${selectedShot?.title || ''}` : '未选择分镜'}</span>
                {selectedShot ? <StatusPill status={selectedStatus} progress={selectedShot.progress} error={selectedShot.error} /> : null}
                {stagePreview ? <span className="rounded-md border border-white/[0.07] bg-white/[0.04] px-1.5 py-0.5 text-[9.5px] text-white/35" title="跟随「设置 → 实时预览解码」的 Tela preview_mode；实时预览是低延迟近似画面，成片完成后自动切换为正式视频">实时预览 · {previewModeLabel}</span> : null}
                <span className="ml-auto text-[10px] text-white/25">{selectedShot ? `${clampSec(selectedShot.seconds)} 秒 · ${doc.aspect}` : ''}</span>
              </div>
              <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
                {stagePreview ? (
                  // 预览帧本身可能是小尺寸 HUD/首帧：铺满可用舞台，object-contain 等比放大、不裁切
                  <div className="absolute inset-3 flex items-center justify-center">
                    <img src={stagePreview} alt="实时预览" className="h-full w-full min-h-0 min-w-0 rounded-xl object-contain shadow-[0_16px_50px_rgba(0,0,0,.55)]" draggable={false} />
                  </div>
                ) : stagePath ? (
                  isMissingPath(stagePath) ? (
                    <div className="absolute inset-3 flex items-center justify-center">
                      <MissingAssetNotice />
                    </div>
                  ) : (
                    <div className="absolute inset-3 flex items-center justify-center">
                      <video
                        ref={videoRef}
                        key={stagePath}
                        src={assetUrl(stagePath)}
                        controls
                        playsInline
                        onLoadedMetadata={(e) => {
                          if (selectedEp?.mode === 'continuous' && selectedEp.resultPath === stagePath && selectedOffset > 0) {
                            try { e.currentTarget.currentTime = selectedOffset } catch { /* ignore */ }
                          }
                        }}
                        className="h-full w-full min-h-0 min-w-0 rounded-xl bg-black object-contain shadow-[0_16px_50px_rgba(0,0,0,.55)]"
                      />
                    </div>
                  )
                ) : (
                  <div className="flex max-w-[360px] flex-col items-center gap-3 text-center text-white/25">
                    <span className="flex h-16 w-16 items-center justify-center rounded-2xl border border-white/[0.07] bg-white/[0.03]"><Icon name="film" size={28} /></span>
                    <div className="text-[12.5px]">{selectedShot ? '选择下方时间轴里的分镜进行编辑，或点击「生成」开始创作' : '在左侧选择或新建分集'}</div>
                    <div className="text-[10.5px] leading-relaxed text-white/20">整集连续生成：一份任务出完整多镜成片；逐镜生成：每个分镜独立出片后可在时间轴拼接导出</div>
                  </div>
                )}
                {selectedRunning || episodeRunning ? (
                  <div className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full border border-[#35e6c2]/20 bg-black/65 px-3 py-1 text-[11px] text-[#8ef7dd] backdrop-blur-md">
                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#35e6c2]" />
                    {selectedRunning ? `本镜生成中 ${Math.round((selectedShot?.progress ?? 0.02) * 100)}%` : `整集生成中 ${Math.round((selectedEp?.progress ?? 0.02) * 100)}%`}
                  </div>
                ) : null}
              </div>
              {stagePath ? (
                <div className="flex h-8 shrink-0 items-center gap-2 border-t border-white/[0.05] px-3 text-[10px] text-white/30">
                  <span className="truncate">
                    {isMissingPath(stagePath) ? '资产已删除，需要替换或重新生成：' : '当前预览：'}{fileName(stagePath)}
                  </span>
                  {isMissingPath(stagePath) ? (
                    <span className="ml-auto shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-rose-200">原始文件不存在</span>
                  ) : (
                    <button onClick={() => void window.api.system.showItem(stagePath)} className="ml-auto rounded px-2 py-0.5 text-[10px] text-white/45 hover:bg-white/[0.07] hover:text-white">在文件夹中显示</button>
                  )}
                </div>
              ) : null}
            </section>

            {/* 分镜编辑面板 */}
            <section className="flex w-[372px] shrink-0 flex-col border-l border-white/[0.07] bg-[#0d1017]">
              {selectedEp && selectedShot ? (
                <>
                  <div className="flex h-9 shrink-0 items-center gap-2 border-b border-white/[0.05] px-3">
                    <span className="text-[11.5px] font-medium text-white/75">分镜编辑</span>
                    <span className="text-[10px] text-white/25">{selectedEp.mode === 'continuous' ? '整集连续生成' : '逐镜生成后拼接'}</span>
                    <div className="ml-auto flex items-center gap-1">
                      <button onClick={() => duplicateShot(selectedEp.id, selectedShot.id)} title="复制分镜" className="flex h-6 w-6 items-center justify-center rounded-md text-white/35 hover:bg-white/[0.08] hover:text-white"><Icon name="copy" size={12} /></button>
                      <button onClick={() => deleteShot(selectedEp.id, selectedShot.id)} title="删除当前分镜（Delete / Backspace）" className="flex h-6 items-center gap-1 rounded-md px-1.5 text-[10.5px] text-white/40 hover:bg-rose-500/15 hover:text-rose-300"><Icon name="trash" size={11} /> 删除</button>
                    </div>
                  </div>
                  <div className="scroll-area min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3">
                    {selectedMissingPaths.length > 0 ? (
                      <div className="rounded-lg border border-rose-400/25 bg-rose-400/[0.07] px-2.5 py-2 text-[10.5px] leading-relaxed text-rose-100/85">
                        <div className="flex items-center gap-1.5 font-medium text-rose-200">
                          <Icon name="alert" size={12} /> 资产已删除，需要替换或重新生成
                        </div>
                        <div className="mt-0.5 text-[10px] text-rose-200/65">
                          本镜有 {selectedMissingPaths.length} 个资产原始文件不存在（{selectedMissingPaths.map((p) => fileName(p)).join('、')}），已从资产库清理残留；分镜与流程保持不变。
                        </div>
                      </div>
                    ) : null}
                    <div className="flex items-center gap-2">
                      <input
                        value={selectedShot.title}
                        onChange={(e) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, title: e.target.value }))}
                        placeholder="本镜标题"
                        className="h-7 min-w-0 flex-1 rounded-lg border border-white/10 bg-white/[0.035] px-2 text-[12px] text-white/85 outline-none focus:border-[#8b6cff]/50"
                      />
                      <span className="text-[10.5px] text-white/35">时长</span>
                      <SecInput value={clampSec(selectedShot.seconds)} onCommit={(n) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, seconds: n }))} />
                      <span className="text-[10px] text-white/30">秒</span>
                    </div>
                    {selectedEp.shots.findIndex((s) => s.id === selectedShot.id) > 0 ? (
                    <div className="rounded-lg border border-white/[0.06] bg-white/[0.025] px-2 py-1.5">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-[10px] text-white/50">承接上一镜方式</span>
                        <span className="text-[9px] text-white/25">{selectedEp.mode === 'continuous' ? 'Tela chain' : '单选 · 互斥'}</span>
                      </div>
                      {selectedEp.mode === 'continuous' ? (
                        <>
                          <select
                            value={selectedShot.chainPrev === false ? 'off' : 'chain'}
                            onChange={(e) => {
                              const enabled = e.target.value === 'chain'
                              updateShot(selectedEp.id, selectedShot.id, (s) => {
                                const previousMode = effectiveChainMode(s)
                                const nextMode: ChainMode = enabled
                                  ? previousMode === 'off'
                                    ? (s.chainTailFrames === 5 ? 'extend5' : 'extend22')
                                    : previousMode
                                  : 'off'
                                return {
                                  ...s,
                                  chainPrev: enabled,
                                  chainMode: nextMode,
                                  chainTailFrames: chainTailFramesFor(nextMode),
                                  softFirstFrame: undefined
                                }
                              })
                            }}
                            className="h-7 w-full rounded-md border border-white/10 bg-[#10141c] px-2 text-[10.5px] text-white/75 outline-none focus:border-[#35e6c2]/45"
                          >
                            <option value="chain">承接上一镜（Tela Storyboard chain）</option>
                            <option value="off">不承接（关闭本镜 chain）</option>
                          </select>
                          <div className="mt-1.5 text-[9px] leading-relaxed text-white/25">
                            {selectedShot.chainPrev === false
                              ? '本镜不承接上一镜；整集连续任务会在 shotsPlan 中关闭该镜 chain。'
                              : '整集连续模式由 Tela Storyboard 原生 chain 自动衔接，不提取本地尾帧或尾段；需要尾帧锁定/抽帧续接时，请切换到「逐镜」模式。'}
                          </div>
                        </>
                      ) : (
                        <>
                          <select
                            value={selectedChainMode}
                            onChange={(e) => {
                              const mode = e.target.value as ChainMode
                              updateShot(selectedEp.id, selectedShot.id, (s) => ({
                                ...s,
                                chainMode: mode,
                                chainPrev: mode !== 'off',
                                chainTailFrames: chainTailFramesFor(mode),
                                softFirstFrame: undefined
                              }))
                            }}
                            className="h-7 w-full rounded-md border border-white/10 bg-[#10141c] px-2 text-[10.5px] text-white/75 outline-none focus:border-[#35e6c2]/45"
                          >
                            <option value="off">不承接（独立生成）</option>
                            <option value="keyframe">首尾帧锁定 · 只锁上一镜最后 1 帧</option>
                            <option value="extend22">抽帧续接 · 最后 22 帧</option>
                            <option value="extend5">抽帧续接 · 最后 5 帧</option>
                          </select>
                          <div className="mt-1.5 text-[9px] leading-relaxed text-white/25">
                            {selectedChainMode === 'off'
                              ? '本镜独立生成，不读取上一镜尾帧或尾段。'
                              : selectedChainMode === 'keyframe'
                                ? '首尾帧功能：提取上一镜最后一帧走 --first-frame，不附带尾段视频。'
                                : '抽帧续接：Tela 原生 --extend 读取上一镜并锚定所选最后帧数（软引导），不使用首尾帧锁定。'}
                          </div>
                        </>
                      )}
                    </div>
                    ) : null}
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[10.5px] text-white/40">
                        <span>本镜提示词（H3） <span className="ml-1 text-[9.5px] text-[#35e6c2]/60">输入 @ 引用已添加的素材</span></span>
                        <span className="text-white/25">{selectedShot.prompt.length} 字</span>
                      </div>
                      <div className="rounded-xl border border-white/10 bg-black/25 p-1">
                        <PromptEditor
                          key={`${selectedShot.id}:${mentionItems.map((it) => `${it.tag}=${it.path}`).join('|')}`}
                          value={selectedShot.prompt}
                          chips={editorChips}
                          candidates={editorCandidates}
                          chipMode="h3"
                          placeholder="写本镜的画面、动作、表情、机位运镜、光线与台词；输入 @ 引用已添加素材，引用会显示为缩略图标签"
                          minRows={7}
                          maxRows={12}
                          connectedLabel="已添加素材"
                          emptyHint="还没有已添加素材：先在左侧或本镜参考区添加，再输入 @ 引用"
                          onEdit={() => setPromptOverlay(true)}
                          onChange={(text) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, prompt: text }))}
                        />
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button onClick={() => void aiRewrite('optimize')} disabled={!!aiBusy} className="flex h-7 items-center gap-1.5 rounded-lg border border-[#8b6cff]/25 bg-[#8b6cff]/10 px-2 text-[11px] text-[#cfc3ff] hover:bg-[#8b6cff]/20 disabled:opacity-40" title="按 H3 官方六段式重写优化本镜提示词：镜头/声音描述转英文，台词默认保留中文（原文明确要求英文台词时才翻译）">
                        <Icon name="sparkle" size={11} /> {aiBusy === 'optimize' ? '优化中…' : 'AI 优化'}
                      </button>
                      <button onClick={() => void aiRewrite('expand')} disabled={!!aiBusy} className="flex h-7 items-center gap-1.5 rounded-lg border border-[#8b6cff]/25 bg-[#8b6cff]/10 px-2 text-[11px] text-[#cfc3ff] hover:bg-[#8b6cff]/20 disabled:opacity-40" title="在保留原意的基础上扩写镜头细节并输出 H3 官方六段式提示词：镜头/声音描述转英文，台词默认保留中文（原文明确要求英文台词时才翻译）">
                        <Icon name="wand" size={11} /> {aiBusy === 'expand' ? '扩写中…' : 'AI 扩写'}
                      </button>
                      <button onClick={validatePrompt} className="flex h-7 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.03] px-2 text-[11px] text-white/55 hover:bg-white/[0.08] hover:text-white" title="检查是否为 H3 六段分镜格式（Ref2VA / T2VA）">
                        <Icon name="check" size={11} /> 格式校验
                      </button>
                      <button onClick={() => setCompareOpen(true)} className="flex h-7 items-center gap-1.5 rounded-lg border border-[#35e6c2]/25 bg-[#35e6c2]/[0.07] px-2 text-[11px] text-[#a6f4e2] hover:bg-[#35e6c2]/15" title="文本对照：查看并修改原中文提示词，与当前 H3 英文提示词对照；可一键恢复原文再编辑">
                        <Icon name="list" size={11} /> 文本对照
                      </button>
                      <button onClick={() => setDirectorOpen(true)} className="flex h-7 items-center gap-1.5 rounded-lg border border-[#7c5cff]/35 bg-gradient-to-r from-[#7c5cff]/20 to-[#35e6c2]/10 px-2 text-[11px] text-[#d6ccff] hover:from-[#7c5cff]/30 hover:to-[#35e6c2]/15" title="打开 TrumanMap 白模预演台：按当前分镜时长与画幅搭景、K 帧、运镜并导出预演视频">
                        <Icon name="compass" size={11} /> {selectedShot.trumanUpdatedAt ? '预演台（已保存）' : '3D 预演台'}
                      </button>
                    </div>
                    <div className="text-[9.5px] leading-relaxed text-white/25">AI 优化 / 扩写都会输出 H3 官方六段式提示词（subject_definitions / summary / retention_analysis / detailed_description / overall_soundscape / non_diegetic_music）：镜头、动作、光线与声音描述转为英文；台词的 &lt;d&gt;[Chinese] ...&lt;/d&gt; 与中文引号 “...” 内的文字保留中文原文，只有原提示词明确要求英文台词时才翻译成英文。会保留原意与已添加的 &lt;Picture N&gt; / &lt;Audio N&gt; 引用；配置可看图的视觉模型时会直接读取参考图，不支持时自动回退为标签文本模式。</div>
                    {selectedShot.error ? <div className="whitespace-pre-line rounded-lg border border-rose-400/25 bg-rose-400/[0.06] px-2.5 py-1.5 text-[10.5px] leading-relaxed text-rose-200/85">{selectedShot.error}</div> : null}

                    {selectedShot.previsVideo ? (
                      <div className={`flex items-center gap-2 rounded-lg border px-2 py-1.5 text-[10px] ${isMissingPath(selectedShot.previsVideo) ? 'border-rose-400/25 bg-rose-400/[0.07] text-rose-100/85' : 'border-[#7c5cff]/25 bg-[#7c5cff]/[0.08] text-[#cfc3ff]'}`}>
                        <Icon name={isMissingPath(selectedShot.previsVideo) ? 'alert' : 'video'} size={11} />
                        <span className="min-w-0 flex-1 truncate">
                          {isMissingPath(selectedShot.previsVideo)
                            ? '预演视频资产已删除，需要替换或重新生成'
                            : `白模预演已导入为参考 <Video 1>${selectedEp.mode === 'independent' ? '（逐镜生成时随本镜提交）' : '（切到「逐镜生成后拼接」模式才会提交）'}`}
                        </span>
                        {!isMissingPath(selectedShot.previsVideo) ? (
                          <button onClick={() => void window.api.system.showItem(selectedShot.previsVideo as string)} className="shrink-0 rounded px-1.5 py-0.5 text-[9.5px] text-white/45 hover:bg-white/10 hover:text-white">查看</button>
                        ) : null}
                        <button
                          onClick={() => removePrevisVideo(selectedEp.id, selectedShot.id)}
                          title="移除视频引用并清除提示词中的 <Video 1>；不会删除已导出的 MP4 文件"
                          className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[9.5px] text-white/45 hover:bg-rose-500/15 hover:text-rose-200"
                        >
                          <Icon name="x" size={10} /> 删除
                        </button>
                      </div>
                    ) : null}

                    <div className="rounded-xl border border-white/[0.06] bg-white/[0.025] p-2">
                      <div className="flex items-center justify-between text-[10.5px] text-white/45">
                        <span>本镜额外参考图 <span className="text-[9px] text-white/20">可拖拽排序</span></span>
                        <button onClick={() => openPicker('shotRefs')} className="rounded px-1.5 py-0.5 text-[10px] text-[#35e6c2]/80 hover:bg-[#35e6c2]/10">＋ 添加</button>
                      </div>
                      <div className="mt-1 text-[9.5px] leading-relaxed text-white/30">全局参考素材整集共用；这里的本镜额外参考图会作为本镜专属 <span className="text-white/50">ref</span> 一起提交（连续 / 逐镜模式都生效），编号接在全局图片之后。</div>
                      <div className="mt-1.5 grid grid-cols-3 gap-1.5">
                        {selectedShot.extraRefs.length === 0 ? <span className="col-span-3 text-[10px] text-white/20">未添加</span> : null}
                        {selectedShot.extraRefs.map((p, i) => {
                          const pictureIndex = Array.from(new Set([...doc.globalImages, ...selectedShot.extraRefs])).indexOf(p) + 1
                          return (
                            <div key={p} {...assetCardProps('shotRefs', p)} className={`group overflow-hidden rounded-lg border border-white/10 bg-black/25 transition-all ${assetDraggingCls('shotRefs', p)} ${assetDropRing('shotRefs', p)}`}>
                              <div className="relative aspect-square overflow-hidden bg-black/35">
                                {isMissingPath(p) ? (
                                  <MissingAssetNotice compact />
                                ) : (
                                  <Thumb path={p} size={160} className="h-full w-full object-cover transition-transform duration-200 group-hover:scale-105" />
                                )}
                                <span className="absolute left-1 top-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[9px] font-medium text-[#cfc3ff]">{pictureIndex <= 9 ? `P${pictureIndex}` : `+${i + 1}`}</span>
                                <button onClick={() => removeShotRef(selectedEp.id, selectedShot.id, p)} title="移除该本镜参考图" className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 text-white/55 opacity-70 transition-all hover:bg-rose-500/80 hover:text-white group-hover:opacity-100"><Icon name="x" size={10} /></button>
                              </div>
                              <div className="truncate px-1.5 py-1 text-[9px] text-white/45">{fileName(p)}</div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2 border-t border-white/[0.06] p-3">
                    <button
                      type="button"
                      onClick={() => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, locked: !s.locked }))}
                      disabled={selectedRunning || selectedWaiting || selectedShot.status === 'queued'}
                      title={selectedShot.locked ? '已锁定：逐镜批量生成时跳过本镜；已有成片仍可给下一镜提供尾帧。点击解锁。' : '锁定本镜：逐镜批量生成时跳过；已有成片仍可给下一镜提供尾帧。'}
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition-colors disabled:opacity-35 ${selectedShot.locked ? 'border-amber-300/40 bg-amber-300/15 text-amber-200' : 'border-white/10 bg-white/[0.035] text-white/55 hover:bg-white/[0.08] hover:text-white'}`}
                    >
                      <Icon name={selectedShot.locked ? 'lock' : 'unlock'} size={14} />
                    </button>
                    <button
                      onClick={() => void runShot(selectedEp.id, selectedShot.id)}
                      disabled={!!busy || selectedRunning || selectedWaiting || selectedShot.locked || selectedEp.mode !== 'independent' || !tela?.online}
                      title={selectedShot.locked ? '本镜已锁定，不会参与生成；点击左侧锁图标解锁' : selectedEp.mode !== 'independent' ? '整集连续生成模式下请在下方点击「生成整集」；或把本集切换为逐镜生成后拼接' : selectedWaiting ? '本镜已进入等待队列，上一镜完成后自动提取尾帧并提交' : '只生成 / 重新生成本镜；上一镜未完成时会自动进入等待队列'}
                      className="flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] text-[12px] font-medium text-[#0b0d12] shadow-[0_8px_24px_rgba(124,92,255,.22)] disabled:opacity-35"
                    >
                      <Icon name="play" size={13} /> {selectedShot.locked ? '已锁定·跳过生成' : selectedRunning ? '本镜生成中…' : selectedWaiting ? '等待上一镜…' : selectedShot.resultPath ? '重新生成本镜' : '生成本镜'}
                    </button>
                    {selectedRunning || selectedWaiting ? (
                      <button onClick={() => void cancelTarget(selectedEp.id, selectedShot.id)} className="h-9 rounded-xl border border-rose-400/25 px-3 text-[11.5px] text-rose-200 hover:bg-rose-400/10">{selectedWaiting ? '取消等待' : '取消'}</button>
                    ) : null}
                    {episodeRunning ? (
                      <button onClick={() => void cancelTarget(selectedEp.id)} className="h-9 rounded-xl border border-rose-400/25 px-3 text-[11.5px] text-rose-200 hover:bg-rose-400/10">取消整集</button>
                    ) : null}
                  </div>
                </>
              ) : (
                <div className="flex flex-1 items-center justify-center text-[12px] text-white/25">选择分镜后在此编辑</div>
              )}
            </section>
          </div>

          {/* 底部时间轴（类似剪映） */}
          <section className="flex h-[252px] shrink-0 flex-col border-t border-white/[0.08] bg-[#0b0e15]">
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-white/[0.05] px-3">
              <Icon name="film" size={13} className="text-[#8b6cff]" />
              <span className="text-[11.5px] font-medium text-white/75">时间轴</span>
              <span className="text-[10.5px] text-white/30">{doc.episodes.length} 集 · {totalShots} 镜 · {totalDuration}s（{Math.floor(totalDuration / 60)}:{String(totalDuration % 60).padStart(2, '0')}）</span>
              <div className="ml-auto flex items-center gap-1.5">
                <button onClick={() => selectedEp && addShot(selectedEp.id)} className="flex h-7 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.035] px-2 text-[10.5px] text-white/60 hover:bg-white/[0.08] hover:text-white"><Icon name="plus" size={10} /> 分镜</button>
                <button
                  onClick={() => selectedEp && void runEpisode(selectedEp.id)}
                  disabled={!!busy || episodeRunning || !selectedEp || !tela?.online}
                  className="flex h-7 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] px-2.5 text-[11px] font-medium text-[#0b0d12] disabled:opacity-35"
                  title={selectedEp?.mode === 'continuous' ? '按当前分集的分镜顺序与秒数，一次生成整集多分镜成片' : '把本集每个分镜分别提交视频任务，生成后可拼接'}
                >
                  <Icon name="bolt" size={11} /> {episodeRunning ? '整集生成中…' : selectedEp?.mode === 'independent' ? '生成整集（逐镜）' : '生成整集（连续）'}
                </button>
                <button onClick={() => void concatClips('episode')} disabled={!!busy || !selectedEp} className="flex h-7 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.035] px-2.5 text-[10.5px] text-white/60 hover:bg-white/[0.08] hover:text-white disabled:opacity-35" title="把当前集的分镜成片顺序拼接导出"><Icon name="scissors" size={11} /> {busy === 'concat' ? '导出中…' : '导出本集'}</button>
                <button onClick={() => void concatClips('film')} disabled={!!busy} className="flex h-7 items-center gap-1.5 rounded-lg border border-[#35e6c2]/25 bg-[#35e6c2]/10 px-2.5 text-[10.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20 disabled:opacity-35" title="把全部集数按时间轴顺序拼接成整片并存入素材库"><Icon name="layers" size={11} /> {busy === 'film' ? '拼接中…' : '拼接导出整片'}</button>
                {doc.exportPath ? <button onClick={() => void window.api.system.showItem(doc.exportPath as string)} className="rounded-lg px-2 py-1 text-[10px] text-white/40 hover:bg-white/[0.07] hover:text-white" title={doc.exportPath}>整片位置</button> : null}
              </div>
            </div>
            <div ref={timelineScrollRef} className="scroll-area min-h-0 flex-1 overflow-auto p-3">
              <div className="flex min-w-max items-start gap-4">
                {doc.episodes.map((ep, idx) => {
                  const dur = sumSec(ep.shots)
                  const active = ep.id === selectedEp?.id
                  const width = Math.max(260, dur * PX_PER_SEC + 24)
                  return (
                    <div key={ep.id} className="shrink-0">
                      {/* 分集分隔条 */}
                      <div
                        onClick={() => selectEpisode(ep.id)}
                        className={`mb-1 flex h-8 cursor-pointer items-center gap-2 rounded-lg border px-2 text-[10.5px] ${active ? 'border-[#8b6cff]/50 bg-gradient-to-r from-[#7c5cff]/25 to-[#35e6c2]/10 text-white' : 'border-white/[0.06] bg-white/[0.03] text-white/50 hover:bg-white/[0.055]'}`}
                        style={{ width }}
                      >
                        {/* 生成模式前置放在段首，避免在段尾被忽略 */}
                        <div className="flex shrink-0 items-center gap-0.5 rounded-md bg-black/40 p-0.5 ring-1 ring-white/10" title="本集生成模式">
                          <button
                            onClick={(e) => { e.stopPropagation(); switchEpisodeMode(ep.id, 'continuous') }}
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-medium ${ep.mode === 'continuous' ? 'bg-[#35e6c2]/25 text-[#a6f4e2] shadow-[0_0_10px_rgba(53,230,194,.2)]' : 'text-white/30 hover:text-white/60'}`}
                            title="整集连续生成：一次生成整集多分镜视频"
                          >连续</button>
                          <button
                            onClick={(e) => { e.stopPropagation(); switchEpisodeMode(ep.id, 'independent') }}
                            className={`rounded px-1.5 py-0.5 text-[9.5px] font-medium ${ep.mode === 'independent' ? 'bg-[#c9b8ff]/25 text-[#cfc3ff] shadow-[0_0_10px_rgba(124,92,255,.22)]' : 'text-white/30 hover:text-white/60'}`}
                            title="逐镜生成后拼接：每镜独立生成，可单独重抽，再导出拼接"
                          >逐镜</button>
                        </div>
                        <span className="shrink-0 font-medium">第 {idx + 1} 集</span>
                        <span className="min-w-0 flex-1 truncate text-white/45">{ep.title}</span>
                        <span className="shrink-0 tabular-nums text-white/35">{dur}s</span>
                      </div>
                      {/* 标尺 */}
                      <div className="relative mb-1 h-4 border-b border-white/[0.04]" style={{ width: Math.max(260, dur * PX_PER_SEC) }}>
                        {Array.from({ length: dur + 1 }).map((_, t) => (
                          <span key={t} className="absolute bottom-0 top-0 border-l border-white/[0.06] pl-0.5 text-[8.5px] tabular-nums text-white/25" style={{ left: t * PX_PER_SEC }}>
                            {t % 5 === 0 || t === dur ? `${t}s` : ''}
                          </span>
                        ))}
                      </div>
                      {/* 分镜片段 */}
                      <div className="flex items-start gap-1">
                        {ep.shots.map((s, si) => {
                          const sel = ep.id === selectedEp?.id && s.id === selectedShot?.id
                          const st = s.status || 'idle'
                          const prev = previews[`wb:${s.id}`]
                          const clipW = Math.max(82, clampSec(s.seconds) * PX_PER_SEC)
                          return (
                            <div
                              key={s.id}
                              draggable
                              onDragStart={(e) => {
                                setDragging({ epId: ep.id, shotId: s.id })
                                e.dataTransfer.effectAllowed = 'move'
                                e.dataTransfer.setData('text/plain', s.id)
                              }}
                              onDragEnd={() => { setDragging(null); setDragOver(null) }}
                              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOver({ epId: ep.id, shotId: s.id }) }}
                              onDragLeave={() => setDragOver((o) => (o && o.epId === ep.id && o.shotId === s.id ? null : o))}
                              onDrop={(e) => {
                                e.preventDefault()
                                const d = dragging
                                setDragging(null)
                                setDragOver(null)
                                if (d) moveShotTo(d.epId, d.shotId, ep.id, s.id)
                              }}
                              onClick={() => selectShot(ep.id, s.id)}
                              title={`${s.title} · ${clampSec(s.seconds)} 秒（拖拽可调整顺序/跨集移动）`}
                              style={{ width: clipW }}
                              className={`group relative flex h-[104px] shrink-0 cursor-pointer flex-col overflow-hidden rounded-xl border text-left transition-all ${
                                sel
                                  ? 'border-[#b9a8ff] bg-[#1a1830] shadow-[0_0_0_1px_rgba(185,168,255,.35),0_8px_24px_rgba(124,92,255,.25)]'
                                  : st === 'running' || st === 'queued'
                                    ? 'border-[#35e6c2]/50 bg-[#10201f] hover:border-[#35e6c2]/80'
                                    : st === 'waiting'
                                      ? 'border-amber-400/45 bg-[#1c1a12] hover:border-amber-300/70'
                                      : st === 'done'
                                      ? 'border-emerald-400/35 bg-[#0f1a18] hover:border-emerald-300/60'
                                      : st === 'error'
                                        ? 'border-rose-400/40 bg-[#1c1115]'
                                        : 'border-white/10 bg-[#121622] hover:border-white/22 hover:bg-[#171c2a]'
                              } ${dragOver?.epId === ep.id && dragOver?.shotId === s.id ? 'ring-2 ring-[#35e6c2]/50' : s.locked ? 'ring-1 ring-amber-300/35' : ''} ${dragging?.shotId === s.id ? 'opacity-40' : ''}`}
                            >
                              <div className="relative h-[58px] w-full shrink-0 overflow-hidden bg-black/40">
                                {prev ? (
                                  <img src={prev} alt="" className="h-full w-full object-cover" draggable={false} />
                                ) : s.resultPath ? (
                                  isMissingPath(s.resultPath) ? (
                                    <MissingAssetNotice compact />
                                  ) : (
                                    <Thumb path={s.resultPath} size={200} className="h-full w-full object-cover" />
                                  )
                                ) : (
                                  <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#1a2133] to-[#0e1119] text-white/15">
                                    <Icon name="film" size={20} />
                                  </div>
                                )}
                                <span className="absolute left-1 top-1 rounded bg-black/65 px-1 py-[1px] text-[9px] tabular-nums text-white/75">{si + 1}</span>
                                {/* 生成耗时角标：仅在本镜实际生成完成后显示该任务耗时（不是镜头设定时长） */}
                                {st === 'done' && typeof s.elapsedSec === 'number' ? (
                                  <span className="pointer-events-none absolute bottom-1 right-1 z-10 flex items-center gap-1 rounded-md bg-black/80 px-1.5 py-0.5 text-[9.5px] font-medium leading-none tabular-nums text-[#a6f4e2] ring-1 ring-[#35e6c2]/30" title={`本镜生成耗时 ${formatElapsedText(s.elapsedSec)}`}>
                                    <Icon name="clock" size={9} /> {formatElapsedBadge(s.elapsedSec)}
                                  </span>
                                ) : null}
                                {(st === 'running' || st === 'queued') ? <span className="absolute left-7 top-1.5 h-1.5 w-1.5 animate-pulse rounded-full bg-[#35e6c2]" /> : null}
                                {st === 'waiting' || st === 'queued' || st === 'running' ? (
                                  <button
                                    type="button"
                                    title={st === 'waiting' ? '取消等待上一镜' : '取消生成任务'}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      void cancelTarget(ep.id, s.id)
                                    }}
                                    className="absolute right-6 top-1 z-10 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 text-rose-200/80 opacity-90 transition-colors hover:bg-rose-500/80 hover:text-white"
                                  >
                                    <Icon name="stop" size={9} />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    title={s.locked ? '已锁定：逐镜批量生成跳过；点击解锁' : '锁定本镜：逐镜批量生成跳过；已有成片仍可作为下一镜尾帧'}
                                    onPointerDown={(e) => e.stopPropagation()}
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      updateShot(ep.id, s.id, (cur) => ({ ...cur, locked: !cur.locked }))
                                    }}
                                    className={`absolute right-6 top-1 z-10 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 transition-all ${s.locked ? 'text-amber-200 opacity-100 ring-1 ring-amber-300/35' : 'text-white/45 opacity-0 hover:bg-amber-400/20 hover:text-amber-100 group-hover:opacity-90'}`}
                                  >
                                    <Icon name={s.locked ? 'lock' : 'unlock'} size={9} />
                                  </button>
                                )}
                                <button
                                  type="button"
                                  title="删除分镜（Delete / Backspace）"
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    deleteShot(ep.id, s.id)
                                  }}
                                  className="absolute right-1 top-1 z-10 flex h-5 w-5 items-center justify-center rounded-md bg-black/65 text-white/45 opacity-80 transition-colors hover:bg-rose-500/75 hover:text-white group-hover:opacity-100"
                                >
                                  <Icon name="x" size={10} />
                                </button>
                              </div>
                              <div className="flex min-h-0 flex-1 flex-col justify-center px-1.5 py-1">
                                <div className="truncate text-[10.5px] text-white/75">{s.title || `镜头 ${si + 1}`}</div>
                                <div className="mt-0.5 flex items-center gap-1 text-[9px] text-white/30">
                                  <span className="tabular-nums">{clampSec(s.seconds)}s</span>
                                  {s.locked ? <Icon name="lock" size={8} className="text-amber-300/85" /> : null}
                                  <span>·</span>
                                  <span className={st === 'done' ? 'text-emerald-300/75' : st === 'error' ? 'text-rose-300/75' : st === 'waiting' ? 'text-amber-300/85' : st === 'running' || st === 'queued' ? 'text-[#35e6c2]/80' : ''}>
                                    {st === 'done' ? '已完成' : st === 'error' ? '失败' : st === 'running' ? '生成中' : st === 'waiting' ? '等待上一镜' : st === 'queued' ? '排队' : s.prompt.trim() ? '待生成' : '空'}
                                  </span>
                                </div>
                              </div>
                            </div>
                          )
                        })}
                        <button
                          onClick={(e) => { e.stopPropagation(); addShot(ep.id) }}
                          title="在本集末尾添加一个分镜"
                          className="flex h-[104px] w-[58px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/12 text-[9.5px] text-white/30 transition-colors hover:border-[#35e6c2]/45 hover:bg-[#35e6c2]/[0.05] hover:text-[#8ef7dd]"
                        >
                          <Icon name="plus" size={14} />
                          添加
                        </button>
                      </div>
                    </div>
                  )
                })}
                <button
                  onClick={addEpisode}
                  title="新增分集"
                  className="mt-0 flex h-[104px] w-[72px] shrink-0 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-white/12 text-[10px] text-white/30 hover:border-[#8b6cff]/45 hover:bg-[#7c5cff]/[0.06] hover:text-[#c9b8ff]"
                >
                  <Icon name="plus" size={15} />
                  新建分集
                </button>
              </div>
            </div>
            <div className="flex h-7 shrink-0 items-center gap-2 border-t border-white/[0.05] px-3 text-[9.5px] text-white/25">
              <span>时间轴：鼠标滚轮横向滚动分镜</span>
              <span>·</span>
              <span>拖拽分镜可调整顺序或移动到其他分集</span>
              <span>·</span>
              <span>选中分镜后按 Delete / Backspace 可删除（右上角 × 也可删除）</span>
              <span>·</span>
              <span>时间轴按各镜秒数等比显示（{PX_PER_SEC}px / 秒）</span>
              <span className="ml-auto">导入的分镜提示词若含剧情/动作，可直接用「AI 优化」适配 H3 镜头语言</span>
            </div>
          </section>
        </div>
      </div>

      {/* TrumanMap 白模预演台：场景按 shotId 落盘，导出的 MP4 回写为本镜视频参考 */}
      {directorOpen && selectedShot && selectedEp ? (
        <TrumanStage
          projectId={projectId}
          shotId={selectedShot.id}
          shotTitle={selectedShot.title}
          prompt={selectedShot.prompt}
          duration={clampSec(selectedShot.seconds)}
          aspect={doc.aspect}
          fps={24}
          onSaved={(updatedAt) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, trumanUpdatedAt: updatedAt }))}
          onExported={(path) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, previsVideo: path }))}
          onClose={() => setDirectorOpen(false)}
        />
      ) : null}

      {/* 叠层大编辑器：与画布 PromptEditor 的「编辑」按钮逻辑一致（点编辑打开全屏遮罩大文本框，保留 @ 缩略图引用） */}
      {promptOverlay && selectedShot && selectedEp ? (
        <TextOverlay
          title={`编辑提示词 · ${selectedShot.title}`}
          value={selectedShot.prompt}
          candidates={editorCandidates}
          chips={editorChips}
          chipMode="h3"
          onChange={(text) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, prompt: text }))}
          onClose={() => setPromptOverlay(false)}
        />
      ) : null}

      {/* 文本对照：左侧保留/编辑原中文提示词，右侧只读当前 H3 提示词（正文英文、台词默认中文）；可一键把左侧原文恢复为当前提示词再修改 */}
      {compareOpen && selectedShot && selectedEp ? (
        <div className="fixed inset-0 z-[175] flex items-center justify-center bg-black/70 p-5" onMouseDown={() => setCompareOpen(false)}>
          <div className="flex h-[590px] w-[1100px] max-w-[96vw] flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#0f121b] shadow-[0_30px_90px_rgba(0,0,0,.7)]" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-4 py-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#35e6c2]/15 text-[#35e6c2]"><Icon name="list" size={14} /></span>
              <div>
                <div className="text-[13px] font-medium text-white/90">文本对照 · {selectedShot.title}</div>
                <div className="text-[10px] text-white/35">左侧原中文提示词可修改并自动保存；右侧是当前用于提交的 H3 提示词，只读对照。左侧修改不会自动覆盖右侧。</div>
              </div>
              <button onClick={() => setCompareOpen(false)} className="ml-auto flex h-8 w-8 items-center justify-center rounded-lg text-white/45 hover:bg-white/[0.08] hover:text-white" title="关闭"><Icon name="x" size={14} /></button>
            </div>
            <div className="grid min-h-0 flex-1 grid-cols-2 gap-3 p-3">
              <div className="flex min-h-0 flex-col">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-white/50">
                  <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-amber-300/80" />原中文提示词（可编辑）</span>
                  <span className="text-[10px] text-white/25">{(selectedShot.sourcePrompt ?? selectedShot.prompt).length} 字</span>
                </div>
                <textarea
                  value={selectedShot.sourcePrompt ?? selectedShot.prompt}
                  onChange={(e) => updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, sourcePrompt: e.target.value }))}
                  placeholder="AI 优化/扩写前的原中文提示词会保留在这里，可继续修改；也可在这里直接写新的中文草稿"
                  spellCheck={false}
                  className="scroll-area min-h-0 flex-1 resize-none rounded-xl border border-white/10 bg-black/30 p-3 text-[12.5px] leading-[1.7] text-white/75 outline-none placeholder:text-white/20 focus:border-[#35e6c2]/40"
                />
              </div>
              <div className="flex min-h-0 flex-col">
                <div className="mb-1.5 flex items-center justify-between text-[11px] text-white/50">
                  <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-[#35e6c2]/80" />当前 H3 提示词（只读对照）</span>
                  <span className="text-[10px] text-white/25">{selectedShot.prompt.length} 字</span>
                </div>
                <textarea
                  value={selectedShot.prompt}
                  readOnly
                  spellCheck={false}
                  className="scroll-area min-h-0 flex-1 resize-none rounded-xl border border-white/10 bg-black/25 p-3 font-mono text-[11.5px] leading-[1.65] text-white/60 outline-none"
                />
              </div>
            </div>
            <div className="flex h-14 shrink-0 items-center gap-2 border-t border-white/[0.07] px-4">
              <span className="text-[10px] text-white/30">改完左侧原文后，点右侧按钮恢复为当前提示词，再点「AI 优化 / AI 扩写」即可重新生成英文版。</span>
              <div className="ml-auto flex items-center gap-2">
                <button onClick={() => setCompareOpen(false)} className="h-8 rounded-lg px-3 text-[11.5px] text-white/55 hover:bg-white/[0.07] hover:text-white">关闭</button>
                <button
                  onClick={() => {
                    const src = (selectedShot.sourcePrompt ?? selectedShot.prompt).trim()
                    if (!src) {
                      toast('原中文提示词是空的', 'warn')
                      return
                    }
                    updateShot(selectedEp.id, selectedShot.id, (s) => ({ ...s, sourcePrompt: src, prompt: src }))
                    setCompareOpen(false)
                    toast('已把原中文提示词设为当前提示词，可继续修改或重新点 AI 优化/扩写', 'ok')
                  }}
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-[#35e6c2]/30 bg-[#35e6c2]/10 px-3 text-[11.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20"
                >
                  <Icon name="refresh" size={12} /> 用左侧原文替换当前提示词
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {/* 生成日志浮窗：复用画布左下角的 Tela 日志面板（历史 + 实时流） */}
      {logsOpen ? (
        <div className="fixed bottom-3 right-3 z-[130] h-[330px] w-[600px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-white/12 bg-[#0b0e15] shadow-[0_24px_70px_rgba(0,0,0,.65)]">
          <CanvasLogsPanel onClose={() => setLogsOpen(false)} />
        </div>
      ) : null}

      {/* 覆盖分镜确认框：应用内弹层，确认后正常恢复输入焦点 */}
      {pendingImport ? (
        <div className="fixed inset-0 z-[170] flex items-center justify-center bg-black/65 p-6" onMouseDown={() => setPendingImport(null)}>
          <div className="w-[410px] max-w-[92vw] overflow-hidden rounded-2xl border border-white/12 bg-[#12151f] shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex items-center gap-2 border-b border-white/[0.07] px-4 py-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-400/15 text-amber-300"><Icon name="alert" size={14} /></span>
              <span className="text-[13px] font-medium text-white/90">覆盖当前分镜？</span>
            </div>
            <div className="px-4 py-3 text-[12px] leading-relaxed text-white/55">
              即将导入 <b className="text-white/85">{pendingImport.episodes.length}</b> 集 / <b className="text-white/85">{pendingImport.episodes.reduce((a, e) => a + e.shots.length, 0)}</b> 镜，当前工作台里的分集、分镜与提示词会被替换。
              <div className="mt-1 text-[10.5px] text-white/30">已添加的全局素材和生成参数会保留。</div>
            </div>
            <div className="flex justify-end gap-2 border-t border-white/[0.07] px-4 py-3">
              <button onClick={() => setPendingImport(null)} className="h-8 rounded-lg px-3 text-[11.5px] text-white/55 hover:bg-white/[0.07] hover:text-white">取消</button>
              <button onClick={() => applyImportedEpisodes(pendingImport.episodes, pendingImport.title)} className="flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] px-4 text-[12px] font-medium text-[#0b0d12]"><Icon name="check" size={12} /> 覆盖导入</button>
            </div>
          </div>
        </div>
      ) : null}

      {/* @ 素材引用菜单：只列当前分镜可用的已添加素材，插入 <Picture N> / <Audio N> */}
      {mention && mentionPos
        ? createPortal(
            <div
              ref={mentionPopupRef}
              className="fixed z-[160] overflow-hidden overscroll-contain rounded-xl border border-white/12 bg-[#12151f]/98 p-1 shadow-[0_18px_50px_rgba(0,0,0,.6)] backdrop-blur-xl"
              style={{ left: mentionPos.left, top: mentionPos.top, width: Math.max(300, mentionPos.width) }}
              onWheel={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between px-2 py-1 text-[9.5px] text-white/30">
                <span>引用已添加的素材</span>
                <span>↑↓ 选择 · Enter / Tab 插入 · Esc 关闭</span>
              </div>
              {mentionItems.length === 0 ? (
                <div className="px-2.5 py-3 text-[11px] leading-relaxed text-white/35">还没有已添加的素材。先通过左侧「全局参考素材」或本镜「额外参考图」添加图片/音色，再输入 @ 引用。</div>
              ) : filteredMentions.length === 0 ? (
                <div className="px-2.5 py-3 text-[11px] text-white/30">没有匹配「{mention.query}」的已添加素材</div>
              ) : (
                <div className="scroll-area max-h-[230px] overflow-y-auto overscroll-contain pr-0.5">
                  {filteredMentions.map((it, i) => (
                    <button
                      key={it.tag}
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setMention((m) => (m ? { ...m, index: i } : m))}
                      onClick={() => insertMention(it)}
                      className={`flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left ${i === mention.index ? 'bg-gradient-to-r from-[#7c5cff]/30 to-[#35e6c2]/10 text-white' : 'text-white/65 hover:bg-white/[0.05]'}`}
                    >
                      {it.kind !== 'audio' ? (
                        <Thumb path={it.path} size={112} className="h-12 w-12 shrink-0 rounded-lg border border-white/10 bg-black/30 object-cover" />
                      ) : (
                        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-[#35e6c2]/20 bg-gradient-to-br from-[#163231] to-[#10141c] text-[#35e6c2]"><Icon name="audio" size={18} /></span>
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[11.5px]">{it.label}</span>
                        <span className="mt-0.5 block text-[9.5px] text-white/30">{it.kind === 'image' ? `图片素材 · ${it.tag.slice(1, -1)}` : it.kind === 'video' ? '白模预演视频参考' : `音色参考 · ${it.tag.slice(1, -1)}`}</span>
                      </span>
                      <span className="shrink-0 rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[9.5px] tabular-nums text-[#c9b8ff]">{it.tag}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>,
            document.body
          )
        : null}

      {/* 素材选择弹窗：全局图片 / 全局音色 / 本镜额外参考 共用 */}
      {picker ? (
        <div className="fixed inset-0 z-[120] flex items-center justify-center bg-black/65 p-6" onMouseDown={() => setPicker('')}>
          <div className="flex h-[620px] w-[860px] max-w-[95vw] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#11141d] shadow-2xl" onMouseDown={(e) => e.stopPropagation()}>
            <div className="flex shrink-0 items-center gap-2 border-b border-white/[0.07] px-4 py-3">
              <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-gradient-to-br from-[#7c5cff] to-[#35e6c2] text-black"><Icon name={picker === 'globalAudios' ? 'audio' : 'image'} size={14} /></span>
              <div>
                <div className="text-[13px] font-medium text-white/90">
                  {picker === 'globalAudios' ? '添加全局音色参考' : picker === 'globalImages' ? '添加全局图片参考' : '添加本镜额外参考图'}
                </div>
                <div className="text-[10.5px] text-white/35">
                  {pickerTab === 'project'
                    ? '仅显示画布/分镜当前最终版本、手动导入和本工程已引用素材；视频将提取尾帧作为参考图。'
                    : '跨项目共享的全局素材库；在全局页导入会复制到全局库。'}
                </div>
              </div>
              <div className="ml-auto flex items-center gap-1.5">
                <button
                  onClick={pickLocalFiles}
                  disabled={pickerBusy}
                  className="flex h-8 items-center gap-1.5 rounded-lg border border-[#35e6c2]/25 bg-[#35e6c2]/10 px-2.5 text-[11px] text-[#a6f4e2] hover:bg-[#35e6c2]/20 disabled:opacity-45"
                >
                  <Icon name="upload" size={12} /> {pickerTab === 'project' ? '导入到项目' : '导入到全局库'}
                </button>
                <button onClick={() => setPicker('')} disabled={pickerBusy} className="flex h-8 w-8 items-center justify-center rounded-lg text-white/45 hover:bg-white/[0.08] hover:text-white disabled:opacity-40" title="关闭"><Icon name="x" size={14} /></button>
              </div>
            </div>
            <div className="border-b border-white/[0.07] px-4 pt-3">
              <div className="inline-flex rounded-xl border border-white/10 bg-black/25 p-1">
                {([
                  { id: 'global' as const, label: '全局素材', count: pickerItems.filter((it) => it.scope === 'global').length },
                  { id: 'project' as const, label: '项目素材', count: pickerItems.filter((it) => it.scope === 'project').length }
                ]).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setPickerTab(tab.id)}
                    className={`flex h-8 items-center gap-1.5 rounded-lg px-3 text-[11.5px] transition-colors ${pickerTab === tab.id ? 'bg-[#35e6c2]/15 text-[#a6f4e2]' : 'text-white/45 hover:bg-white/[0.06] hover:text-white/75'}`}
                  >
                    {tab.label}
                    <span className={`rounded-full px-1.5 text-[9.5px] ${pickerTab === tab.id ? 'bg-[#35e6c2]/20' : 'bg-white/[0.07]'}`}>{tab.count}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="scroll-area min-h-0 flex-1 overflow-y-auto p-4">
              {pickerLoading ? (
                <div className="flex h-48 items-center justify-center text-[12px] text-white/30">正在读取画布最终版本、分镜成片与素材库…</div>
              ) : visiblePickerItems.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center gap-2 text-[12px] text-white/30">
                  <Icon name={picker === 'globalAudios' ? 'audio' : 'image'} size={24} className="text-white/15" />
                  {pickerTab === 'project'
                    ? `当前项目没有可展示的最终${picker === 'globalAudios' ? '音频' : '图片/视频'}、手动导入或已引用素材`
                    : `全局素材库还没有${picker === 'globalAudios' ? '音频' : '图片/视频'}`}
                  <button onClick={pickLocalFiles} disabled={pickerBusy} className="mt-1 rounded-lg bg-white/[0.07] px-3 py-1.5 text-[11.5px] text-white/70 hover:bg-white/[0.12] hover:text-white disabled:opacity-45">从本地文件导入</button>
                </div>
              ) : (
                <div className="grid grid-cols-4 gap-2.5">
                  {visiblePickerItems.map((it) => {
                    const on = pickerPicked.includes(it.path)
                    const badge = pickerOriginMeta[it.origin]
                    return (
                      <button
                        key={`${it.scope}:${it.path}`}
                        type="button"
                        title={`${it.label}\n${it.path}${it.useTailFrame ? '\n选择后自动提取视频最后一帧' : ''}`}
                        onClick={() => setPickerPicked((list) => (list.includes(it.path) ? list.filter((p) => p !== it.path) : [...list, it.path]))}
                        className={`group relative overflow-hidden rounded-xl border text-left transition-all ${on ? 'border-[#35e6c2]/70 bg-[#35e6c2]/[0.08] shadow-[0_0_0_1px_rgba(53,230,194,.25)]' : 'border-white/[0.07] bg-white/[0.025] hover:border-white/20 hover:bg-white/[0.05]'}`}
                      >
                        <div className="relative aspect-square overflow-hidden bg-black/35">
                          {it.media === 'audio' ? (
                            <div className="flex h-full w-full items-center justify-center bg-gradient-to-br from-[#162a2b] to-[#10141c]"><Icon name="audio" size={28} className="text-[#35e6c2]/70" /></div>
                          ) : (
                            <Thumb path={it.path} size={260} className="h-full w-full object-cover" />
                          )}
                          <span className={`absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md border ${on ? 'border-[#35e6c2] bg-[#35e6c2] text-black' : 'border-white/30 bg-black/45 text-transparent'}`}><Icon name="check" size={11} /></span>
                          <span className={`absolute right-1.5 top-1.5 rounded px-1.5 py-0.5 text-[9px] ${badge.className}`}>{badge.label}</span>
                          {it.media === 'video' ? (
                            <span className="absolute bottom-1.5 left-1.5 flex items-center gap-1 rounded bg-black/65 px-1.5 py-0.5 text-[9px] text-white/80">
                              <Icon name="play" size={9} /> 选尾帧
                            </span>
                          ) : null}
                        </div>
                        <div className="px-2 py-1.5">
                          <div className="truncate text-[10.5px] text-white/70">{it.label}</div>
                          <div className="mt-0.5 truncate text-[9px] text-white/25">{fileName(it.path)}</div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
            <div className="flex h-14 shrink-0 items-center gap-2 border-t border-white/[0.07] px-4">
              <span className="text-[11px] text-white/35">
                {pickerBusy ? '正在提取视频尾帧…' : <>已选 <b className="text-white/75">{pickerPicked.length}</b> 项</>}
              </span>
              <span className="text-[10px] text-white/20">全局图片最多 9 张 · 全局音色最多 16 条 · 本镜额外参考最多 9 张</span>
              <div className="ml-auto flex items-center gap-2">
                <button onClick={() => setPicker('')} disabled={pickerBusy} className="h-8 rounded-lg px-3 text-[11.5px] text-white/50 hover:bg-white/[0.07] hover:text-white disabled:opacity-40">取消</button>
                <button onClick={() => void confirmPicker()} disabled={pickerBusy || !pickerPicked.length} className="flex h-8 items-center gap-1.5 rounded-lg bg-gradient-to-r from-[#7c5cff] to-[#35e6c2] px-4 text-[12px] font-medium text-[#0b0d12] disabled:opacity-35"><Icon name="check" size={12} /> {pickerBusy ? '处理中…' : `添加所选${pickerPicked.length ? `（${pickerPicked.length}）` : ''}`}</button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  )
}

function deriveEpStatus(ep: WbEpisode): WbStatus {
  const sts = ep.shots.map((s) => s.status || 'idle')
  if (sts.some((s) => s === 'running')) return 'running'
  if (sts.some((s) => s === 'queued' || s === 'waiting')) return 'queued'
  if (sts.length && sts.every((s) => s === 'done')) return 'done'
  if (sts.some((s) => s === 'error')) return 'error'
  return 'idle'
}

function reconcileJobs(doc: WbDoc, jobs: Job[]): WbDoc {
  const shotJobs = new Map<string, Job>()
  const epJobs = new Map<string, Job>()
  const shotDone = new Map<string, Job>()
  const epDone = new Map<string, Job>()
  const newer = (a: Job | undefined, b: Job): boolean => !a || (b.createdAt || 0) > (a.createdAt || 0)
  // job.list 按 createdAt 倒序返回；必须明确取“最新一次任务”，不能靠遍历顺序（旧失败任务会把新成功任务覆盖成失败）
  for (const j of jobs) {
    if (!j.nodeId) continue
    if (j.nodeId.startsWith('wb:')) {
      const id = j.nodeId.slice(3)
      if (newer(shotJobs.get(id), j)) shotJobs.set(id, j)
      if (j.status === 'succeeded' && newer(shotDone.get(id), j)) shotDone.set(id, j)
    }
    if (j.nodeId.startsWith('wbep:')) {
      const id = j.nodeId.slice(5)
      if (newer(epJobs.get(id), j)) epJobs.set(id, j)
      if (j.status === 'succeeded' && newer(epDone.get(id), j)) epDone.set(id, j)
    }
  }
  const mapShot = (s: WbShot): WbShot => {
    const j = shotJobs.get(s.id)
    const done = shotDone.get(s.id)
    const knownPath = done?.resultPaths?.[0] || s.resultPath
    const knownElapsed = typeof done?.elapsedSec === 'number' ? done.elapsedSec : s.elapsedSec
    if (!j) return s
    if (j.status === 'succeeded') return { ...s, jobId: j.id, status: 'done', progress: 1, resultPath: j.resultPaths?.[0] || s.resultPath, elapsedSec: typeof j.elapsedSec === 'number' ? j.elapsedSec : s.elapsedSec, error: undefined }
    if (j.status === 'running' || j.status === 'queued') return { ...s, jobId: j.id, status: j.status, progress: j.progress?.value ?? s.progress, elapsedSec: undefined }
    if (j.status === 'failed' || j.status === 'canceled') {
      // 最新重试失败/取消，但已有成功成片：展示成片与成功任务耗时，不把已完成分镜标记成失败
      if (knownPath) return { ...s, jobId: done?.id || s.jobId, status: 'done', progress: 1, resultPath: knownPath, elapsedSec: knownElapsed, error: undefined }
      return { ...s, jobId: j.id, status: 'error', error: j.error || (j.status === 'canceled' ? '已取消' : '生成失败') }
    }
    return s
  }
  return {
    ...doc,
    episodes: doc.episodes.map((ep) => {
      const j = epJobs.get(ep.id)
      let next: WbEpisode = { ...ep, shots: ep.shots.map(mapShot) }
      const done = epDone.get(ep.id)
      if (j) {
        if (j.status === 'succeeded') next = { ...next, jobId: j.id, status: 'done', progress: 1, resultPath: j.resultPaths?.[0] || next.resultPath, error: undefined }
        else if (j.status === 'running' || j.status === 'queued') next = { ...next, jobId: j.id, status: j.status, progress: j.progress?.value ?? next.progress }
        else if (j.status === 'failed' || j.status === 'canceled') {
          if (done?.resultPaths?.[0] || next.resultPath) next = { ...next, jobId: done?.id || next.jobId, status: 'done', progress: 1, resultPath: done?.resultPaths?.[0] || next.resultPath, error: undefined }
          else next = { ...next, jobId: j.id, status: 'error', error: j.error || (j.status === 'canceled' ? '已取消' : '生成失败') }
        }
      }
      return next
    })
  }
}
