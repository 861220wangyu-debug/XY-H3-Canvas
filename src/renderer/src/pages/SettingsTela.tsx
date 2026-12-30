import React, { useEffect, useState } from 'react'
import { Button, Field, Input, Tag } from '../components/ui'
import { LoraStrengthInput } from '../components/canvas/LoraStrengthInput'
import { useApp } from '../lib/store'
import { IMAGE_MPS, IMAGE_SUBMODES, SAMPLER_OPTIONS, SECONDS, VIDEO_MPS, VIDEO_SUBMODES, samplerBlocked } from '@shared/presets'
import type { TelaQueueSnapshot, TelaRecipe, TelaScan } from '@shared/tela'
import { invalidateScan, loadScan } from '../lib/telaModels'
import { collectHardwareInput, describeHardwareInput } from '@shared/hardwareProfile'

const ENDPOINTS: Array<[string, string]> = [
  ['GET  /api/status', '版本 / GPU / FFmpeg / 队列概览'],
  ['GET  /api/recipes', '采样配方（内置 + 用户保存）'],
  ['POST /api/generate/video', 'standard · multiref · fl2va · inpaint · shots'],
  ['POST /api/generate/image', 'standard · inpaint'],
  ['POST /api/generate/swap', 'ref2va · viggle_swap · viggle_edit'],
  ['GET  /api/queue', 'active + pending 队列快照'],
  ['GET  /api/history/{id}', '单任务结果（result_url 指向 /outputs）'],
  ['POST /api/upload', '参考素材落盘，返回绝对路径']
]

const SELC = 'h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none'

interface PerfDraft {
  gpu: number
  policy: string
  budget: string
  vramGb: number
  ramMode: string
  ramGb: number
  spill: string
  textQuant: string
  /** 预览解码通道：auto / taeh3_12 / taeh3_24 / linear / off（tela v0.5.22+） */
  previewMode: string
  gpuLimit: number
  /** 输出视频编码器 / preset（tela v0.5.24 起可选 NVENC；Studio 仅在引擎上报 video_codec_nvenc 时启用） */
  videoCodec: string
  videoPreset: string
}

