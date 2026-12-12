import React, { useEffect, useState } from 'react'
import { Button, Field, Input, Tag } from '../components/ui'
import { useApp } from '../lib/store'
import { IMAGE_MPS, IMAGE_SUBMODES, SAMPLER_OPTIONS, SECONDS, VIDEO_MPS, VIDEO_SUBMODES, samplerBlocked } from '@shared/presets'
import type { TelaQueueSnapshot, TelaRecipe } from '@shared/tela'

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

/** 设置页 · Tela 后端：连接、队列、配方。 */
export function TelaTab(): JSX.Element {
  const config = useApp((s) => s.config)
  const tela = useApp((s) => s.tela)
  const setTelaStatus = useApp((s) => s.setTelaStatus)
  const patchConfig = useApp((s) => s.patchConfig)
  const toast = useApp((s) => s.toast)
  const [url, setUrl] = useState(config?.tela.baseUrl ?? '')
  const [checking, setChecking] = useState(false)
  const [recipes, setRecipes] = useState<TelaRecipe[]>([])
  const [queue, setQueue] = useState<TelaQueueSnapshot | null>(null)
  const [modelsDir, setModelsDir] = useState('')
  const [lifecycle, setLifecycle] = useState<{ root: string | null; running: boolean } | null>(null)
  const [launching, setLaunching] = useState(false)

  useEffect(() => setUrl(config?.tela.baseUrl ?? ''), [config?.tela.baseUrl])
  useEffect(() => {
    if (tela?.modelsDir) setModelsDir(tela.modelsDir)
  }, [tela?.modelsDir])
  useEffect(() => {
    void window.api.tela.lifecycle().then(setLifecycle)
  }, [])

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
      toast(`模型目录已切到 ${s.modelsDir ?? dir}`, 'ok')
      await probe()
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    }
  }

  const launchTela = async (): Promise<void> => {
    setLaunching(true)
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
          <Field label="等待上限（毫秒）">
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
        <div className="mb-3 flex items-center justify-between">
          <div className="text-[12.5px] font-medium">模型目录</div>
          <span className="text-[10.5px] text-white/35">不指定就沿用 Tela 自己的 models_dir</span>
        </div>
        <div className="flex items-end gap-2">
          <Field label="当前模型目录（实际生效）" className="flex-1">
            <Input
              value={modelsDir}
              onChange={(e) => setModelsDir(e.target.value)}
              placeholder="未指定：Tela 默认（tela\studio_config.json 的 models_dir）"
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
                await patchConfig({ tela: { ...t, modelsDir } })
                if (!useApp.getState().tela?.online) {
                  toast('已记住模型目录，启动内置 Tela 服务时写入', 'ok')
                  return
                }
                try {
                  const s = await window.api.tela.saveSettings({ models_dir: modelsDir })
                  setTelaStatus(s)
                  toast('已写入 Tela 配置', 'ok')
                  await probe()
                } catch (e) {
                  toast(e instanceof Error ? e.message : String(e), 'error')
                }
              })()
            }
          >
            保存路径
          </Button>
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
        <Field label="视频子模式">
          <select
            className="h-8 w-full rounded-lg border border-white/8 bg-[#16161b] px-2 text-[12px] text-white/85 outline-none"
            value={g.videoSubmode}
            onChange={(e) => set({ videoSubmode: e.target.value as typeof g.videoSubmode })}
          >
            {VIDEO_SUBMODES.map((s) => (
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
          <Input
            type="number"
            step={0.05}
            value={g.loraStrength}
            onChange={(e) => set({ loraStrength: Number(e.target.value) })}
            className="mono"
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
        </label>
      </div>
      <div className="mt-2 text-[10.5px] leading-relaxed text-white/35">
        Tela 采样配方（lora / sampler / knots / spark / window 等）在节点面板的「采样配方」里选择，选中后覆盖这里的采样项。
      </div>
    </div>
  )
}
