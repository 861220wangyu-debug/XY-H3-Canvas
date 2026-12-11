import React, { useState } from 'react'
import { Icon } from '../Icon'
import type { EffectItem } from './effects'

/** 效果缩略图：优先用生成好的实拍图，缺失时回退到渐变 + 纹理 */
export function EffectThumb({
  item,
  className = '',
  size = 'md'
}: {
  item: EffectItem
  className?: string
  size?: 'sm' | 'md'
}): JSX.Element {
  const [imgOk, setImgOk] = useState(true)
  const [c1, c2, c3] = item.colors
  const texture = item.texture ?? 'none'
  return (
    <div
      className={`relative overflow-hidden rounded-lg ${className}`}
      style={{
        background: `linear-gradient(${size === 'sm' ? '135deg' : '160deg'}, ${c1} 0%, ${c2} 52%, ${c3} 100%)`
      }}
    >
      {imgOk && (
        <img
          src={`twyasset://fx/${item.id}.jpg`}
          alt={item.name}
          loading="lazy"
          onError={() => setImgOk(false)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
      {!imgOk && texture === 'grain' && (
        <div
          className="absolute inset-0 opacity-30 mix-blend-overlay"
          style={{
            backgroundImage:
              "url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='60' height='60'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3'/%3E%3C/filter%3E%3Crect width='60' height='60' filter='url(%23n)' opacity='0.6'/%3E%3C/svg%3E\")",
            backgroundSize: '60px 60px'
          }}
        />
      )}
      {texture === 'dots' && (
        <div
          className="absolute inset-0 opacity-40"
          style={{
            backgroundImage: `radial-gradient(${c3} 1px, transparent 1px)`,
            backgroundSize: size === 'sm' ? '5px 5px' : '7px 7px'
          }}
        />
      )}
      {texture === 'scan' && (
        <div
          className="absolute inset-0 opacity-30"
          style={{
            backgroundImage: `repeating-linear-gradient(0deg, ${c3} 0 1px, transparent 1px 4px)`
          }}
        />
      )}
      {texture === 'raster' && (
        <div
          className="absolute inset-0 opacity-35"
          style={{
            backgroundImage: `linear-gradient(to right, ${c3} 1px, transparent 1px), linear-gradient(to bottom, ${c3} 1px, transparent 1px)`,
            backgroundSize: size === 'sm' ? '10px 10px' : '16px 16px'
          }}
        />
      )}
      {texture === 'glow' && (
        <div
          className="absolute inset-0"
          style={{ background: `radial-gradient(60% 60% at 70% 30%, ${c3}66, transparent 70%)` }}
        />
      )}
      {!imgOk && <div className="absolute inset-0 bg-gradient-to-t from-black/35 via-transparent to-white/5" />}
    </div>
  )
}

export function EffectCard({
  item,
  active,
  onClick,
  showAuthor
}: {
  item: EffectItem
  active?: boolean
  onClick: () => void
  showAuthor?: boolean
}): JSX.Element {
  return (
    <button
      onClick={onClick}
      className={`group relative overflow-hidden rounded-xl text-left transition-colors ${
        active ? 'ring-2 ring-[#13d5ff]' : 'hover:ring-1 hover:ring-white/25'
      }`}
    >
      <EffectThumb item={item} className="aspect-square w-full" />
      <span className="absolute right-1.5 top-1.5 flex h-6 w-6 items-center justify-center rounded-full bg-black/60 text-white/70">
        <Icon name={active ? 'check' : 'plus'} size={11} />
      </span>
      <div className="absolute inset-x-0 bottom-0 px-2 pb-1.5 pt-4">
        <div className="truncate text-[12px] font-medium text-white drop-shadow">{item.name}</div>
        {showAuthor && item.author && (
          <div className="mt-0.5 flex items-center gap-1 text-[10px] text-white/60">
            <span className="h-3 w-3 rounded-full bg-gradient-to-br from-[#fbbf24] to-[#f97316]" />
            {item.author}
          </div>
        )}
      </div>
    </button>
  )
}
