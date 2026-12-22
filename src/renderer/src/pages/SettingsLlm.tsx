import React, { useEffect, useState } from 'react'
import { Button, Field, Input, Tag } from '../components/ui'
import { useApp } from '../lib/store'
import type { LlmConfig } from '@shared/types'

/** 设置页 · 模型 API：画布自带 LLM（提示词优化 / 呼吸球 Agent 共用） */
export function LlmTab(): JSX.Element {
  const config = useApp((s) => s.config)
  const patchConfig = useApp((s) => s.patchConfig)
  const toast = useApp((s) => s.toast)
  const [draft, setDraft] = useState<LlmConfig | null>(config?.llm ?? null)
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState<'save' | 'models' | 'test' | null>(null)
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    if (config && !draft) setDraft(config.llm)
  }, [config, draft])

  if (!config || !draft) return <div className="text-[12px] text-white/40">读取配置中…</div>

  const set = (patch: Partial<LlmConfig>): void => setDraft({ ...draft, ...patch })
  const dirty = JSON.stringify(draft) !== JSON.stringify(config.llm)

  const save = async (): Promise<LlmConfig> => {
    await patchConfig({ llm: draft })
    return draft
  }

  const onSave = async (): Promise<void> => {
    setBusy('save')
    try {
      await save()
      toast('模型 API 已保存', 'ok')
    } finally {
      setBusy(null)
    }
  }

  const onModels = async (): Promise<void> => {
    setBusy('models')
    try {
      await save()
      const list = await window.api.llm.models()
      setModels(list)
      if (!list.length) {
        toast('接口返回空列表，请手动填写模型名', 'warn')
      } else if (!draft.model.trim()) {
        // 第一次拉列表：自动选一个能聊天的，省得再手动挑
        const bad = /(image|video|embed|rerank|tts|whisper|asr)/i
        const pick = list.find((m) => !bad.test(m)) ?? list[0]
        const next = { ...draft, model: pick }
        setDraft(next)
        await patchConfig({ llm: next })
        toast(`拉到 ${list.length} 个模型，已自动选 ${pick}`, 'ok')
      } else {
        toast(`拉到 ${list.length} 个模型`, 'ok')
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), 'error')
    } finally {
      setBusy(null)
    }
  }

  const onTest = async (): Promise<void> => {
    setBusy('test')
    setTested(null)
    try {
      await save()
      const r = await window.api.llm.test()
      setTested(r.ok ? { ok: true, text: `${r.model} · ${r.latencyMs}ms · ${r.reply ?? 'OK'}` } : { ok: false, text: r.error ?? '连接失败' })
    } catch (e) {
      setTested({ ok: false, text: e instanceof Error ? e.message : String(e) })
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="max-w-[900px] space-y-4">
      <div>
        <div className="text-[14px] font-semibold">模型 API</div>
        <div className="mt-0.5 text-[11.5px] text-muted">
          画布自带的大模型通道（OpenAI 兼容 <span className="mono">/chat/completions</span>）。提示词优化、短剧工厂全流程、右下角呼吸球 Agent 共用这里；
          生成仍然走 Tela，不经过这个接口。推理模型（如 deepseek-flash）会先占用输出预算做思考，短剧工厂已自动提高输出预算并支持截断重试。
        </div>
      </div>

      <div className="card space-y-3 p-4">
        <Field label="接口地址（Base URL）" hint="可填 https://api.xxx.com/v1，只填到域名也行（自动补 /v1）">
          <Input
            value={draft.baseUrl}
            onChange={(e) => set({ baseUrl: e.target.value })}
            placeholder="https://api.deepseek.com/v1"
            className="mono"
          />
        </Field>
        <Field label="API Key" hint="本地 Ollama / LM Studio 可留空">
          <Input
            type="password"
            value={draft.apiKey}
            onChange={(e) => set({ apiKey: e.target.value })}
            placeholder="sk-..."
            className="mono"
          />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="文本模型" hint="提示词优化、短剧工厂、Agent 共用。deepseek-flash/reasoner 属推理模型会先思考，耗时高于 deepseek-chat 等非推理模型">
            {models.length ? (
              <select
                value={draft.model}
                onChange={(e) => set({ model: e.target.value })}
                title={draft.model || '选择模型'}
                className="mono h-8 w-full rounded-md bg-white/[0.06] px-2 text-[12px] text-white/85 outline-none"
              >
                <option value="">选择模型</option>
                {/* 展开面板沿用 styles.css 的白底深字规则；不要再给 option 加深色背景，
                    否则深字压深底，拉取模型后整个列表看不清 */}
                {models.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            ) : (
              <Input value={draft.model} onChange={(e) => set({ model: e.target.value })} placeholder="deepseek-chat" className="mono" />
            )}
          </Field>
          <Field label="视觉模型（可选）" hint="要带参考图优化提示词就必须支持看图，空 = 用文本模型。别填 -image- / -flux- 这类画图模型，聊天接口不收它">
            <Input
              value={draft.visionModel}
              onChange={(e) => set({ visionModel: e.target.value })}
              placeholder="qwen-vl-max / gpt-4o-mini"
              className="mono"
            />
          </Field>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="温度" hint="提示词优化建议 0.3–0.5；Agent 指令建议 ≤0.3">
            <Input
              type="number"
              step={0.05}
              value={draft.temperature}
              onChange={(e) => set({ temperature: Number(e.target.value) })}
              className="mono"
            />
          </Field>
          <Field label="超时（毫秒）">
            <Input
              type="number"
              step={1000}
              value={draft.timeoutMs}
              onChange={(e) => set({ timeoutMs: Number(e.target.value) })}
              className="mono"
            />
          </Field>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1">
          <Button variant="primary" loading={busy === 'save'} onClick={() => void onSave()}>
            保存
          </Button>
          <Button icon="refresh" loading={busy === 'models'} onClick={() => void onModels()}>
            拉取模型
          </Button>
          <Button icon="bolt" loading={busy === 'test'} onClick={() => void onTest()}>
            测试连接
          </Button>
          {dirty && <Tag tone="warn">有未保存修改</Tag>}
          {tested && <Tag tone={tested.ok ? 'ok' : 'err'}>{tested.ok ? '连通' : '失败'}</Tag>}
        </div>
        {tested && (
          <div className={`rounded-lg px-2.5 py-2 text-[11.5px] leading-[1.6] ${tested.ok ? 'bg-emerald-400/10 text-emerald-200/85' : 'bg-rose-400/10 text-rose-200/85'}`}>
            {tested.text}
          </div>
        )}
      </div>

      <div className="card space-y-1.5 p-4">
        <div className="text-[12.5px] font-medium text-white/80">这套接口会被谁调用</div>
        {[
          ['节点面板 · AI 优化提示词', '按节点类型与子模式套 H3 官方规则（文生 / 图生 / 参考生 / 首尾帧 / 图片摄影）'],
          ['短剧工厂', '大纲 / 剧本 / 镜头语言 / 资产提示词 / 分镜提示词 / 美学评审 / 修复，全部输出严格 JSON'],
          ['右下角呼吸球 Agent', '把自然语言转成画布指令：改提示词、改参数、建节点、连线、跑生成'],
        ].map(([k, v]) => (
          <div key={k} className="flex gap-2 text-[11.5px] leading-[1.6]">
            <span className="shrink-0 text-white/70">{k}</span>
            <span className="text-white/40">{v}</span>
          </div>
        ))}
        <div className="pt-1 text-[11px] text-white/30">
          注意：Tela 工作台自己有独立的 LLM 配置（studio_config.json），两边互不影响；画布不再借 Tela 的模型写词。
        </div>
      </div>
    </div>
  )
}