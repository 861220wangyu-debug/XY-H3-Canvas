import React, { useMemo, useState } from 'react'
import { Icon } from '../Icon'

interface Shortcut {
  label: string
  keys: string[]
  /** 这一项具体做什么 */
  desc: string
  /** 鼠标/触控板类操作，用图标代替按键 */
  gesture?: 'wheel' | 'trackpad' | 'drag'
  /** 未实现的功能 */
  todo?: boolean
}

const COLUMNS: Array<{ title: string; items: Shortcut[] }> = [
  {
    title: '创作',
    items: [
      { label: '成组', keys: ['Ctrl', 'G'], desc: '把选中的节点收进一个组，之后拖组的标题栏才整组移动（拖节点仍是单节点）' },
      { label: '组改名', keys: ['双击'], desc: '双击组框顶部的标题栏改名' },
      { label: '解组', keys: ['Ctrl', 'Shift', 'G'], desc: '拆散选中的组，节点留在原地' },
      { label: '连线', keys: ['Ctrl', 'L'], desc: '从选中节点接出一个下游节点并自动连好' },
      { label: '切断连线', keys: ['双击', '连线'], desc: '双击画布上的连线本体即可断开（线上不再放切断按钮）' },
      { label: '多选', keys: ['Shift', '点选'], desc: '按住 Shift 逐个点节点加入多选，也可以直接框选；拖其中任一个会整批移动' },
      { label: '复制', keys: ['Ctrl', 'C'], desc: '把选中节点（可多选）连同它们之间的连线存进剪贴板' },
      { label: '粘贴', keys: ['Ctrl', 'V'], desc: '粘到鼠标位置，连续粘贴自动错开 28px；副本之间保持原连线' },
      { label: '复制节点和连线', keys: ['Ctrl', 'D'], desc: '原地复制一份（偏移 40px），副本之间保持原连线' },
      { label: '生成', keys: ['Ctrl', 'Enter'], desc: '按选中节点的提示词提交本地 ComfyUI 任务' },
      { label: '新建节点', keys: ['Tab'], desc: '在鼠标位置弹出节点选择菜单' },
      { label: '节点复制', keys: ['Alt', '拖动节点'], desc: '按住 Alt 拖节点 = 复制一份再拖走（副本不带生成结果）' }
    ]
  },
  {
    title: '缩放',
    items: [
      { label: '放大', keys: ['Ctrl', '+'], desc: '以画布中心为锚点放大一档' },
      { label: '缩小', keys: ['Ctrl', '-'], desc: '以画布中心为锚点缩小一档' },
      { label: '适应画布', keys: ['Ctrl', '0'], desc: '自动缩放并居中，让所有节点都进视野' },
      { label: '触控板', keys: [], desc: '双指捏合缩放', gesture: 'trackpad' },
      { label: '鼠标', keys: ['Ctrl'], desc: '按住 Ctrl 再滚轮 = 以光标为锚点缩放（不按则是平移）', gesture: 'wheel' }
    ]
  },
  {
    title: '移动画布',
    items: [
      { label: '键盘', keys: ['Space'], desc: '按住空格再拖动，临时平移画布', gesture: 'drag' },
      { label: '滚轮', keys: [], desc: '直接滚轮 = 上下平移画布，Shift + 滚轮 = 左右平移', gesture: 'wheel' },
      { label: '触控板', keys: [], desc: '双指滑动平移', gesture: 'trackpad' },
      { label: '鼠标', keys: [], desc: '在空白处按住直接拖', gesture: 'drag' },
      { label: '移动', keys: ['V'], desc: '选择模式：可点选、拖动节点' },
      { label: '抓手工具', keys: ['H'], desc: '平移模式：点哪都是拖画布，不会误选节点' },
      { label: '整理画布', keys: ['Alt', 'Shift', 'F'], desc: '按连线拓扑分层，从左到右自动排版' }
    ]
  },
  {
    title: '其他',
    items: [
      { label: '撤销', keys: ['Ctrl', 'Z'], desc: '回退上一步结构操作（最多 80 步）' },
      { label: '重做', keys: ['Ctrl', 'Shift', 'Z'], desc: '恢复刚撤销的那一步' },
      { label: '重做（备选）', keys: ['Ctrl', 'Y'], desc: '同 Ctrl+Shift+Z' },
      { label: '画布节点搜索', keys: ['Ctrl', 'F'], desc: '按提示词搜节点，回车跳过去并居中' },
      { label: '删除', keys: ['Del / Backspace'], desc: '删掉选中节点，它的连线一并移除' }
    ]
  }
]

