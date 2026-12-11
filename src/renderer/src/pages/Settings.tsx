import React, { useEffect, useState } from 'react'
import { Icon, Logo } from '../components/Icon'
import { Button } from '../components/ui'
import { TelaDefaults, TelaTab } from './SettingsTela'
import { ModelsTab, UpdateTab } from './SettingsTelaExtras'
import { LlmTab } from './SettingsLlm'

type Tab = 'tela' | 'llm' | 'models' | 'update' | 'defaults' | 'about'

export default function Settings({ onBack }: { onBack?: () => void }): JSX.Element {
  const [tab, setTab] = useState<Tab>('tela')
  const tabs: Array<{ id: Tab; label: string; icon: string }> = [
    { id: 'tela', label: 'Tela 后端', icon: 'bolt' },
    { id: 'llm', label: '模型 API', icon: 'chat' },
    { id: 'models', label: '模型管家', icon: 'layers' },
    { id: 'update', label: '版本更新', icon: 'refresh' },
    { id: 'defaults', label: '生成默认值', icon: 'wand' },
    { id: 'about', label: '关于', icon: 'info' }
  ]

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-[192px] shrink-0 flex-col border-r border-white/6 bg-[#0a0a10] p-2">
        {onBack && (
          <button
            onClick={onBack}
            className="mb-1.5 flex items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] text-white/50 hover:bg-white/4 hover:text-white/85"
          >
            <Icon name="chevron" size={13} className="rotate-180" />
            返回首页
          </button>
        )}
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`mb-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-[12px] transition-colors ${
              tab === t.id ? 'bg-white/8 text-white' : 'text-white/55 hover:bg-white/4 hover:text-white/85'
            }`}
          >
            <Icon name={t.icon} size={14} />
            {t.label}
          </button>
        ))}
      </aside>
      <div className="scroll-area min-w-0 flex-1 px-6 py-5">
        <div key={tab} className="tab-anim h-full">
          {tab === 'tela' && <TelaTab />}
          {tab === 'llm' && <LlmTab />}
          {tab === 'models' && <ModelsTab />}
          {tab === 'update' && <UpdateTab />}
          {tab === 'defaults' && <DefaultsTab />}
          {tab === 'about' && <AboutTab />}
        </div>
      </div>
    </div>
  )
}

function DefaultsTab(): JSX.Element {
  return (
    <div className="max-w-[760px] space-y-4">
      <div>
        <div className="text-[14px] font-semibold">生成默认值</div>
        <div className="mt-0.5 text-[11.5px] text-muted">这里的值会作为画布节点生成参数的初始值；节点里改过的以节点为准。</div>
      </div>
      <TelaDefaults />
    </div>
  )
}
function AboutTab(): JSX.Element {
  const [info, setInfo] = useState<{ version: string; dataRoot: string; electron: string; node: string } | null>(null)
  useEffect(() => {
    void window.api.system.info().then(setInfo)
  }, [])
  return (
    <div className="max-w-[640px] space-y-4">
      <div className="flex items-center gap-3">
        <Logo size={44} />
        <div>
          <div className="text-[15px] font-bold tracking-wide">H3-Canvas</div>
          <div className="text-[11px] text-muted">本地 Tela 引擎 · ComfyUI 预留通道 · 无登录 · 无云端绑定</div>
        </div>
      </div>
      <div className="card divide-y divide-white/6">
        {[
          ['版本', info?.version ?? '—'],
          ['Electron', info?.electron ?? '—'],
          ['Node', info?.node ?? '—'],
          ['数据目录', info?.dataRoot ?? '—']
        ].map(([k, v]) => (
          <div key={k} className="flex items-center justify-between px-4 py-2.5">
            <span className="text-[11.5px] text-muted">{k}</span>
            <span className="mono max-w-[420px] truncate text-[11.5px] text-white/75">{v}</span>
          </div>
        ))}
      </div>
      <Button
        icon="folder"
        onClick={() => info && void window.api.system.open(info.dataRoot)}
      >
        打开数据目录
      </Button>
    </div>
  )
}
