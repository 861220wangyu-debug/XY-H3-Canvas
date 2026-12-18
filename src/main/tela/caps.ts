import type { TelaCaps } from '@shared/tela'

/**
 * 统一 Studio /api/status → env.doctor 里的引擎能力位，供画布（主进程 + 渲染层）使用。
 *
 * 背景（Studio 0.5.4 实测）：
 *   - doctor.codec_gazer = true（CodecOPSD 码流分析器已编入 Windows 版 tela 0.5.24），
 *     但它只在 doctor 顶层，不在 doctor.tela_caps 里；
 *   - LiteCa 步缓存的能力位在 tela_caps 里叫 step_cache_liteca（没有 step_cache 这个键）；
 *   - 画布旧代码按 caps.codec_gazer / caps.step_cache 判断，拿到的都是 undefined，
 *     于是「参考 Token 裁剪 → codec」被永久置灰、步缓存提示也不对。
 *
 * 这里只做别名归一化，不猜版本号：引擎没报的位保持 undefined（画布按「未知不拦」处理）。
 */
export function mergeTelaCaps(
  raw: TelaCaps | null | undefined,
  doctor: Record<string, unknown> | null | undefined
): TelaCaps | undefined {
  if (!raw && !doctor) return undefined
  const caps: TelaCaps = { ...(raw ?? {}) }

  if (caps.step_cache === undefined && typeof caps.step_cache_liteca === 'boolean') {
    caps.step_cache = caps.step_cache_liteca
  }

  if (caps.codec_gazer === undefined || caps.codec_gazer === null) {
    const fromDoctor = doctor?.['codec_gazer']
    if (typeof fromDoctor === 'boolean') caps.codec_gazer = fromDoctor
    else if (typeof caps.codec_gazer !== 'boolean') caps.codec_gazer = null
  }

  return caps
}
