import React, { useEffect, useMemo, useState } from 'react'
import { Icon } from '../components/Icon'
import { Button, Confirm, Input, Modal, Tag } from '../components/ui'
import { assetUrl, useApp } from '../lib/store'
import { timeAgo } from '../lib/hooks'
import type { Asset, Project } from '@shared/types'
import { parseWorkflow, type CustomWorkflow } from '@shared/workflow'
import { Thumb } from '../components/Thumb'

type Section = 'home' | 'projects' | 'assets' | 'workflows'

function NavRow({
  icon,
  label,
  active,
  onClick,
  trailing
}: {
  icon: string
  label: string
  active?: boolean
  onClick?: () => void
  trailing?: React.ReactNode
}): JSX.Element {
  return (
    <button className={`nav-row ${active ? 'active' : ''}`} onClick={onClick}>
      <Icon name={icon} size={17} className="shrink-0 opacity-80" />
      <span className="flex-1 truncate text-left">{label}</span>
      {trailing}
    </button>
  )
}

export default function Home({
  onOpenCanvas,
  onOpenWorkbench,
  onOpenSettings
}: {
  onOpenCanvas: () => void
  onOpenWorkbench: () => void
  onOpenSettings: () => void
}): JSX.Element {
  const projects = useApp((s) => s.projects)
  const refreshProjects = useApp((s) => s.refreshProjects)
  const createProject = useApp((s) => s.createProject)
  const selectProject = useApp((s) => s.selectProject)
  const toast = useApp((s) => s.toast)
  const tela = useApp((s) => s.tela)
  const config = useApp((s) => s.config)

  const [section, setSection] = useState<Section>('home')
  const [covers, setCovers] = useState<Record<string, Asset | undefined>>({})
  const [creating, setCreating] = useState(false)
  const [newName, setNewName] = useState('')
  const [removing, setRemoving] = useState<Project | null>(null)
  const [keyword, setKeyword] = useState('')
  const [renaming, setRenaming] = useState<Project | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [idea, setIdea] = useState('')
  const [wbPicker, setWbPicker] = useState(false)

  useEffect(() => {
    void refreshProjects()
  }, [refreshProjects])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const map: Record<string, Asset | undefined> = {}
      for (const p of projects.slice(0, 12)) {
        try {
          map[p.id] = (await window.api.asset.list(p.id))[0]
        } catch {
          map[p.id] = undefined
        }
      }
      if (!cancelled) setCovers(map)
    })()
    return () => {
      cancelled = true
    }
  }, [projects])

  const filtered = useMemo(() => {
    const k = keyword.trim().toLowerCase()
    return k ? projects.filter((p) => p.name.toLowerCase().includes(k)) : projects
  }, [projects, keyword])

  const openProject = async (id: string): Promise<void> => {
    await selectProject(id)
    onOpenCanvas()
  }

  const create = async (name: string): Promise<void> => {
    const p = await createProject(name.trim() || '未命名')
    setCreating(false)
    setNewName('')
    await refreshProjects()
    await openProject(p.id)
  }

  const importFiles = async (): Promise<void> => {
    const files = await window.api.system.openFile({
      multi: true,
      filters: [{ name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'mp3', 'wav'] }]
    })
    const p = await createProject(newName.trim() || `导入 ${new Date().toLocaleDateString('zh-CN')}`)
    await refreshProjects()
    await selectProject(p.id)
    for (const f of files) await window.api.asset.import(p.id, f)
    await useApp.getState().refreshAssets()
    if (files.length) toast(`已导入 ${files.length} 个素材`, 'ok')
    onOpenCanvas()
  }

  return (
    <div className="flex h-full">
      {/* 侧栏 240px */}
      <aside className="flex w-[240px] shrink-0 flex-col bg-[#121212]">
        <div className="h-5 shrink-0" />
        <div className="scroll-area flex-1 px-2">
          <NavRow icon="home" label="首页" active={section === 'home'} onClick={() => setSection('home')} />
          <NavRow icon="folder" label="项目" active={section === 'projects'} onClick={() => setSection('projects')} />
          <NavRow icon="image" label="资产" active={section === 'assets'} onClick={() => setSection('assets')} />

          <div className="px-2.5 pb-1.5 pt-5 text-[12px] font-medium text-white/30">生成</div>
          <NavRow icon="clock" label="生成记录" onClick={() => setSection('assets')} />
          <NavRow icon="settings" label="设置" onClick={onOpenSettings} />
        </div>

        <div className="shrink-0 px-2 pb-3">
          <div className="mb-1 h-px bg-white/6" />
          <NavRow
            icon="bolt"
            label="Tela 后端"
            trailing={
              <span className={`text-[12px] ${tela?.online ? 'text-[#4df2c8]' : 'text-rose-400'}`}>
                {tela?.online ? tela.version ?? '在线' : '离线'}
              </span>
            }
            onClick={onOpenSettings}
          />
          <NavRow
            icon="folder"
            label="模型目录"
            trailing={
              <span className="max-w-[96px] truncate text-[10.5px] text-white/35">
                {tela?.modelsDir ? tela.modelsDir.split(/[\\/]/).pop() : 'Tela 默认'}
              </span>
            }
            onClick={onOpenSettings}
          />
                  </div>
      </aside>

      {/* 主区 */}
      <main className="scroll-area min-w-0 flex-1">
        {section === 'home' && (
          <div className="px-6 pb-10 pt-6">
            <div className="mb-4 flex items-center gap-2.5">
              <img src="./h3-icon.png" alt="H3-Canvas" className="h-7 w-7 rounded-[7px]" draggable={false} />
              <span className="text-[15px] font-semibold tracking-[0.02em] text-white/92">H3-Canvas</span>
              <span className="text-[11px] text-white/25">无限画布 · 本地 Tela 引擎</span>
            </div>
            <div className="grid grid-cols-[1fr_279px_279px] gap-3">
              <button
                onClick={() => setCreating(true)}
                className="group flex h-[160px] flex-col items-center justify-center rounded-[20px] border border-white/16 bg-white/[0.09] transition-colors hover:bg-white/[0.13]"
              >
                <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 text-white/85">
                  <Icon name="plus" size={20} />
                </span>
                <span className="text-[16px] font-medium text-[#f7f7f7]">新建画布创作</span>
              </button>
              <button
                onClick={() => void importFiles()}
                className="group flex h-[160px] flex-col items-center justify-center rounded-[20px] border border-white/16 bg-white/[0.09] transition-colors hover:bg-white/[0.13]"
              >
                <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-xl bg-white/10 text-white/70">
                  <Icon name="folder" size={20} />
                </span>
                <span className="text-[16px] font-medium text-[#f7f7f7]">导入本地文件创作</span>
              </button>
              <button
                onClick={() => setWbPicker(true)}
                className="group relative flex h-[160px] flex-col items-center justify-center overflow-hidden rounded-[20px] border border-[#8b6cff]/35 bg-gradient-to-br from-[#7c5cff]/20 via-[#151a2b] to-[#35e6c2]/10 transition-all hover:border-[#35e6c2]/55 hover:from-[#7c5cff]/30 hover:to-[#35e6c2]/15"
                title="先选择项目，再进入多分镜工作台：时间轴组合分镜、分集编辑提示词、整集生成或逐镜拼接"
              >
                <span className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-[#7c5cff] to-[#35e6c2] text-[#0b0d12] shadow-[0_8px_24px_rgba(124,92,255,.28)]">
                  <Icon name="film" size={20} />
                </span>
                <span className="text-[16px] font-medium text-[#f7f7f7]">多分镜工作台</span>
                <span className="mt-1 text-[10.5px] text-white/40">时间轴组合 · 分集编辑 · 一键出片</span>
              </button>
            </div>

            {/* 创意输入区 */}
            <div className="mt-4 rounded-[24px] bg-[#1a1a1a] px-6 py-6">
              <div className="mx-auto flex h-12 w-[720px] max-w-full items-center gap-2 rounded-[32px] bg-white/5 px-4">
                <Icon name="plus" size={16} className="text-white/40" />
                <input
                  value={idea}
                  onChange={(e) => setIdea(e.target.value)}
                  placeholder="说出你的创意，或者从下方按钮开始创作"
                  className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-white/30"
                  onKeyDown={(e) => e.key === 'Enter' && idea.trim() && void create(idea.trim().slice(0, 20))}
                />
                <button
                  className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-white/60 hover:bg-white hover:text-black"
                  onClick={() => idea.trim() && void create(idea.trim().slice(0, 20))}
                >
                  <Icon name="chevron" size={14} className="-rotate-90" />
                </button>
              </div>
              <div className="mt-3 flex justify-center gap-2">
                {[
                  { icon: 'video', label: 'Tela 文生视频', action: () => setCreating(true) },
                  { icon: 'layers', label: '全能参考', action: () => setCreating(true) },
                  { icon: 'image', label: 'Tela 生图', action: () => setCreating(true) },
                  { icon: 'scissors', label: '换人 / 重制', action: () => setCreating(true) }
                ].map((c) => (
                  <button key={c.label} onClick={c.action} className="chip">
                    <Icon name={c.icon} size={14} className="text-white/60" />
                    <span className="text-[13px]">{c.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-3 mt-6 flex items-center justify-between">
              <span className="text-[16px] font-medium">最近项目</span>
              <div className="flex items-center gap-2">
                <div className="flex h-8 w-[190px] items-center gap-1.5 rounded-lg bg-white/5 px-2.5">
                  <Icon name="list" size={13} className="text-white/35" />
                  <input
                    value={keyword}
                    onChange={(e) => setKeyword(e.target.value)}
                    placeholder="搜索项目"
                    className="w-full bg-transparent text-[13px] outline-none placeholder:text-white/30"
                  />
                </div>
                <Button icon="plus" onClick={() => setCreating(true)}>
                  新建
                </Button>
              </div>
            </div>
            <ProjectGrid
              projects={filtered}
              covers={covers}
              onOpen={openProject}
              onRename={(p) => {
                setRenaming(p)
                setRenameValue(p.name)
              }}
              onDelete={setRemoving}
            />
          </div>
        )}

        {section === 'projects' && (
          <div className="px-6 py-6">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-[16px] font-medium">项目</span>
              <Button icon="plus" variant="primary" onClick={() => setCreating(true)}>
                新建项目
              </Button>
            </div>
            <ProjectGrid
              projects={filtered}
              covers={covers}
              onOpen={openProject}
              onRename={(p) => {
                setRenaming(p)
                setRenameValue(p.name)
              }}
              onDelete={setRemoving}
            />
          </div>
        )}

        {section === 'assets' && <AssetsSection />}

        {section === 'workflows' && <WorkflowsSection />}
      </main>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="新建画布"
        width={420}
        footer={
          <>
            <Button onClick={() => setCreating(false)}>取消</Button>
            <Button variant="primary" onClick={() => void create(newName)}>
              创建并进入
            </Button>
          </>
        }
      >
        <Input
          autoFocus
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
          placeholder="项目名称"
          onKeyDown={(e) => e.key === 'Enter' && void create(newName)}
        />
      </Modal>

      <Modal
        open={!!renaming}
        onClose={() => setRenaming(null)}
        title="重命名项目"
        width={400}
        footer={
          <>
            <Button onClick={() => setRenaming(null)}>取消</Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (renaming) await window.api.project.update(renaming.id, { name: renameValue })
                setRenaming(null)
                await refreshProjects()
              }}
            >
              保存
            </Button>
          </>
        }
      >
        <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} autoFocus />
      </Modal>

      <Confirm
        open={!!removing}
        title="删除项目"
        desc={`「${removing?.name}」内的画布与素材都会被删除。`}
        onCancel={() => setRemoving(null)}
        onOk={async () => {
          if (removing) await window.api.project.remove(removing.id)
          setRemoving(null)
          await refreshProjects()
          toast('已删除', 'ok')
        }}
      />

      <Modal
        open={wbPicker}
        onClose={() => setWbPicker(false)}
        title="选择项目进入多分镜工作台"
        width={560}
        footer={<Button onClick={() => setWbPicker(false)}>取消</Button>}
      >
        <div className="space-y-2">
          <div className="text-[11.5px] leading-relaxed text-white/40">先指定一个项目，再进入它的多分镜工作台；从工作台点「返回」会回到这个项目的画布。</div>
          {projects.length === 0 ? (
            <div className="rounded-xl border border-white/8 bg-white/[0.03] px-4 py-8 text-center text-[12px] text-white/35">还没有项目，请先回到首页新建一个画布项目。</div>
          ) : (
            <div className="scroll-area max-h-[360px] space-y-1.5 overflow-y-auto pr-1">
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    void (async () => {
                      await selectProject(p.id)
                      setWbPicker(false)
                      onOpenWorkbench()
                    })()
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border border-white/8 bg-white/[0.035] px-3 py-2.5 text-left transition-colors hover:border-[#35e6c2]/40 hover:bg-[#35e6c2]/[0.08]"
                >
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-[#7c5cff]/35 to-[#35e6c2]/20 text-white/80"><Icon name="film" size={15} /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] text-white/85">{p.name}</span>
                    <span className="mt-0.5 block text-[10px] text-white/30">{projects.length ? `最近更新 ${timeAgo(p.updatedAt || p.createdAt)}` : ''}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1 text-[11px] text-[#a6f4e2]">进入 <Icon name="chevron" size={11} /></span>
                </button>
              ))}
            </div>
          )}
        </div>
      </Modal>
    </div>
  )
}

function ProjectGrid({
  projects,
  covers,
  onOpen,
  onRename,
  onDelete
}: {
  projects: Project[]
  covers: Record<string, Asset | undefined>
  onOpen: (id: string) => void
  onRename: (p: Project) => void
  onDelete: (p: Project) => void
}): JSX.Element {
  if (!projects.length)
    return (
      <div className="flex h-[160px] flex-col items-center justify-center rounded-xl border border-dashed border-white/10">
        <Icon name="folder" size={22} className="mb-2 text-white/20" />
        <div className="text-[14px] text-white/50">还没有项目</div>
        <div className="mt-1 text-[12px] text-white/30">点上方「新建画布创作」开始</div>
      </div>
    )
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
      {projects.map((p) => {
        const cover = covers[p.id]
        return (
          <div key={p.id} className="group relative">
            <button onClick={() => onOpen(p.id)} className="w-full text-left">
              <div className="relative aspect-[319/184] overflow-hidden rounded-xl border border-white/8 bg-white/5">
                {cover ? (
                  <Thumb path={cover.filePath} size={512} className="h-full w-full object-cover" />
                ) : (
                  <div className="flex h-full items-center justify-center text-white/12">
                    <Icon name="canvas" size={26} />
                  </div>
                )}
              </div>
              <div className="mt-2.5 truncate text-[14px] text-white">{p.name}</div>
              <div className="mt-1 text-[12px] text-white/60">{new Date(p.updatedAt).toLocaleDateString('zh-CN')}</div>
            </button>
            <div className="absolute right-2 top-2 hidden gap-1 group-hover:flex">
              <button
                className="flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-white/60 hover:text-white"
                onClick={() => onRename(p)}
                title="重命名"
              >
                <Icon name="wand" size={12} />
              </button>
              <button
                className="flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-white/60 hover:text-rose-300"
                onClick={() => onDelete(p)}
                title="删除"
              >
                <Icon name="trash" size={12} />
              </button>
            </div>
          </div>
        )
      })}
    </div>
  )
}

