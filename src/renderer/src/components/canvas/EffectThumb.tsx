import React, { useState } from 'react'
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
  const [loaded, setLoaded] = useState(false)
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
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setImgOk(false)}
          className={`absolute inset-0 h-full w-full object-cover transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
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

/**
 * 官方库卡片：对齐 LibTV 素材广场——16:9 横图，圆角 8px，文字在图片下方（不压在图上），
 * 没有右上角加号；选中时整卡一圈青色描边。
 */
export function EffectCard({
  item,
  active,
  onClick
}: {
  item: EffectItem
  active?: boolean
  onClick: () => void
}): JSX.Element {
  return (
    <button onClick={onClick} title={item.prompt} className="group block w-full text-left">
      <div
        className={`relative aspect-[16/9] w-full overflow-hidden rounded-lg bg-white/[0.05] ring-1 transition-colors ${
          active ? 'ring-[#13d5ff]' : 'ring-white/[0.08] group-hover:ring-white/30'
        }`}
      >
        <EffectThumb
          item={item}
          className="h-full w-full rounded-lg transition-transform duration-300 group-hover:scale-[1.04]"
        />
        {active && <div className="pointer-events-none absolute inset-0 rounded-lg bg-[#13d5ff]/10" />}
      </div>
      <div
        className={`mt-1.5 truncate px-0.5 text-[11.5px] leading-[1.5] transition-colors ${
          active ? 'text-[#13d5ff]' : 'text-white/80 group-hover:text-white'
        }`}
      >
        {item.name}
      </div>
    </button>
  )
}
