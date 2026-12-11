/**
 * 长视频分段：Tela 单窗（一次扩散）时间上限约 22 秒，超过就必须用 `||` 把提示词切成多段，
 * 每段对应一个 MultiDiffusion 窗口。这里只做「够不够分」的判断与补段，不改写用户原意。
 */
export const MAX_SINGLE_PASS_SECONDS = 22
/** 推荐单窗时长（209 帧 @24fps ≈ 8.7s） */
export const WINDOW_SECONDS = 8.7

export function suggestBeats(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= MAX_SINGLE_PASS_SECONDS) return 1
  return Math.max(2, Math.ceil(seconds / WINDOW_SECONDS))
}

/**
 * 保证提示词的分段数满足时长要求。
 * 已经手动写了足够多的 `||` 就原样返回；不够就按句子边界均分补齐。
 */
export function ensureSegments(
  prompt: string,
  seconds: number
): { text: string; beats: number; changed: boolean; need: number } {
  const need = suggestBeats(seconds)
  const manual = prompt.split('||').map((s) => s.trim()).filter(Boolean)
  if (need <= 1) return { text: prompt, beats: Math.max(1, manual.length), changed: false, need }
  if (manual.length >= need) return { text: prompt, beats: manual.length, changed: false, need }

  const flat = manual.join(' ').trim()
  if (!flat) return { text: prompt, beats: 1, changed: false, need }

  // 先按句末标点切，句子够用就整句分配
  const sentences = flat
    .split(/(?<=[。！？；!?;])/)
    .map((s) => s.trim())
    .filter(Boolean)

  let parts: string[]
  if (sentences.length >= need) {
    parts = Array.from({ length: need }, (_, i) => {
      const a = Math.floor((i * sentences.length) / need)
      const b = Math.floor(((i + 1) * sentences.length) / need)
      return sentences.slice(a, b).join('')
    })
  } else {
    // 句子不够，退化成按长度均分（尽量落在逗号处，避免切在词中间）
    const len = flat.length
    const cuts: number[] = []
    for (let i = 1; i < need; i++) {
      const target = Math.round((i * len) / need)
      let best = target
      for (let d = 0; d < 12; d++) {
        if (/[，,、\s]/.test(flat[target + d] ?? '')) {
          best = target + d + 1
          break
        }
        if (/[，,、\s]/.test(flat[target - d] ?? '')) {
          best = target - d + 1
          break
        }
      }
      cuts.push(best)
    }
    parts = []
    let prev = 0
    for (const c of [...cuts, len]) {
      parts.push(flat.slice(prev, c).trim())
      prev = c
    }
  }

  const text = parts.filter(Boolean).join(' || ')
  return { text, beats: parts.filter(Boolean).length, changed: text !== prompt, need }
}