function KeyCap({ children }: { children: React.ReactNode }): JSX.Element {
  return (
    <span className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-[5px] bg-white/[0.07] px-1.5 text-[11.5px] text-white/85">
      {children}
    </span>
  )
}

function GestureIcon({ kind }: { kind: 'wheel' | 'trackpad' | 'drag' }): JSX.Element {
  if (kind === 'wheel') {
    return (
      <span className="flex h-[22px] w-[30px] items-center justify-center rounded-[5px] bg-white/[0.07]">
        <span className="flex h-3 w-[7px] items-center justify-center rounded-full border border-white/60">
          <span className="h-[4px] w-[2px] rounded-full bg-white/80" />
        </span>
      </span>
    )
  }
  if (kind === 'trackpad') {
    return (
      <span className="flex h-[22px] w-[30px] items-center justify-center rounded-[5px] bg-white/[0.07]">
        <Icon name="plus" size={11} className="text-white/70" />
      </span>
    )
  }
  return (
    <span className="flex h-[22px] w-[30px] items-center justify-center rounded-[5px] bg-white/[0.07]">
      <Icon name="chevron" size={11} className="rotate-90 text-white/70" />
    </span>
  )
}

export function ShortcutsPanel({ onClose }: { onClose: () => void }): JSX.Element {
  const [q, setQ] = useState('')

  const filtered = useMemo(() => {
    if (!q.trim()) return COLUMNS
    const s = q.trim().toLowerCase()
    return COLUMNS.map((c) => ({
      title: c.title,
      items: c.items.filter(
        (it) =>
          it.label.toLowerCase().includes(s) ||
          it.desc.toLowerCase().includes(s) ||
          it.keys.join(' ').toLowerCase().includes(s)
      )
    })).filter((c) => c.items.length > 0)
  }, [q])

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center">
      <div className="absolute inset-0 bg-black/55" onClick={onClose} />
      <div className="relative w-[1214px] max-w-[95vw] overflow-hidden rounded-2xl border border-white/10 bg-[#161616] shadow-2xl">
        <div className="flex items-center justify-between gap-4 px-5 pt-4">
          <span className="text-[14px] font-medium text-white/90">快捷键对照表</span>
          <div className="ml-auto flex h-7 w-[200px] items-center gap-1.5 rounded-lg bg-white/[0.05] px-2">
            <Icon name="list" size={11} className="text-white/25" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜功能或按键"
              className="w-full bg-transparent text-[12px] outline-none placeholder:text-white/25"
            />
          </div>
          <button className="text-white/40 hover:text-white" onClick={onClose}>
            <Icon name="x" size={14} />
          </button>
        </div>

        <div className="grid grid-cols-4 gap-0 px-5 py-4">
          {filtered.map((col, ci) => (
            <div key={col.title} className={`px-4 ${ci > 0 ? 'border-l border-white/[0.07]' : ''}`}>
              <div className="mb-3 text-[12.5px] font-medium text-[#5aa9c9]">{col.title}</div>
              <div className="space-y-3">
                {col.items.map((it) => (
                  <div key={it.label}>
                    <div className="flex items-center justify-between gap-2">
                      <span className={`text-[12.5px] ${it.todo ? 'text-white/35' : 'text-white/85'}`}>
                        {it.label}
                        {it.todo && <span className="ml-1.5 text-[10px] text-white/25">未接入</span>}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {it.gesture && <GestureIcon kind={it.gesture} />}
                        {it.keys.map((k, i) => (
                          <React.Fragment key={k + i}>
                            {i > 0 && <span className="text-[10px] text-white/25">+</span>}
                            <KeyCap>{k}</KeyCap>
                          </React.Fragment>
                        ))}
                      </span>
                    </div>
                    <div className="mt-1 text-[10.5px] leading-[1.5] text-white/30">{it.desc}</div>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!filtered.length && <div className="col-span-4 py-10 text-center text-[12px] text-white/30">没有匹配的快捷键</div>}
        </div>

        <div className="flex items-center gap-2 border-t border-white/[0.07] px-5 py-2.5 text-[11px] text-white/30">
          按 <KeyCap>?</KeyCap> 随时打开 · 左栏也有「快捷键」按钮 · 在输入框里打字不会触发画布快捷键
        </div>
      </div>
    </div>
  )
}
