import React, { useEffect, useMemo, useState } from 'react'
import { useAnimatedPresence } from '../../lib/useAnimatedPresence'
import { createPortal } from 'react-dom'
import { Icon } from '../Icon'
import type { Asset, LibraryItem } from '@shared/types'
import { EFFECT_GROUPS, type EffectGroup, type EffectItem } from './effects'
import { EffectCard } from './EffectThumb'
import { Thumb } from '../Thumb'

/** 素材广场：风格/配色/构图/节奏/特效/提示词 + 我的素材 */
/**
 * 运镜缩略图：有真实 mp4 时悬停播放；没有 mp4 也没有专属封面时，回退到渐变 + 网格纹理。
 * 不再读 mo-<id>.jpg —— 那批文件是 cam-*.jpg 的字节复制品，8 张图冒充 20 个运镜，
 * 会让人误以为每个运镜都有专属预览。真图补齐后自动改用 cover 字段。
 */
function MotionThumb({
  id,
  colors,
  texture
}: {
  id: string
  colors: [string, string, string]
  texture?: EffectItem['texture']
}): JSX.Element {
  const [coverOk, setCoverOk] = useState(true)
  const [c1, c2, c3] = colors
  return (
    <div
      className="relative h-full w-full overflow-hidden"
      style={{ background: `linear-gradient(150deg, ${c1} 0%, ${c2} 55%, ${c3} 100%)` }}
    >
      {coverOk && (
        <img
          src={`twyasset://fx/mo-${id}.jpg`}
          alt=""
          loading="lazy"
          className="absolute inset-0 h-full w-full object-cover"
          onError={() => setCoverOk(false)}
        />
      )}
      <div
        className="absolute inset-0 opacity-30"
        style={{
          backgroundImage: `linear-gradient(to right, ${c3} 1px, transparent 1px), linear-gradient(to bottom, ${c3} 1px, transparent 1px)`,
          backgroundSize: '14px 14px'
        }}
      />
      <div className="absolute inset-0 bg-gradient-to-t from-black/45 via-transparent to-white/10" />
    </div>
  )
}

function MediaTile({
  path,
  name,
  selected,
  selectMode,
  draggableMime,
  onActivate,
  onDelete
}: {
  path: string
  name: string
  selected?: boolean
  selectMode?: boolean
  draggableMime?: { type: string; value: string }
  onActivate: () => void
  onDelete?: () => void
}): JSX.Element {
  return (
    <div
      role="button"
      tabIndex={0}
      draggable={!selectMode && !!draggableMime}
      onDragStart={(e) => {
        if (!draggableMime) return
        e.dataTransfer.setData(draggableMime.type, draggableMime.value)
        e.dataTransfer.setData('text/plain', name)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      onClick={onActivate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          onActivate()
        }
      }}
      title={`${name}（可直接拖到画布）`}
      className={`group relative aspect-[4/5] w-full cursor-grab overflow-hidden rounded-lg bg-white/[0.05] ring-1 transition-colors active:cursor-grabbing ${
        selected ? 'ring-[#35e6c2] shadow-[0_0_0_1px_rgba(53,230,194,.35)]' : 'ring-white/[0.08] hover:ring-white/30'
      }`}
    >
      <Thumb path={path} size={280} className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/15 to-transparent px-2 pb-1.5 pt-7">
        <div className="truncate text-[11px] text-white/90">{name}</div>
      </div>
      {selectMode ? (
        <span className={`absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-md border ${selected ? 'border-[#35e6c2] bg-[#35e6c2] text-black' : 'border-white/30 bg-black/45 text-transparent'}`}>
          <Icon name="check" size={11} />
        </span>
      ) : (
        <span className="absolute right-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white/75 backdrop-blur-sm">
          <Icon name="plus" size={10} />
        </span>
      )}
      {!selectMode && onDelete && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation()
            onDelete()
          }}
          title="删除素材记录"
          className="absolute left-1.5 top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-black/55 text-white/60 opacity-0 backdrop-blur-sm transition-opacity hover:bg-rose-500/80 hover:text-white group-hover:opacity-100"
        >
          <Icon name="trash" size={10} />
        </button>
      )}
    </div>
  )
}

