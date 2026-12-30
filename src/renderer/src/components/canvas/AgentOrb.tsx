import React, { useEffect, useRef } from 'react'

interface OrbDot {
  /** unit sphere base position */
  x: number
  y: number
  z: number
  /** displacement from pointer repulsion (logical px) */
  dx: number
  dy: number
  vx: number
  vy: number
  size: number
  mix: number
  phase: number
}

/**
 * 画布 Agent 入口：粒子组成的 3D 球体。
 * 平时缓慢自转；鼠标移入/移动时，以指针位置为中心产生向外扩散的排斥波（粒子被推离指针，随后弹簧回位）。
 * 用 canvas 2D 绘制（约 120 个粒子，DPR 适配），不依赖 WebGL。
 */
export function AgentOrb({ onClick, shifted }: { onClick: () => void; shifted?: boolean }): JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stateRef = useRef({ px: 0, py: 0, inside: false, burst: 0 })

  useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const CSS = 112
    const dpr = Math.min(2, Math.max(1, window.devicePixelRatio || 1))
    canvas.width = Math.round(CSS * dpr)
    canvas.height = Math.round(CSS * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)

    // Fibonacci sphere：均匀分布的 120 个粒子
    const N = 120
    const dots: OrbDot[] = []
    const golden = Math.PI * (3 - Math.sqrt(5))
    for (let i = 0; i < N; i += 1) {
      const y = 1 - (i / (N - 1)) * 2
      const rad = Math.sqrt(Math.max(0, 1 - y * y))
      const th = golden * i
      dots.push({
        x: Math.cos(th) * rad,
        y,
        z: Math.sin(th) * rad,
        dx: 0,
        dy: 0,
        vx: 0,
        vy: 0,
        size: 1.15 + ((i * 37) % 11) / 10,
        mix: (i % 5) / 4,
        phase: (i * 1.7) % (Math.PI * 2)
      })
    }

    let raf = 0
    let last = performance.now()
    let t = 0
    let hover = 0
    const cx = CSS / 2
    const cy = CSS / 2
    const R = 24.5

    const frame = (now: number): void => {
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000))
      last = now
      t += dt
      const st = stateRef.current
      const targetHover = st.inside ? 1 : 0
      hover += (targetHover - hover) * Math.min(1, dt * 9)
      st.burst *= Math.exp(-dt * 2.8)

      ctx.clearRect(0, 0, CSS, CSS)

      // 中心柔光（悬停时更亮）
      const glow = ctx.createRadialGradient(cx, cy, 2, cx, cy, 52)
      glow.addColorStop(0, `rgba(124,92,255,${0.18 + hover * 0.12})`)
      glow.addColorStop(0.45, `rgba(77,242,200,${0.06 + hover * 0.05})`)
      glow.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, CSS, CSS)

      ctx.globalCompositeOperation = 'lighter'
      const ry = t * 0.38
      const rx = 0.32 + Math.sin(t * 0.21) * 0.14
      const cosY = Math.cos(ry)
      const sinY = Math.sin(ry)
      const cosX = Math.cos(rx)
      const sinX = Math.sin(rx)
      // 鼠标悬停时整体微微“膨胀”，配合指针处的扩散波
      const expand = 1 + hover * 0.05 + st.burst * 0.08
      const frameScale = dt * 60

      for (const d of dots) {
        // rotate around Y then X
        const x1 = d.x * cosY + d.z * sinY
        const z1 = -d.x * sinY + d.z * cosY
        const y2 = d.y * cosX - z1 * sinX
        const z2 = d.y * sinX + z1 * cosX
        const persp = 1 + z2 * 0.15
        const bx = x1 * R * persp * expand
        const by = y2 * R * persp * expand

        // pointer repulsion: force points outward from the pointer center
        let fx = 0
        let fy = 0
        if (hover > 0.01) {
          const ox = bx + d.dx - st.px
          const oy = by + d.dy - st.py
          const dist = Math.hypot(ox, oy) + 0.001
          const influence = Math.exp(-(dist * dist) / (2 * 26 * 26)) * hover * (0.9 + 2.4 * st.burst)
          fx += (ox / dist) * influence * 0.9
          fy += (oy / dist) * influence * 0.9
        }
        // spring back to the rotating sphere surface + damping
        d.vx += (-d.dx * 0.055 - d.vx * 0.085 + fx) * frameScale
        d.vy += (-d.dy * 0.055 - d.vy * 0.085 + fy) * frameScale
        d.dx += d.vx * frameScale
        d.dy += d.vy * frameScale
        // clamp displacement so particles do not fly away permanently
        const disp = Math.hypot(d.dx, d.dy)
        if (disp > 26) {
          d.dx = (d.dx / disp) * 26
          d.dy = (d.dy / disp) * 26
        }

        const px = cx + bx + d.dx
        const py = cy + by + d.dy
        const twinkle = 0.72 + 0.28 * Math.sin(t * 2.1 + d.phase)
        const alpha = (0.5 + 0.4 * ((z2 + 1) / 2)) * twinkle
        const size = (d.size * (0.7 + 0.55 * persp) + hover * 0.25) * (1 + st.burst * 0.25)
        // cyan (77,242,200) ↔ violet (155,123,255)
        const r = Math.round(77 + (155 - 77) * d.mix)
        const g = Math.round(242 + (123 - 242) * d.mix)
        const b = Math.round(200 + (255 - 200) * d.mix)

        ctx.fillStyle = `rgba(${r},${g},${b},${alpha * 0.18})`
        ctx.beginPath()
        ctx.arc(px, py, size * 2.8, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = `rgba(${Math.min(255, r + 30)},${Math.min(255, g + 20)},${Math.min(255, b + 10)},${Math.min(1, alpha + 0.1)})`
        ctx.beginPath()
        ctx.arc(px, py, size, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'source-over'
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [])

  const setPointer = (e: React.PointerEvent<HTMLButtonElement>, enter = false): void => {
    const r = e.currentTarget.getBoundingClientRect()
    const st = stateRef.current
    const nx = e.clientX - r.left - r.width / 2
    const ny = e.clientY - r.top - r.height / 2
    const moved = Math.hypot(nx - st.px, ny - st.py)
    if (enter || !st.inside) st.burst = Math.max(st.burst, 1)
    else if (moved > 0.5) st.burst = Math.min(1, st.burst + moved / 70)
    st.px = nx
    st.py = ny
    st.inside = true
  }

  return (
    <button
      type="button"
      onClick={onClick}
      title="画布 Agent"
      aria-label="打开画布 Agent"
      className="fixed bottom-5 right-5 z-[70] flex h-16 w-16 cursor-pointer items-center justify-center overflow-visible rounded-full border-0 bg-transparent p-0 shadow-none backdrop-blur-none"
      style={{ right: shifted ? 452 : undefined, transition: 'right 0.2s ease' }}
      onPointerEnter={(e) => setPointer(e, true)}
      onPointerMove={(e) => setPointer(e)}
      onPointerLeave={() => {
        stateRef.current.inside = false
        stateRef.current.burst = 0
      }}
      onPointerCancel={() => {
        stateRef.current.inside = false
        stateRef.current.burst = 0
      }}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        className="pointer-events-none absolute left-1/2 top-1/2 h-[112px] w-[112px] -translate-x-1/2 -translate-y-1/2"
      />
    </button>
  )
}
