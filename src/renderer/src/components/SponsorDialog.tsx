import React, { useEffect } from 'react'
import { Icon } from './Icon'
import wechatQr from '../assets/sponsor-wechat.png'
import alipayQr from '../assets/sponsor-alipay.jpg'

/** 支持作者：展示仓库主页同一套微信 / 支付宝收款码 */
export function SponsorDialog({ open, onClose }: { open: boolean; onClose: () => void }): JSX.Element | null {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[140] flex items-center justify-center" role="dialog" aria-modal="true" aria-label="支持作者">
      <div className="absolute inset-0 bg-black/65 backdrop-blur-sm" onClick={onClose} />
      <div className="relative w-[min(92vw,680px)] rounded-[20px] border border-white/10 bg-[#11141c] p-5 shadow-[0_24px_80px_rgba(0,0,0,.65)]">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[#ffb07a]/12 text-[#ffd0a8]">
              <Icon name="heart" size={16} />
            </span>
            <div className="min-w-0">
              <div className="text-[15px] font-medium text-white">支持作者</div>
              <div className="mt-0.5 text-[11px] text-white/40">如果你觉得这个项目不错，可以请作者瑞一下</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            title="关闭"
            aria-label="关闭"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-white/45 hover:bg-white/8 hover:text-white"
          >
            <Icon name="x" size={15} />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-4">
          {[
            { src: wechatQr, alt: '微信收款码', label: '微信收款码' },
            { src: alipayQr, alt: '支付宝收款码', label: '支付宝收款码' }
          ].map((qr) => (
            <figure key={qr.label} className="flex min-w-0 flex-col items-center rounded-2xl bg-white/[0.035] p-3 ring-1 ring-inset ring-white/8">
              <div className="flex h-[clamp(220px,44vh,400px)] w-full items-center justify-center">
                <img
                  src={qr.src}
                  alt={qr.alt}
                  draggable={false}
                  className="h-full max-w-full rounded-xl object-contain shadow-[0_8px_24px_rgba(0,0,0,.35)]"
                />
              </div>
              <figcaption className="mt-2.5 text-[12px] text-white/65">{qr.label}</figcaption>
            </figure>
          ))}
        </div>
      </div>
    </div>
  )
}