export function EffectsPanel({
  assets,
  kind,
  activeIds,
  projectId,
  canvasPaths,
  onAssetsChanged,
  notify,
  syncLocalAssets,
  onPickEffect,
  onPickAsset,
  onClose
}: {
  assets: Asset[]
  /** 当前项目 ID：项目素材导入/删除使用 */
  projectId?: string
  syncLocalAssets?: boolean
  /** 画布节点上直接引用但未必进入项目库的路径，用于扫描进全局库 */
  canvasPaths?: string[]
  onAssetsChanged?: () => void | Promise<void>
  notify?: (message: string, type?: 'ok' | 'warn' | 'error') => void
  /** 当前节点类型，用于素材过滤 */
  kind?: 'image' | 'video' | 'text' | 'director' | 'asset' | null
  activeIds?: string[]
  onPickEffect: (item: EffectItem, group: EffectGroup) => void
  onPickAsset: (asset: Asset) => void
  onClose: () => void
}): JSX.Element {
  const [tab, setTab] = useState<string>('style')
  const [q, setQ] = useState('')
  const [expanded, setExpanded] = useState(true)
  // 素材多时一次性挂满 DOM 会卡（每个格子都要解码 + 布局），滚到底再追加一页
  const [shown, setShown] = useState(24)
  const [source, setSource] = useState<'project' | 'global'>('project')
  const [library, setLibrary] = useState<LibraryItem[]>([])
  const [selectMode, setSelectMode] = useState(false)
  const [pickedIds, setPickedIds] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    setShown(24)
  }, [tab, q, source])
  useEffect(() => {
    setPickedIds(new Set())
    setSelectMode(false)
  }, [source, tab])

  const reloadLibrary = async (): Promise<void> => {
    try {
      setLibrary(await window.api.library.list())
    } catch {
      setLibrary([])
    }
  }

  useEffect(() => {
    if (tab === 'assets' && source === 'global') void reloadLibrary()
  }, [tab, source])

  const group = EFFECT_GROUPS.find((g) => g.key === tab)
  const items = useMemo(() => {
    if (!group) return []
    return q ? group.items.filter((i) => i.name.includes(q)) : group.items
  }, [group, q])

  const assetList = useMemo(() => {
    const allow = kind === 'image' ? 'image' : kind === 'video' ? 'video' : null
    const list = allow ? assets.filter((a) => a.kind === allow) : assets
    return q ? list.filter((a) => (a.prompt ?? '').includes(q) || a.fileName.includes(q)) : list
  }, [assets, kind, q])

  const libraryList = useMemo(() => {
    const allow = kind === 'image' ? 'image' : kind === 'video' ? 'video' : null
    const list = allow ? library.filter((a) => a.kind === allow) : library
    return q ? list.filter((a) => a.fileName.includes(q) || (a.sourcePath ?? '').includes(q)) : list
  }, [library, kind, q])

  const togglePicked = (id: string): void => {
    setPickedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const importProjectFiles = async (): Promise<void> => {
    if (!projectId) {
      notify?.('请先打开一个项目', 'warn')
      return
    }
    const files = await window.api.system.openFile({
      multi: true,
      filters: [{ name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a'] }]
    })
    if (!files?.length) return
    setBusy(true)
    try {
      for (const file of files) await window.api.asset.import(projectId, file)
      await onAssetsChanged?.()
      notify?.(`已导入 ${files.length} 个素材到当前项目`, 'ok')
    } finally {
      setBusy(false)
    }
  }

  const importGlobalFiles = async (paths?: string[]): Promise<void> => {
    let files = paths
    if (!files) {
      files = await window.api.system.openFile({
        multi: true,
        filters: [{ name: '素材', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'mp4', 'mov', 'webm', 'mp3', 'wav', 'm4a'] }]
      })
    }
    if (!files?.length) return
    setBusy(true)
    try {
      const res = await window.api.library.importPaths(files, projectId)
      await reloadLibrary()
      notify?.(`全局库新增 ${res.added.length} 个，已存在跳过 ${res.skipped} 个`, 'ok')
    } finally {
      setBusy(false)
    }
  }

  const scanCanvasToLibrary = async (): Promise<void> => {
    const paths = Array.from(new Set([...assets.map((a) => a.filePath), ...(canvasPaths ?? [])].filter(Boolean)))
    if (!paths.length) {
      notify?.('当前画布没有可入库的素材路径', 'warn')
      return
    }
    await importGlobalFiles(paths)
  }

  const deleteSelected = async (): Promise<void> => {
    const ids = Array.from(pickedIds)
    if (!ids.length) return
    const target = source === 'global' ? '全局素材库' : '当前项目素材库'
    const effect = syncLocalAssets
      ? '同时删除本地对应文件，已引用这些路径的节点可能失效。'
      : '只移除资产库记录，本地文件会保留。'
    if (!window.confirm(`确定从${target}移除选中的 ${ids.length} 项？${effect}`)) return
    setBusy(true)
    try {
      if (source === 'global') {
        const res = await window.api.library.remove(ids)
        await reloadLibrary()
        notify?.(`已删除 ${res.removed} 项${res.failed.length ? `，${res.failed.length} 项失败` : ''}`, res.failed.length ? 'warn' : 'ok')
      } else if (projectId) {
        const res = await window.api.asset.removeMany(projectId, ids)
        await onAssetsChanged?.()
        notify?.(`已删除 ${res.removed} 项${res.failed.length ? `，${res.failed.length} 项失败` : ''}`, res.failed.length ? 'warn' : 'ok')
      }
      setPickedIds(new Set())
      setSelectMode(false)
    } finally {
      setBusy(false)
    }
  }

  const deleteOne = async (id: string): Promise<void> => {
    const effect = syncLocalAssets ? '同时删除对应的本地文件。' : '只移除资产库记录，本地文件会保留。'
    if (!window.confirm(`确定从素材库删除这一项？${effect}`)) return
    setBusy(true)
    try {
      if (source === 'global') {
        await window.api.library.remove([id])
        await reloadLibrary()
      } else if (projectId) {
        await window.api.asset.removeMany(projectId, [id])
        await onAssetsChanged?.()
      }
    } finally {
      setBusy(false)
    }
  }

  const tabs = [
    ...EFFECT_GROUPS.map((g) => ({ key: g.key, label: g.label })).filter(
      (t) => t.key !== 'motion' || kind === 'video'
    ),
    { key: 'assets', label: '我的素材' }
  ]

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between px-3 pb-1.5 pt-2.5">
        <span className="text-[12.5px] font-medium text-white/85">素材广场</span>
        <div className="flex items-center gap-1">
          <div className="flex h-6 w-[92px] items-center gap-1 rounded-md bg-white/[0.05] px-1.5">
            <Icon name="list" size={10} className="text-white/25" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="搜索"
              className="w-full bg-transparent text-[11px] outline-none placeholder:text-white/20"
            />
          </div>
          <button className="text-white/30 hover:text-white" onClick={onClose}>
            <Icon name="x" size={12} />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-x-0.5 border-b border-white/6 px-2 pb-1.5">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`relative px-2 py-1 text-[12px] transition-colors ${
              tab === t.key ? 'text-white' : 'text-white/45 hover:text-white/75'
            }`}
          >
            {t.label}
            {tab === t.key && <span className="absolute inset-x-1 bottom-0 h-[2px] rounded-full bg-white" />}
          </button>
        ))}
      </div>

      {tab !== 'assets' && group && (
        <div className="flex items-center justify-between px-3 pb-1.5 pt-2">
          <span className="text-[11.5px] text-white/45">我的</span>
          <button
            onClick={() => setExpanded((v) => !v)}
            className="flex items-center gap-1 text-[11px] text-white/35 hover:text-white/70"
          >
            <Icon name={expanded ? 'minimize' : 'maximize'} size={10} />
            {expanded ? '收起' : '展开'}
          </button>
        </div>
      )}

      <div
        className="scroll-area min-h-0 flex-1 px-2 pb-3"
        onScroll={(e) => {
          if (tab !== 'assets') return
          const el = e.currentTarget
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 120) {
            const total = source === 'global' ? libraryList.length : assetList.length
            setShown((s) => (s >= total ? s : s + 24))
          }
        }}
      >
        {tab === 'assets' ? (
          <div>
            <div className="sticky top-0 z-10 -mx-1 mb-2 space-y-2 bg-[#0d0f16]/95 px-1 py-1 backdrop-blur">
              <div className="flex rounded-lg bg-white/[0.05] p-0.5 text-[11px]">
                {([
                  ['project', '项目素材'],
                  ['global', '全局素材']
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => setSource(key)}
                    className={`h-7 flex-1 rounded-md transition-colors ${source === key ? 'bg-white/[0.12] text-white' : 'text-white/45 hover:text-white/75'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <button
                  disabled={busy}
                  onClick={() => void (source === 'global' ? importGlobalFiles() : importProjectFiles())}
                  className="flex h-7 items-center gap-1 rounded-md border border-[#35e6c2]/25 bg-[#35e6c2]/10 px-2 text-[10.5px] text-[#a6f4e2] hover:bg-[#35e6c2]/20 disabled:opacity-40"
                >
                  <Icon name="upload" size={11} /> 导入文件
                </button>
                {source === 'global' && (
                  <button
                    disabled={busy}
                    onClick={() => void scanCanvasToLibrary()}
                    className="flex h-7 items-center gap-1 rounded-md border border-[#7c5cff]/25 bg-[#7c5cff]/12 px-2 text-[10.5px] text-[#cfc3ff] hover:bg-[#7c5cff]/20 disabled:opacity-40"
                  >
                    <Icon name="layers" size={11} /> 扫描工程入库
                  </button>
                )}
                <button
                  onClick={() => {
                    setSelectMode((v) => !v)
                    setPickedIds(new Set())
                  }}
                  className={`h-7 rounded-md px-2 text-[10.5px] ${selectMode ? 'bg-white/[0.14] text-white' : 'bg-white/[0.06] text-white/55 hover:text-white'}`}
                >
                  {selectMode ? '完成管理' : '批量管理'}
                </button>
                {selectMode && (
                  <button
                    disabled={!pickedIds.size || busy}
                    onClick={() => void deleteSelected()}
                    className="flex h-7 items-center gap-1 rounded-md bg-rose-500/15 px-2 text-[10.5px] text-rose-200 hover:bg-rose-500/25 disabled:opacity-35"
                  >
                    <Icon name="trash" size={11} /> 删除{pickedIds.size ? `（${pickedIds.size}）` : ''}
                  </button>
                )}
              </div>
              {source === 'global' && (
                <div className="text-[10px] leading-4 text-white/30">
                  {syncLocalAssets
                    ? '跨项目复用；删除会同时移除全局库副本的本地文件，不影响原始文件。'
                    : '跨项目复用；删除只移除全局库记录，保留本地文件。'}
                </div>
              )}
            </div>

            {source === 'project' ? (
              assetList.length ? (
                <div className="grid grid-cols-2 gap-2.5">
                  {assetList.slice(0, shown).map((a) => (
                    <MediaTile
                      key={a.id}
                      path={a.filePath}
                      name={a.fileName}
                      selectMode={selectMode}
                      selected={pickedIds.has(a.id)}
                      draggableMime={{ type: 'application/x-h3-asset', value: a.id }}
                      onActivate={() => (selectMode ? togglePicked(a.id) : onPickAsset(a))}
                      onDelete={() => void deleteOne(a.id)}
                    />
                  ))}
                </div>
              ) : (
                <div className="py-10 text-center text-[11.5px] text-white/30">
                  {kind === 'image' ? '项目里还没有图片素材' : kind === 'video' ? '项目里还没有视频素材' : '项目里还没有素材'}
                </div>
              )
            ) : libraryList.length ? (
              <div className="grid grid-cols-2 gap-2.5">
                {libraryList.slice(0, shown).map((x) => {
                  const asset: Asset = {
                    id: x.id,
                    projectId: 'library',
                    kind: x.kind,
                    filePath: x.filePath,
                    fileName: x.fileName,
                    size: x.size,
                    width: x.width,
                    height: x.height,
                    source: 'external',
                    createdAt: x.createdAt
                  }
                  return (
                    <MediaTile
                      key={x.id}
                      path={x.filePath}
                      name={x.fileName}
                      selectMode={selectMode}
                      selected={pickedIds.has(x.id)}
                      draggableMime={{ type: 'application/x-h3-library-path', value: x.filePath }}
                      onActivate={() => (selectMode ? togglePicked(x.id) : onPickAsset(asset))}
                      onDelete={() => void deleteOne(x.id)}
                    />
                  )
                })}
              </div>
            ) : (
              <div className="py-10 text-center text-[11.5px] leading-5 text-white/30">
                全局素材库还是空的
                <br />
                可导入文件，或扫描当前画布与项目素材入库
              </div>
            )}
          </div>
        ) : items.length ? (
          group?.key === 'motion' ? (
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-3.5">
              {items.map((it) => {
                const on = activeIds?.includes(it.name)
                return (
                  <button
                    key={it.id}
                    onClick={() => group && onPickEffect(it, group)}
                    title={it.prompt}
                    className="group block w-full text-left"
                  >
                    <div
                      className={`relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-white/[0.05] ring-1 transition-colors ${
                        on ? 'ring-[#13d5ff]' : 'ring-white/[0.08] group-hover:ring-white/30'
                      }`}
                    >
                      <div className="absolute inset-0 transition-transform duration-300 group-hover:scale-[1.04]">
                        <MotionThumb id={it.id} colors={it.colors} texture={it.texture} />
                      </div>
                      {on && <div className="pointer-events-none absolute inset-0 bg-[#13d5ff]/10" />}
                    </div>
                    <div
                      className={`mt-1.5 truncate px-0.5 text-[11.5px] leading-[1.5] transition-colors ${
                        on ? 'text-[#13d5ff]' : 'text-white/80 group-hover:text-white'
                      }`}
                    >
                      {it.name}
                    </div>
                  </button>
                )
              })}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-x-2.5 gap-y-3.5">
              {items.map((it) => (
                <EffectCard
                  key={it.id}
                  item={it}
                  active={activeIds?.includes(it.name)}
                  onClick={() => group && onPickEffect(it, group)}
                />
              ))}
            </div>
          )
        ) : (
          <div className="py-10 text-center text-[11.5px] text-white/30">没有匹配的效果</div>
        )}
      </div>
    </div>
  )
}