function WorkflowsSection(): JSX.Element {
  const config = useApp((s) => s.config)
  const refreshConfig = useApp((s) => s.refreshConfig)
  const patchConfig = useApp((s) => s.patchConfig)
  const toast = useApp((s) => s.toast)
  const [preview, setPreview] = useState<{ name: string; fileName: string; raw: string; result: ReturnType<typeof parseWorkflow> } | null>(null)

  const builtin = [
    {
      id: 'builtin-h3',
      name: 'H3 全能参考生视频',
      file: 'H3_PDD_Ref2VA_4Plus4_Stable.json',
      desc: 'Ref2VA + 原生同步音频 · 8 步 PDD 两段采样 · Learned latent 1.5× 放大',
      kind: 'video' as const
    },
    {
      id: 'builtin-moss',
      name: 'MOSS 文生图',
      file: 'MOSS文生图API.json',
      desc: 'MOSS 主模型 + 半写实 LoRA · VOSR 2.0 高清放大开关',
      kind: 'image' as const
    }
  ]

  const upload = async (): Promise<void> => {
    const files = await window.api.system.openFile({ filters: [{ name: 'ComfyUI 工作流', extensions: ['json'] }] })
    if (!files[0]) return
    const text = await fetch(`twyasset://local/${encodeURIComponent(files[0]).replace(/%5C/g, '/')}`)
      .then((r) => r.text())
      .catch(() => '')
    const raw = text || (await window.api.system.readText(files[0]).catch(() => ''))
    if (!raw) return toast('读不到文件内容', 'error')
    const result = parseWorkflow(raw)
    setPreview({ name: files[0].split(/[\\/]/).pop()?.replace(/\.json$/i, '') ?? '自定义工作流', fileName: files[0], raw, result })
  }

  const confirmSave = async (): Promise<void> => {
    if (!preview?.result.ok || !preview.result.mapping) return
    const wf: CustomWorkflow = {
      id: `wf_${Date.now().toString(36)}`,
      name: preview.name,
      fileName: preview.fileName,
      json: preview.raw,
      mapping: preview.result.mapping,
      createdAt: Date.now()
    }
    await patchConfig({ customWorkflows: [...(config?.customWorkflows ?? []), wf] })
    await refreshConfig()
    setPreview(null)
    toast('工作流已保存，可在节点里选用', 'ok')
  }

  return (
    <div className="px-6 py-6">
      <div className="flex items-start justify-between">
        <div>
          <div className="text-[16px] font-medium">工作流</div>
          <div className="mt-1 text-[12.5px] text-white/50">
            内置两个本地 ComfyUI 工作流；也可以上传自己的（API 或 UI 格式 JSON 都支持），会自动识别插槽并绑定主模型 / LoRA / CLIP / VAE / 提示词 / 采样器 / 参考图挂点
          </div>
        </div>
        <Button icon="upload" variant="primary" onClick={() => void upload()}>
          上传工作流
        </Button>
      </div>

      <div className="mt-4 space-y-2">
        {builtin.map((w) => (
          <div key={w.id} className="card p-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-medium">{w.name}</span>
                <Tag tone={w.kind === 'video' ? 'ok' : 'info'}>{w.kind === 'video' ? '视频' : '图像'}</Tag>
                <Tag>内置</Tag>
              </div>
              <span className="mono text-[11px] text-white/30">{w.file}</span>
            </div>
            <div className="mt-1 text-[12.5px] text-white/50">{w.desc}</div>
          </div>
        ))}

        {(config?.customWorkflows ?? []).map((w) => (
          <div key={w.id} className="card p-4">
            <div className="flex items-start justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-[14px] font-medium">{w.name}</span>
                  <Tag tone={w.mapping.kind === 'video' ? 'ok' : 'info'}>{w.mapping.kind === 'video' ? '视频' : '图像'}</Tag>
                  <Tag>自定义</Tag>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-1">
                  {[
                    ['主模型', w.mapping.primaryModel],
                    ['LoRA', w.mapping.lora],
                    ['CLIP', w.mapping.clip],
                    ['VAE', w.mapping.vae],
                    ['提示词', w.mapping.positive],
                    ['采样器', w.mapping.sampler],
                    ['参考图', w.mapping.refImage]
                  ].map(([label, ref]) => (
                    <span
                      key={label as string}
                      className={`rounded px-1.5 py-0.5 text-[10.5px] ${
                        ref ? 'bg-[#13d5ff]/12 text-[#13d5ff]' : 'bg-white/[0.04] text-white/25'
                      }`}
                    >
                      {label as string}
                      {ref ? ` → ${(ref as { node: string }).node}` : ''}
                    </span>
                  ))}
                </div>
              </div>
              <Button
                variant="danger"
                icon="trash"
                onClick={async () => {
                  await patchConfig({ customWorkflows: (config?.customWorkflows ?? []).filter((x) => x.id !== w.id) })
                  await refreshConfig()
                }}
              >
                删除
              </Button>
            </div>
          </div>
        ))}

        {(config?.customWorkflows ?? []).length === 0 && (
          <div className="rounded-xl border border-dashed border-white/10 py-10 text-center">
            <div className="text-[13px] text-white/50">还没有自定义工作流</div>
            <div className="mt-1 text-[11.5px] text-white/30">上传 ComfyUI 工作流 JSON（API 或 UI 格式均可），会自动识别并绑定参数挂点</div>
          </div>
        )}
      </div>

      <Modal
        open={!!preview}
        onClose={() => setPreview(null)}
        title="解析工作流"
        width={640}
        footer={
          <>
            <Button onClick={() => setPreview(null)}>取消</Button>
            <Button variant="primary" disabled={!preview?.result.ok} onClick={() => void confirmSave()}>
              保存工作流
            </Button>
          </>
        }
      >
        {preview && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13px] text-white/80">{preview.name}</span>
              <span className="mono text-[11px] text-white/35">{preview.result.nodeCount} 个节点</span>
            </div>

            {preview.result.errors.length > 0 && (
              <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2.5">
                <div className="mb-1 text-[11.5px] text-rose-300">无法映射（不符合画布节点逻辑）</div>
                {preview.result.errors.map((e) => (
                  <div key={e} className="text-[11.5px] leading-relaxed text-rose-200/80">
                    · {e}
                  </div>
                ))}
              </div>
            )}

            {(preview.result.notes ?? []).length > 0 && (
              <div className="rounded-lg border border-[#13d5ff]/25 bg-[#13d5ff]/8 p-2.5">
                <div className="mb-1 text-[11.5px] text-[#13d5ff]">自动适配</div>
                {(preview.result.notes ?? []).map((n) => (
                  <div key={n} className="text-[11.5px] leading-relaxed text-[#7de6ff]/80">
                    · {n}
                  </div>
                ))}
              </div>
            )}

            {preview.result.warnings.length > 0 && (
              <div className="rounded-lg border border-amber-400/25 bg-amber-400/10 p-2.5">
                <div className="mb-1 text-[11.5px] text-amber-300">注意</div>
                {preview.result.warnings.map((e) => (
                  <div key={e} className="text-[11.5px] leading-relaxed text-amber-200/80">
                    · {e}
                  </div>
                ))}
              </div>
            )}

            {preview.result.mapping && (
              <div className="grid grid-cols-2 gap-2">
                {[
                  ['类型', preview.result.mapping.kind === 'video' ? '视频' : '图像'],
                  ['主模型', preview.result.mapping.primaryModel?.node],
                  ['LoRA', preview.result.mapping.lora?.node],
                  ['CLIP', preview.result.mapping.clip?.node],
                  ['VAE', preview.result.mapping.vae?.node],
                  ['正向提示词', preview.result.mapping.positive?.node],
                  ['负向提示词', preview.result.mapping.negative?.node],
                  ['采样器', preview.result.mapping.sampler?.node],
                  ['输出', preview.result.mapping.output?.node],
                  ['参考图', preview.result.mapping.refImage?.node]
                ].map(([k, v]) => (
                  <div key={k as string} className="flex justify-between rounded-lg bg-white/[0.04] px-2.5 py-1.5 text-[11.5px]">
                    <span className="text-white/40">{k as string}</span>
                    <span className="mono text-white/75">{v ?? '—'}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="text-[10.5px] leading-relaxed text-white/30">
              提示：API 格式（节点字典）精确映射；UI 格式（nodes/links）会自动转换为 API 格式，未覆盖的自定义节点参数请复核。
            </div>
          </div>
        )}
      </Modal>

    </div>
  )
}

function AssetsSection(): JSX.Element {
  const projects = useApp((s) => s.projects)
  const [items, setItems] = useState<Array<Asset & { projectName: string }>>([])
  const [filter, setFilter] = useState<'all' | 'image' | 'video'>('all')

  useEffect(() => {
    void (async () => {
      const all: Array<Asset & { projectName: string }> = []
      for (const p of projects) {
        const list = await window.api.asset.list(p.id)
        all.push(...list.map((a) => ({ ...a, projectName: p.name })))
      }
      all.sort((a, b) => b.createdAt - a.createdAt)
      setItems(all)
    })()
  }, [projects])

  const shown = filter === 'all' ? items : items.filter((a) => a.kind === filter)

  return (
    <div className="px-6 py-6">
      <div className="mb-4 flex items-center justify-between">
        <span className="text-[16px] font-medium">资产</span>
        <div className="flex gap-1">
          {(['all', 'image', 'video'] as const).map((f) => (
            <button
              key={f}
              onClick={() => setFilter(f)}
              className={`h-7 rounded-md px-3 text-[12px] ${
                filter === f ? 'bg-white/12 text-white' : 'text-white/50 hover:text-white/80'
              }`}
            >
              {f === 'all' ? '全部' : f === 'image' ? '图像' : '视频'}
            </button>
          ))}
        </div>
      </div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-3">
        {shown.map((a) => (
          <button
            key={a.id}
            onClick={() => void window.api.system.showItem(a.filePath)}
            className="group text-left"
          >
            <div className="aspect-square overflow-hidden rounded-xl border border-white/8 bg-white/5">
              <Thumb path={a.filePath} size={256} className="h-full w-full object-cover" />
            </div>
            <div className="mt-2 truncate text-[13px] text-white/80">{a.prompt?.slice(0, 28) || a.fileName}</div>
            <div className="text-[11.5px] text-white/40">{a.projectName}</div>
          </button>
        ))}
      </div>
      {!shown.length && <div className="mt-16 text-center text-[13px] text-white/35">还没有生成资产</div>}
    </div>
  )
}