/** 设置页 · Tela 后端：连接、队列、配方。 */
export function TelaTab(): JSX.Element {
  const config = useApp((s) => s.config)
  const tela = useApp((s) => s.tela)
  const setTelaStatus = useApp((s) => s.setTelaStatus)
  const patchConfig = useApp((s) => s.patchConfig)
  const toast = useApp((s) => s.toast)
  const hardwareProfile = useApp((s) => s.config?.hardwareProfile)
  const hardwareBusy = useApp((s) => !!s.busy['hardwareRecommend'])
  const applyHardwareRecommendation = useApp((s) => s.applyHardwareRecommendation)
  const hardwareInput = collectHardwareInput(tela)
  const hardwareText = describeHardwareInput(hardwareInput)
  const [url, setUrl] = useState(config?.tela.baseUrl ?? '')
  const [checking, setChecking] = useState(false)
  const [recipes, setRecipes] = useState<TelaRecipe[]>([])
  const [queue, setQueue] = useState<TelaQueueSnapshot | null>(null)
  const [modelsDir, setModelsDir] = useState('')
  /** 附加模型目录（extra_models_dirs）：多目录挂载，来源配置 */
  const [extraDirs, setExtraDirs] = useState<string[]>([])
  const [lifecycle, setLifecycle] = useState<{ root: string | null; running: boolean } | null>(null)
  const [launching, setLaunching] = useState(false)
  const [defaultOutputDir, setDefaultOutputDir] = useState('')
  const [defaultModelsDir, setDefaultModelsDir] = useState('')
  const [outputDraft, setOutputDraft] = useState('')
  /** 引擎性能草稿：来自 /api/status config，改动后一次性 POST /api/settings */
  const [perf, setPerf] = useState<PerfDraft | null>(null)
  const [perfBusy, setPerfBusy] = useState(false)

  const cfgRaw = tela?.config ?? {}
  const cfgKey = JSON.stringify(cfgRaw)
  useEffect(() => {
    const c = cfgRaw as Record<string, unknown>
    if (!Object.keys(c).length) return
    setPerf({
      gpu: Number(c['gpu_device'] ?? 0),
      policy: String(c['vram_policy'] ?? 'auto'),
      budget: String(c['vram_budget_mode'] ?? 'recommended'),
      vramGb: Number(c['vram_budget_custom_gb'] ?? 0),
      ramMode: String(c['ram_budget_mode'] ?? 'auto'),
      ramGb: Number(c['ram_budget_custom_gb'] ?? 0),
      spill: String(c['spill_dir'] ?? ''),
      textQuant: String(c['text_quant'] ?? 'auto'),
      previewMode: String(c['preview_mode'] ?? 'auto'),
      gpuLimit: Number(c['gpu_limit'] ?? 0),
      videoCodec: String(c['video_codec'] ?? 'libx264'),
      videoPreset: String(c['video_preset'] ?? '')
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfgKey])

  useEffect(() => setUrl(config?.tela.baseUrl ?? ''), [config?.tela.baseUrl])
  useEffect(() => {
    if (tela?.modelsDir) setModelsDir(tela.modelsDir)
  }, [tela?.modelsDir])
  useEffect(() => {
    const appExtra = (config?.tela as { extraModelsDirs?: string[] } | undefined)?.extraModelsDirs
    if (Array.isArray(appExtra)) {
      setExtraDirs(appExtra.map((x) => String(x ?? '')).filter(Boolean))
      return
    }
    const raw = (cfgRaw as Record<string, unknown>)['extra_models_dirs']
    if (Array.isArray(raw)) setExtraDirs(raw.map((x) => String(x ?? '')).filter(Boolean))
  }, [config?.tela.extraModelsDirs, cfgKey])
  useEffect(() => {
    void window.api.tela.lifecycle().then(setLifecycle)
    void window.api.system.info().then((info) => {
      setDefaultOutputDir(info.defaultOutputDir)
      setDefaultModelsDir(info.defaultModelsDir)
      setOutputDraft(config?.outputDir ?? '')
    })
    // 仅初始化一次；后续保存由本页事件更新草稿
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    setOutputDraft(config?.outputDir ?? '')
  }, [config?.outputDir])

  const probe = async (): Promise<void> => {
    const s = await window.api.tela.status()
    setTelaStatus(s)
    if (s.online) {
      const [r, q] = await Promise.all([window.api.tela.recipes().catch(() => []), window.api.tela.queue().catch(() => null)])
      // 内容没变就不 setState：否则每 10 秒整页重渲染一次，输入框会顿一下
      setRecipes((prev) => (JSON.stringify(prev) === JSON.stringify(r) ? prev : r))
      setQueue((prev) => (JSON.stringify(prev) === JSON.stringify(q) ? prev : q))
    }
  }

  /** 模型目录/附加目录变动后：清空渲染端缓存 + 强制主进程按新目录重扫，并广播给所有节点下拉 */
  const rescanModels = async (): Promise<TelaScan | null> => {
    invalidateScan()
    return await loadScan(true).catch(() => null)
  }
  const modelSummary = (s: TelaScan | null): string => {
    if (!s) return ''
    const dit = (s.available_dit?.length ?? 0) + (s.fork?.checkpoints?.length ?? 0)
    const loras = (s.available_loras?.length ?? 0) + (s.fork?.loras?.length ?? 0)
    return `底模 ${dit} 个、LoRA ${loras} 个`
  }

  useEffect(() => {
    void probe()
    // 不再每 10 秒主动扫一遍模型目录：只在任务真的开始/结束（或有事件）时刷新一次，其余靠「刷新」按钮
    const off = window.api.tela.on((e) => {
      if (e.type === 'queued' || e.type === 'succeeded' || e.type === 'failed' || e.type === 'canceled') void probe()
    })
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const apply = async (): Promise<void> => {
    if (!config) return
    await patchConfig({ tela: { ...config.tela, baseUrl: url.trim().replace(/\/+$/, '') } })
    setChecking(true)
    await probe()
    setChecking(false)
    if (useApp.getState().tela?.online) toast('Tela 服务连接成功', 'ok')
    else toast('Tela 服务连不上：确认「启动Tela创作中台.bat」已运行', 'error')
  }

  const t = config!.tela
  const set = (patch: Partial<typeof t>): void => void patchConfig({ tela: { ...t, ...patch } })

  // 性能卡片用到的实测值：显卡清单、显存预设、doctor 内存
  const gpus = tela?.env?.gpus ?? []
  const presets = tela?.env?.vram_presets
  const doctor = tela?.env?.doctor
  const ramTotal = Number(doctor?.ram_total_gb ?? 0)
  const ramAvail = Number(doctor?.ram_avail_gb ?? 0)
  const ramMax = ramTotal > 0 ? Math.max(128, Math.round(ramTotal * 2)) : 1024
  const gbText = (v?: number): string => (v ? `（${v}GB）` : '')
  const gpuHint = doctor?.gpu_cc ? `算力 CC ${doctor.gpu_cc}` : undefined
  const vramHint = presets?.vram_total_gb
    ? `总 ${presets.vram_total_gb}GB · 安全线 ${presets.safe_vram_gb ?? '?'}GB`
    : undefined
  const rangeHint = `范围 ${presets?.min_custom_gb ?? '?'} ~ ${presets?.max_custom_gb ?? '?'} GB`
  const ramHint = ramTotal ? `本机 ${ramTotal}GB · 可用 ${ramAvail}GB` : undefined
  const ramNearPhysical =
    !!perf && perf.ramMode === 'custom' && ramTotal > 0 && perf.ramGb >= ramTotal - 1

  const pickModelsDir = async (): Promise<void> => {
    const dir = await window.api.system.pickDirectory()
    if (!dir) return
    await patchConfig({ tela: { ...t, modelsDir: dir } })
    if (!tela?.online) {
      setModelsDir(dir)
      toast('已记住模型目录，启动内置 Tela 服务时写入', 'ok')
      return
    }
    try {
      const s = await window.api.tela.saveSettings({ models_dir: dir })
      setTelaStatus(s)
      setModelsDir(s.modelsDir ?? dir)
      await probe()
      const scan = await rescanModels()
      const empty = !scan || ((scan.available_dit?.length ?? 0) + (scan.fork?.checkpoints?.length ?? 0) === 0 && (scan.available_loras?.length ?? 0) + (scan.fork?.loras?.length ?? 0) === 0)
      toast(
        empty
          ? `模型目录已切到 ${s.modelsDir ?? dir}，但没扫到模型文件；请确认目录下有 diffusion_models / loras / vae / text_encoders`
          : `模型目录已切到 ${s.modelsDir ?? dir}，已识别 ${modelSummary(scan)}`,
        empty ? 'warn' : 'ok'
      )
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const effectiveOutputDir = outputDraft.trim() || defaultOutputDir

  const saveOutputDir = async (next?: string): Promise<void> => {
    if (!config) return
    const dir = (next ?? outputDraft).trim()
    try {
      await patchConfig({ outputDir: dir })
      setOutputDraft(dir)
      toast(
        dir
          ? '输出目录已保存：画布新生成/导入的项目素材立即写入该目录；重启 Tela 后原始产物目录完成切换'
          : '已留空并恢复为默认 outputs 目录，画布新素材将写入默认路径',
        'ok'
      )
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const pickOutputDir = async (): Promise<void> => {
    const dir = await window.api.system.pickDirectory()
    if (!dir) return
    await saveOutputDir(dir)
  }

  const openOutputDir = async (): Promise<void> => {
    await saveOutputDir(outputDraft)
    if (effectiveOutputDir) await window.api.system.open(effectiveOutputDir)
  }

  /**
   * 引擎性能与显存调度：字段和后端 SettingsReq 一一对应。
   * custom 档位提交前先按 doctor 实测范围在本地拦一遍，避免后端 400 把整次保存打回。
   */
  const savePerf = async (): Promise<void> => {
    if (!perf) return
    const p = tela?.env?.vram_presets
    if (perf.budget === 'custom') {
      const min = Number(p?.min_custom_gb ?? 0)
      const max = Number(p?.max_custom_gb ?? 0)
      if (!perf.vramGb) {
        toast('手动显存预算要填具体 GB 数', 'warn')
        return
      }
      if ((min > 0 && perf.vramGb < min) || (max > 0 && perf.vramGb > max)) {
        toast(`手动显存预算要在 ${min || '?'} ~ ${max || '?'} GB 之间`, 'warn')
        return
      }
    }
    if (perf.ramMode === 'custom') {
      const tot = Number(tela?.env?.doctor?.ram_total_gb ?? 0)
      const max = tot > 0 ? Math.max(128, Math.round(tot * 2)) : 1024
      if (perf.ramGb < 4 || perf.ramGb > max) {
        toast(`手动系统内存上限要在 4 ~ ${max} GB 之间`, 'warn')
        return
      }
    }
    setPerfBusy(true)
    try {
      const s = await window.api.tela.saveSettings({
        gpu_device: perf.gpu,
        vram_policy: perf.policy as 'auto' | 'quality' | 'speed' | 'low_vram',
        vram_budget_mode: perf.budget as 'recommended' | 'low' | 'high' | 'custom' | 'unlimited',
        vram_budget_custom_gb: perf.vramGb,
        ram_budget_mode: perf.ramMode as 'auto' | 'custom',
        ram_budget_custom_gb: perf.ramGb,
        spill_dir: perf.spill.trim(),
        text_quant: perf.textQuant as 'auto' | 'w4a8' | 'w4a16' | 'int4' | 'nvfp4a8' | 'nvfp4' | 'int8',
        preview_mode: perf.previewMode as 'auto' | 'taeh3_12' | 'taeh3_24' | 'linear' | 'off',
        gpu_limit: perf.gpuLimit,
        video_codec: perf.videoCodec as 'libx264' | 'auto' | 'h264_nvenc',
        video_preset: perf.videoPreset
      })
      setTelaStatus(s)
      toast('引擎性能设置已写入 Tela', 'ok')
      await probe()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setPerfBusy(false)
    }
  }

  const launchTela = async (): Promise<void> => {
    try {
      const r = await window.api.tela.launch()
      toast(r.message, r.ok ? 'ok' : 'error')
      await probe()
      setLifecycle(await window.api.tela.lifecycle())
    } finally {
      setLaunching(false)
    }
  }

  return (
    <div className="max-w-[900px] space-y-4">
      <div>
        <div className="text-[14px] font-semibold">Tela 后端</div>
        <div className="mt-0.5 text-[11.5px] text-muted">
          画布的生成模型与工作流都走本地 Tela 服务（FastAPI，默认 17860，端口占用会自动顺延）。画布只传「语义档位」，CLI 参数、模型加载、队列由 Tela 负责。
        </div>
      </div>

      <div className="card p-4">
        <div className="flex items-end gap-2">
          <Field label="服务地址" className="flex-1" hint="run_tela.py 启动后控制台会打印实际端口">
            <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="http://127.0.0.1:17860" className="mono" />
          </Field>
          <Button variant="primary" loading={checking} onClick={() => void apply()}>
            连接并保存
          </Button>
          <Button icon="refresh" onClick={() => void probe()}>
            刷新
          </Button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Tag tone={tela?.online ? 'ok' : 'err'}>{tela?.online ? '在线' : '离线'}</Tag>
          {tela?.version && <Tag>v{tela.version}</Tag>}
          {tela?.detail && <Tag tone="info">{tela.detail}</Tag>}
          {tela?.queue && (
            <Tag>
              队列 {tela.queue.pending} 待处理{tela.queue.active ? ` · 正在跑 ${tela.queue.active}` : ''}
            </Tag>
          )}
          {tela?.error && <span className="max-w-[520px] truncate text-[10.5px] text-rose-300/80">{tela.error}</span>}
        </div>
        <div className="mt-3 grid grid-cols-3 gap-3">
          <Field label="轮询间隔（毫秒）">
            <Input type="number" value={t.pollMs} onChange={(e) => set({ pollMs: Number(e.target.value) })} className="mono" />
          </Field>
          <Field label="后端失联上限（毫秒）" hint="仅用于连续联系不上 Tela 时；排队与正常渲染不设总时长上限">
            <Input type="number" value={t.timeoutMs} onChange={(e) => set({ timeoutMs: Number(e.target.value) })} className="mono" />
          </Field>
          <Field label="参考素材">
            <label className="flex h-8 items-center gap-2 text-[11.5px] text-white/60">
              <input
                type="checkbox"
                checked={t.autoUploadRefs}
                onChange={(e) => set({ autoUploadRefs: e.target.checked })}
              />
              提交前先 /api/upload 换绝对路径
            </label>
          </Field>
        </div>
        <div className="mt-2 text-[11.5px] text-white/55">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={!!t.launchOnStart}
              onChange={(e) => set({ launchOnStart: e.target.checked })}
            />
            启动画布时自动拉起内置 Tela 服务（不勾就自己开「启动Tela创作中台.bat」）
          </label>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="text-[12.5px] font-medium">硬件推荐配置</div>
          <span className="text-[10.5px] text-white/35">首次启动自动应用一次，之后不再自动改动</span>
        </div>
        <div className="flex items-end justify-between gap-4">
          <div className="min-w-0 text-[11.5px] leading-relaxed text-white/55">
            <div>
              当前检测：
              <span className="text-white/80">{hardwareText}</span>
            </div>
            <div className="mt-1 text-[10.5px] text-white/35">
              {hardwareProfile
                ? `上次应用：${new Date(hardwareProfile.appliedAt).toLocaleString('zh-CN', { hour12: false })} · ${hardwareProfile.summary}`
                : '尚未应用推荐配置；点击右侧按钮会按当前显卡/内存写入引擎设置、画布默认值与专家参数缺省值'}
            </div>
          </div>
          <Button variant="primary" loading={hardwareBusy} onClick={() => void applyHardwareRecommendation({ source: 'manual' })}>
            一键应用推荐配置
          </Button>
        </div>
        <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
          推荐值按显存分档：12GB 档默认 2MP / 5 秒、DiT int8、注意力 int8、VAE 解码 int8:bf16、Spark 开、Step Cache / Spectral 关、NVENC p4；已有节点里手动改过的参数不会被覆盖。
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">生成资产目录</div>
          <span className="text-[10.5px] text-white/35">默认跟随画布解压目录，不占用 C 盘用户目录</span>
        </div>
        <div className="flex items-end gap-2">
          <Field label="输出目录（留空 = 画布目录\outputs）" className="flex-1">
            <Input
              value={outputDraft}
              onChange={(e) => setOutputDraft(e.target.value)}
              placeholder={defaultOutputDir || '画布目录\\outputs'}
              className="mono !text-[11px]"
            />
          </Field>
          <Button icon="folder" onClick={() => void pickOutputDir()}>
            选择目录
          </Button>
          <Button variant="ghost" onClick={() => void saveOutputDir()}>
            保存路径
          </Button>
          <Button variant="ghost" onClick={() => void openOutputDir()}>
            打开
          </Button>
        </div>
        <div className="mt-2 space-y-1 text-[11px] leading-5 text-white/45">
          <div>
            画布归档的图片、视频、音频和项目素材会写入该目录；Tela 原始产物在重启 Tela 后也会指向同一输出根目录。
          </div>
          <div>默认路径：{defaultOutputDir || '画布目录\\outputs'}（留空即使用默认路径）</div>
          <div>当前生效目录：{effectiveOutputDir || '未知'}；项目素材目录：{effectiveOutputDir || '默认目录'}\canvas\projects\&lt;项目名&gt;\assets</div>
          <div>自定义路径立即对画布新生成/导入的项目素材和全局素材库生效；已有资产按原绝对路径继续读取，不会失效。</div>
        </div>
        <div className="mt-3 rounded-lg border border-white/8 bg-white/[0.02] p-3">
          <label className="flex items-center gap-2 text-[11.5px] text-white/70">
            <input
              type="checkbox"
              checked={!!config?.syncLocalAssets}
              onChange={(e) => void patchConfig({ syncLocalAssets: e.target.checked })}
            />
            同步管理本地资产
          </label>
          <div className="mt-1 text-[10.5px] leading-4 text-white/35">
            勾选后，删除资产库的资产会同时删除对应的本地文件；不勾选时只移除资产库记录，保留本地文件。
          </div>
        </div>
        <div className="mt-2 rounded-lg border border-white/8 bg-white/[0.02] p-3">
          <label className="flex items-center gap-2 text-[11.5px] text-white/70">
            <input
              type="checkbox"
              checked={config?.autoCleanMissingAssets !== false}
              onChange={(e) => void patchConfig({ autoCleanMissingAssets: e.target.checked })}
            />
            原始文件不存在时自动清理资产库残留
          </label>
          <div className="mt-1 text-[10.5px] leading-4 text-white/35">
            勾选后，识别到资产原始文件已被删除，会自动移除项目资产库/全局素材库里的失效记录；不会删除或改动画布节点、连线与多分镜流程，只在节点和工作台提示“资产已删除，需要替换或重新生成”。
          </div>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">H3 引擎高级调度</div>
          <span className="text-[10.5px] text-white/35">画布图片 / 视频任务统一追加，下一次生成生效</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="QKV 分块（留空 = 自动）" hint="可选 off，或正整数如 2048；数值越小通常越省显存">
            <Input
              value={t.engineQkvChunk ?? ''}
              onChange={(e) => set({ engineQkvChunk: e.target.value })}
              placeholder="自动 / off / 2048"
              className="mono"
            />
          </Field>
          <Field label="编解码器预加载" hint="仅在编码库预加载异常时手动改为 off">
            <select
              className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
              value={t.enginePreloadCodecs ?? ''}
              onChange={(e) => set({ enginePreloadCodecs: e.target.value as '' | 'on' | 'off' })}
            >
              <option value="">自动</option>
              <option value="off">off（省资源）</option>
              <option value="on">on</option>
            </select>
          </Field>
        </div>
        <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
          GPU 限流、显存预算、主机内存预算和磁盘溢出目录由下方「引擎性能」统一写入 Tela；节点和多分镜工厂不再单独覆盖。旧工程中保存的节点级调度值不会再下发。
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">模型目录</div>
          <span className="text-[10.5px] text-white/35">留空默认读取应用目录下的 models；手动指定后以手动目录为准</span>
        </div>
        <div className="flex items-end gap-2">
          <Field label="当前模型目录（实际生效）" className="flex-1">
            <Input
              value={modelsDir}
              onChange={(e) => setModelsDir(e.target.value)}
              placeholder={defaultModelsDir || '画布目录\\models（留空使用默认）'}
              className="mono !text-[11px]"
            />
          </Field>
          <Button icon="folder" onClick={() => void pickModelsDir()}>
            选择目录
          </Button>
          <Button
            variant="ghost"
            onClick={() =>
              void (async () => {
                const dir = modelsDir.trim()
                await patchConfig({ tela: { ...t, modelsDir: dir } })
                if (!useApp.getState().tela?.online) {
                  toast(dir ? '已记住模型目录，启动内置 Tela 服务时写入' : '已清空手动指定，将使用默认模型目录', 'ok')
                  if (!dir && defaultModelsDir) setModelsDir(defaultModelsDir)
                  return
                }
                try {
                  const s = await window.api.tela.saveSettings({ models_dir: dir })
                  setTelaStatus(s)
                  setModelsDir(s.modelsDir ?? (dir || defaultModelsDir))
                  await probe()
                  const scan = await rescanModels()
                  const empty = !scan || ((scan.available_dit?.length ?? 0) + (scan.fork?.checkpoints?.length ?? 0) === 0 && (scan.available_loras?.length ?? 0) + (scan.fork?.loras?.length ?? 0) === 0)
                  toast(
                    empty
                      ? dir
                        ? `模型目录已切到 ${s.modelsDir ?? dir}，但没扫到模型文件；请确认目录下有 diffusion_models / loras / vae / text_encoders`
                        : '已恢复默认模型目录，但默认目录下还没扫到模型文件'
                      : `${dir ? `模型目录已切到 ${s.modelsDir ?? dir}` : '已恢复默认模型目录'}，已识别 ${modelSummary(scan)}`,
                    empty ? 'warn' : 'ok'
                  )
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), 'error')
                }
              })()
            }
          >
            保存路径
          </Button>
        </div>
        <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
          默认路径：<span className="mono text-white/55">{defaultModelsDir || '画布目录\\models'}</span>；清空后保存即可恢复默认。
        </div>
        <div className="mt-3 rounded-lg border border-white/8 bg-white/[0.02] p-2.5">
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-[11.5px] text-white/70">附加模型目录</span>
            <span className="text-[10px] text-white/30">额外挂载，已有的 ComfyUI 权重可直接复用</span>
            <button
              className="ml-auto rounded-md bg-white/8 px-2 py-0.5 text-[10.5px] text-white/75 hover:bg-white/14"
              onClick={() => setExtraDirs((d) => [...d, ''])}
            >
              + 添加
            </button>
          </div>
          {extraDirs.length === 0 && <div className="text-[10.5px] text-white/30">未挂载附加目录</div>}
          {extraDirs.map((d, i) => (
            <div key={i} className="mb-1 flex items-center gap-1.5">
              <Input
                value={d}
                onChange={(e) => setExtraDirs((prev) => prev.map((x, k) => (k === i ? e.target.value : x)))}
                placeholder="D:\ComfyUI\models"
                className="mono !text-[11px]"
              />
              <Button
                variant="ghost"
                onClick={() =>
                  void (async () => {
                    const dir = await window.api.system.pickDirectory()
                    if (dir) setExtraDirs((prev) => prev.map((x, k) => (k === i ? dir : x)))
                  })()
                }
              >
                选择
              </Button>
              <button
                className="rounded px-1.5 py-0.5 text-[10.5px] text-white/40 hover:bg-rose-500/15 hover:text-rose-200"
                onClick={() => setExtraDirs((prev) => prev.filter((_, k) => k !== i))}
              >
                移除
              </button>
            </div>
          ))}
          <div className="mt-1 flex items-center gap-2">
            <Button
              variant="ghost"
              onClick={() =>
                void (async () => {
                  const dirs = extraDirs.map((x) => x.trim()).filter(Boolean)
                  try {
                    await patchConfig({ tela: { ...t, extraModelsDirs: dirs } })
                    const s = await window.api.tela.saveSettings({ extra_models_dirs: dirs })
                    setTelaStatus(s)
                    setExtraDirs(dirs)
                    await probe()
                    const scan = await rescanModels()
                    toast(
                      `${dirs.length ? '附加模型目录已生效，引擎会自动映射读取（不复制权重）' : '已清空附加模型目录'}${scan ? `；当前共识别 ${modelSummary(scan)}` : ''}`,
                      'ok'
                    )
                  } catch (e) {
                    toast(e instanceof Error ? e.message : String(e), 'error')
                  }
                })()
              }
            >
              保存附加目录
            </Button>
            <span className="text-[10px] leading-tight text-white/28">
              只影响引擎扫描范围，不改主模型目录；多个目录按列表顺序生效。Tela 引擎、fork 引擎与画布都会读取；权重保留原位置，运行任务时在用户数据目录自动建只读链接映射（不复制文件）。跨盘目录若无法建链接，请把权重放在与主模型目录同一磁盘。
            </span>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="primary" loading={launching} onClick={() => void launchTela()}>
            启动内置 Tela 服务
          </Button>
                    <span className="text-[10.5px] text-white/40">
            {lifecycle?.root ? `内置运行时：${lifecycle.root}` : '未找到内置 tela\\run_tela.py'}
          </span>
        </div>
        <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
          目录里需要有 diffusion_models / text_encoders / vae / loras 子目录；Tela 会在缺目录时自动补建。模型文件仍按 Tela 的模型管家规则加载，本应用不复制模型。
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">引擎性能 · 显存与内存调度</div>
          <span className="text-[10.5px] text-white/35">写入 Tela 全局配置，下一次生成生效</span>
        </div>
        {!perf ? (
          <div className="rounded-lg border border-dashed border-white/8 px-3 py-6 text-center text-[11.5px] text-white/30">
            连上 Tela 服务后才能读到当前配置
          </div>
        ) : (
          <>
            <div className="grid grid-cols-3 gap-3">
              <Field label="运行显卡" hint={gpuHint}>
                <select
                  className={SELC}
                  value={perf.gpu}
                  onChange={(e) => setPerf({ ...perf, gpu: Number(e.target.value) })}
                >
                  {(gpus.length ? gpus : [{ index: 0, name: '显卡 0' }]).map((g) => (
                    <option key={g.index} value={g.index}>
                      {`${g.name}${g.vram_total_gb ? ` · ${g.vram_total_gb}G` : ''}`}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="默认显存调度策略" hint="画质优先：24G+ 启用 FP16 VAE 与 Dense；极速优先：开 Spark 稀疏加速">
                <select className={SELC} value={perf.policy} onChange={(e) => setPerf({ ...perf, policy: e.target.value })}>
                  <option value="auto">auto 自动按显卡容积（推荐）</option>
                  <option value="speed">speed 极速优先（Spark 加速）</option>
                  <option value="quality">quality 画质优先（FP16 VAE）</option>
                  <option value="low_vram">low_vram 低显存极限保护</option>
                </select>
              </Field>
              <Field label="GPU 算力温控上限">
                <select
                  className={SELC}
                  value={perf.gpuLimit}
                  onChange={(e) => setPerf({ ...perf, gpuLimit: Number(e.target.value) })}
                >
                  <option value={0}>0 关闭（100% 满速）</option>
                  <option value={90}>90% 轻微降噪省电</option>
                  <option value={80}>80% 安静低发热</option>
                  <option value={70}>70% 长跑护卡</option>
                  <option value={60}>60% 夜间低功耗</option>
                </select>
              </Field>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="显存流式安全线" hint={vramHint}>
                <select className={SELC} value={perf.budget} onChange={(e) => setPerf({ ...perf, budget: e.target.value })}>
                  <option value="low">{`low 最低保守·后台多开最稳${gbText(presets?.low_gb)}`}</option>
                  <option value="recommended">{`recommended 推荐安全·默认防撞共享${gbText(presets?.recommended_gb)}`}</option>
                  <option value="high">{`high 最高激进·清后台冲极速${gbText(presets?.high_gb)}`}</option>
                  <option value="custom">custom 手动自定义·精准微调上限</option>
                  <option value="unlimited">unlimited 不设上限·仅受物理显存约束（tela v0.5.23+）</option>
                </select>
              </Field>
              <Field label="手动预算（GB）" hint={perf.budget === 'custom' ? rangeHint : 'custom 档位才生效'}>
                <Input
                  type="number"
                  step={0.5}
                  value={perf.vramGb}
                  disabled={perf.budget !== 'custom'}
                  onChange={(e) => setPerf({ ...perf, vramGb: Number(e.target.value) })}
                  className="mono"
                />
              </Field>
              <Field label="系统内存上限" hint={ramHint}>
                <select className={SELC} value={perf.ramMode} onChange={(e) => setPerf({ ...perf, ramMode: e.target.value })}>
                  <option value="auto">auto 自动自适应系统内存</option>
                  <option value="custom">custom 手动限制系统内存</option>
                </select>
              </Field>
            </div>

            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="手动内存上限（GB）" hint={perf.ramMode === 'custom' ? `4 ~ ${ramMax} GB` : 'custom 档位才生效'}>
                <Input
                  type="number"
                  step={1}
                  value={perf.ramGb}
                  disabled={perf.ramMode !== 'custom'}
                  onChange={(e) => setPerf({ ...perf, ramGb: Number(e.target.value) })}
                  className="mono"
                />
              </Field>
              <div className="col-span-2 flex items-end gap-2">
                <Field
                  label="NVMe 溢出目录"
                  hint="显存/内存不够时的流式落盘位置，留空用系统临时目录"
                  className="flex-1"
                >
                  <Input
                    value={perf.spill}
                    onChange={(e) => setPerf({ ...perf, spill: e.target.value })}
                    placeholder="留空 = 系统临时目录"
                    className="mono !text-[11px]"
                  />
                </Field>
                <Button
                  icon="folder"
                  onClick={() =>
                    void window.api.system.pickDirectory().then((dir) => {
                      if (dir) setPerf({ ...perf, spill: dir })
                    })
                  }
                >
                  选择目录
                </Button>
              </div>
            </div>

            {ramNearPhysical && (
              <div className="mt-2 text-[10.5px] leading-relaxed text-amber-300/90">
                手动内存上限已接近物理内存总量，Tela 解码阶段可能因系统预留不足而中止；16GB 机型建议切回 auto，并把溢出目录放在剩余空间充足的 SSD。
              </div>
            )}

            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="Qwen3-VL 文本编码精度" hint="通用选 w4a8；50 系可用 nvfp4 系" className="col-span-2">
                <select
                  className={SELC}
                  value={perf.textQuant}
                  onChange={(e) => setPerf({ ...perf, textQuant: e.target.value })}
                >
                  <option value="auto">auto（自动识别 NVFP4 / W4A8 / INT8）</option>
                  <option value="w4a8">w4a8（14.7G 预置 INT4 编码器 · 通用首选）</option>
                  <option value="w4a16">w4a16（27G INT8 现场压成 W4A16 · 不额外下载）</option>
                  <option value="int4">int4（要求 14.7G 预置编码器，缺失会被预检拦下）</option>
                  <option value="nvfp4a8">nvfp4a8（RTX 50 系 极速编码）</option>
                  <option value="nvfp4">nvfp4（50 系 / 30·40 系需引擎 v0.5.11+）</option>
                  <option value="int8">int8（全精度 ConvRot）</option>
                </select>
              </Field>
              <div className="flex items-end">
                <Button variant="primary" loading={perfBusy} onClick={() => void savePerf()}>
                  保存引擎设置
                </Button>
              </div>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field
                label="实时预览解码"
                hint="装了就 12fps 神经预览；未装自动回落 linear（普通关键帧预览）"
                className="col-span-2"
              >
                <select
                  className={SELC}
                  value={perf.previewMode}
                  onChange={(e) => setPerf({ ...perf, previewMode: e.target.value })}
                >
                  <option value="auto">auto（检测到 TAEH3 就用 12fps，未装回落 linear）</option>
                  <option value="taeh3_12">taeh3_12（12fps 神经预览）</option>
                  <option value="taeh3_24">taeh3_24（24fps 神经预览 · 更吃显存）</option>
                  <option value="linear">linear（普通关键帧插值预览）</option>
                  <option value="off">off（关闭预览，只等成片）</option>
                </select>
              </Field>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="输出视频编码" hint="libx264 兼容性最好；h264_nvenc 走 N 卡硬编（更快，需引擎上报 video_codec_nvenc；tela v0.5.24+）" className="col-span-2">
                <select className={SELC} value={perf.videoCodec} onChange={(e) => setPerf({ ...perf, videoCodec: e.target.value })}>
                  <option value="libx264">libx264（默认 · CPU 编码 · 兼容性最好）</option>
                  <option value="auto" disabled={tela?.caps?.video_codec_nvenc === false}>auto（引擎自动选择 · 需 v0.5.24+ 硬编能力）</option>
                  <option value="h264_nvenc" disabled={tela?.caps?.video_codec_nvenc === false}>h264_nvenc（NVIDIA 硬编码 · 更快 · tela v0.5.24+）</option>
                </select>
              </Field>
              <div />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-3">
              <Field label="输出视频 preset" hint="libx264 用 ultrafast…placebo；NVENC 用 p1…p7；默认=引擎默认" className="col-span-2">
                <select className={SELC} value={perf.videoPreset} onChange={(e) => setPerf({ ...perf, videoPreset: e.target.value })}>
                  <option value="">默认（引擎默认）</option>
                  <optgroup label="libx264">
                    {['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium', 'slow', 'slower', 'veryslow', 'placebo'].map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </optgroup>
                  <optgroup label="NVENC">
                    {['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7'].map((v) => (
                      <option key={v} value={v}>{v}</option>
                    ))}
                  </optgroup>
                </select>
              </Field>
              <div />
            </div>
            <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
              显存/内存档位由 Tela 的 doctor 实测值算出；改了显卡或安全线后，正在跑的任务不会中断，下一单才用新预算。
            </div>
          </>
        )}
      </div>

      <div className="card p-4">
        <div className="mb-2 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">采样配方（Tela /api/recipes）</div>
          <span className="text-[10.5px] text-white/35">{recipes.length} 个</span>
        </div>
        <div className="max-h-[220px] space-y-1 overflow-auto">
          {recipes.map((r) => (
            <div key={r.id} className="flex items-center gap-2 rounded-lg bg-white/[0.03] px-2.5 py-1.5">
              <span className="truncate text-[11.5px] text-white/80">{r.name}</span>
              {r.badge && <Tag tone={r.builtin ? 'info' : 'ok'}>{r.badge}</Tag>}
              <span className="ml-auto shrink-0 truncate text-[10.5px] text-white/30">
                {Object.entries(r.params ?? {})
                  .filter(([, v]) => v !== '' && v !== null && v !== undefined)
                  .slice(0, 5)
                  .map(([k, v]) => `${k}=${String(v)}`)
                  .join(' · ')}
              </span>
            </div>
          ))}
          {recipes.length === 0 && (
            <div className="rounded-lg border border-dashed border-white/8 px-3 py-6 text-center text-[11.5px] text-white/30">
              没有配方：Tela 服务未连接，或还没在 Tela 工作台保存过配方
            </div>
          )}
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 text-[12.5px] font-medium">当前队列</div>
        <div className="space-y-1 text-[11.5px] text-white/60">
          <div>正在生成：{queue?.active?.title || '空闲'}</div>
          <div>排队中：{queue?.pending_count ?? 0} 个{queue?.paused ? '（队列已暂停）' : ''}</div>
        </div>
      </div>

      <div className="card p-4">
        <div className="mb-2 text-[12.5px] font-medium">画布会调用的接口</div>
        <div className="space-y-1">
          {ENDPOINTS.map(([p, d]) => (
            <div key={p} className="flex items-center gap-3 text-[11px]">
              <span className="mono w-[240px] shrink-0 text-white/70">{p}</span>
              <span className="text-white/40">{d}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

/** 设置页 · 生成默认值里的 Tela 区块（节点级参数未设时用它兜底）。 */
export function TelaDefaults(): JSX.Element {
  const config = useApp((s) => s.config)
  const patchConfig = useApp((s) => s.patchConfig)
  const telaCaps = useApp((s) => s.tela?.caps)
  if (!config) return <></>
  const g = config.gen
  const set = (patch: Partial<typeof g>): void => void patchConfig({ gen: { ...g, ...patch } })

  return (
    <div className="card p-4">
      <div className="mb-3 flex items-center justify-between">
        <div className="text-[12.5px] font-medium">Tela 生成默认值</div>
        <Tag tone="ok">当前通道：Tela 本地引擎</Tag>
      </div>
      <div className="grid grid-cols-3 gap-3">
        <Field label="视频子模式" hint="配音 / 续写要指定底片，只能按节点选，不做全局默认">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.videoSubmode}
            onChange={(e) => set({ videoSubmode: e.target.value as typeof g.videoSubmode })}
          >
            {VIDEO_SUBMODES.filter((s) => s.id !== 'dub' && s.id !== 'extend').map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="图片子模式">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.imageSubmode}
            onChange={(e) => set({ imageSubmode: e.target.value as typeof g.imageSubmode })}
          >
            {IMAGE_SUBMODES.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="画幅">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.aspect}
            onChange={(e) => set({ aspect: e.target.value })}
          >
            {['16:9', '9:16', '1:1', '4:3', '3:4', '21:9', 'auto'].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="像素档">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.mp}
            onChange={(e) => set({ mp: e.target.value })}
          >
            {[...new Set([...VIDEO_MPS, ...IMAGE_MPS])].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        <Field label="默认时长（秒）">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={String(g.seconds)}
            onChange={(e) => set({ seconds: Number(e.target.value) })}
          >
            {SECONDS.map((v) => (
              <option key={v} value={v}>
                {v}s
              </option>
            ))}
          </select>
        </Field>
        <Field label="采样器" hint="与 Tela 后端 VALID_SAMPLERS 一致；标「引擎 x.x+」的项当前引擎能力位不支持">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.sampler}
            onChange={(e) => set({ sampler: e.target.value })}
          >
            {SAMPLER_OPTIONS.map((o) => {
              const blocked = samplerBlocked(o, telaCaps)
              return (
                <option key={o.id} value={o.id} disabled={blocked} title={o.hint}>
                  {o.label}
                  {blocked ? `（引擎 ${o.minVer}+）` : ''}
                </option>
              )
            })}
          </select>
        </Field>
        <Field label="步数（0 = 交给 Tela 判定）">
          <Input type="number" value={g.steps} onChange={(e) => set({ steps: Number(e.target.value) })} className="mono" />
        </Field>
        <Field label="CFG">
          <Input type="number" step={0.1} value={g.cfg} onChange={(e) => set({ cfg: Number(e.target.value) })} className="mono" />
        </Field>
        <Field label="LoRA 文件名（可空）" hint="例如 pika_h3_flex_ref2va_v1_bf16.safetensors">
          <Input value={g.lora} onChange={(e) => set({ lora: e.target.value })} className="mono !text-[11px]" />
        </Field>
        <Field label="LoRA 强度">
          <LoraStrengthInput
            value={g.loraStrength}
            onChange={(v) => set({ loraStrength: v })}
            className="input mono"
          />
        </Field>
        <Field label="默认种子（-1 随机）">
          <Input type="number" value={g.seed} onChange={(e) => set({ seed: Number(e.target.value) })} className="mono" />
        </Field>
        <Field label="批量张数">
          <Input
            type="number"
            min={1}
            max={10}
            value={g.batchCount}
            onChange={(e) => set({ batchCount: Number(e.target.value) })}
            className="mono"
          />
        </Field>
        <Field label="批量种子模式">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.batchSeedMode}
            onChange={(e) => set({ batchSeedMode: e.target.value as typeof g.batchSeedMode })}
          >
            <option value="random">random（独立随机）</option>
            <option value="increment">increment（递增）</option>
            <option value="same">same（同一 seed）</option>
          </select>
        </Field>
      </div>
      <div className="mt-3">
        <Field label="默认负向提示词">
          <Input value={g.negative} onChange={(e) => set({ negative: e.target.value })} placeholder="可留空" />
        </Field>
      </div>
      <div className="mt-3 flex items-center gap-2 text-[11.5px] text-white/60">
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={!!g.expertMode}
            onChange={(e) => set({ expertMode: e.target.checked })}
          />
          专家模式：节点面板暴露主模型 / LoRA / 文本编码器 / 量化 / Sigma / Spark / Cache / 长视频窗口
          <span className="text-white/35">（与节点面板顶部的「新手 / 专家」开关是同一个状态）</span>
        </label>
      </div>
      <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
        Tela 采样配方（lora / sampler / knots / spark / window 等）在节点面板的「采样配方」里选择，选中后覆盖这里的采样项。
      </div>
    </div>
  )
}