/** 上传/引用选择器：只列当前节点类型对应的项目资产 + 本地文件 */
export function AssetPicker({
  open,
  kind,
  assets,
  onPick,
  onLocalFile,
  onClose
}: {
  open: boolean
  kind: 'image' | 'video'
  assets: Asset[]
  onPick: (asset: Asset) => void
  onLocalFile: () => void
  onClose: () => void
}): JSX.Element | null {
  const [q, setQ] = useState('')
  const rendered = useAnimatedPresence(open, 200)
  useEffect(() => {
    if (!rendered) setQ('')
  }, [rendered])

  const list = useMemo(() => {
    const filtered = assets.filter((a) => a.kind === kind)
    return q ? filtered.filter((a) => a.fileName.includes(q) || (a.prompt ?? '').includes(q)) : filtered
  }, [assets, kind, q])

  if (!rendered) return null

  return createPortal(
    <div className={`ui-dialog-root fixed inset-0 z-[75] flex items-center justify-center ${open ? 'ui-dialog-in' : 'ui-dialog-out'}`}>
      <div className="ui-dialog-backdrop absolute inset-0 bg-black/60" onClick={onClose} />
      <div className="ui-dialog-card relative flex h-[560px] w-[720px] flex-col overflow-hidden rounded-2xl border border-white/10 bg-[#10121a] shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3">
          <div className="flex items-center gap-2">
            <Icon name={kind === 'image' ? 'image' : 'video'} size={14} className="text-white/60" />
            <span className="text-[14px] font-medium">
              导入{kind === 'image' ? '图片' : '视频'}
              <span className="ml-1.5 text-[11.5px] text-white/35">（从素材库挑，或选本地{kind === 'image' ? '图片' : '视频'}）</span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-[180px] items-center gap-1.5 rounded-lg bg-white/[0.05] px-2">
              <Icon name="list" size={11} className="text-white/25" />
              <input
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="搜索素材"
                className="w-full bg-transparent text-[12px] outline-none placeholder:text-white/20"
              />
            </div>
            <button onClick={onLocalFile} className="flex h-7 items-center gap-1 rounded-lg bg-white px-2.5 text-[12px] font-medium text-black hover:bg-white/90">
              <Icon name="upload" size={11} />
              本地文件
            </button>
            <button className="flex h-7 w-7 items-center justify-center rounded-lg text-white/40 hover:bg-white/8 hover:text-white" onClick={onClose}>
              <Icon name="x" size={13} />
            </button>
          </div>
        </div>

        <div className="scroll-area flex-1 p-4">
          {list.length ? (
            <div className="grid grid-cols-4 gap-3">
              {list.map((a) => (
                <button
                  key={a.id}
                  onClick={() => onPick(a)}
                  className="group overflow-hidden rounded-xl border border-white/8 transition-all hover:border-[#13d5ff]/60"
                >
                  <div className="aspect-square bg-black/40">
                    <Thumb path={a.filePath} size={256} className="h-full w-full object-cover" />
                  </div>
                  <div className="truncate px-1.5 py-1 text-[10px] text-white/50">{a.fileName}</div>
                </button>
              ))}
            </div>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 text-white/35">
              <Icon name={kind === 'image' ? 'image' : 'video'} size={26} className="text-white/15" />
              <div className="text-[12.5px]">项目里没有{kind === 'image' ? '图片' : '视频'}资产</div>
              <button onClick={onLocalFile} className="mt-1 rounded-lg bg-white/[0.08] px-3 py-1.5 text-[12px] text-white/70 hover:bg-white/15 hover:text-white">
                从本地选择
              </button>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  )
}
