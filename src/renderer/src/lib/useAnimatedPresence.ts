import { useEffect, useState } from 'react'

/** 受控弹层保持挂载到退出动画结束：open 变 false 后再延迟 duration 毫秒才卸载 */
export function useAnimatedPresence(open: boolean, duration = 200): boolean {
  const [mounted, setMounted] = useState(open)
  useEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) return
    const t = window.setTimeout(() => setMounted(false), duration)
    return () => window.clearTimeout(t)
  }, [open, mounted, duration])
  return mounted
}
