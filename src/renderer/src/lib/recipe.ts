import type { NodeGen } from '@shared/types'

/**
 * 采样配方写进 recipeParams 的「路线 / 权重」键。
 * 这些值一旦留错（例如 FL2VA 底座挂着 REF2VA 的 LoRA），Tela 的防呆会直接拦下整个任务。
 */
const ROUTE_KEYS = [
  'lora',
  'lora_strength',
  'lora2',
  'lora2_strength',
  'lora_mode',
  'checkpoint',
  'text_encoder',
  'image_vae',
  'denoise'
]

/**
 * 生成「取消配方」那次 patch：配方带进来的采样档与 LoRA 一起撤掉。
 *
 * @param gen   节点当前的 tela 参数
 * @param prev  上一个配方的 params（列表没拉回来时传 undefined）
 * @param extra 需要合并进同一次 patch 的其它字段（例如同时要切的子模式）
 *
 * 传了 prev 就按它的键集合精确删除；没传只摘路线 / 权重那几项，
 * 这样 shift / knots / spark / cache 这类专家手调的调优值不会被顺手清掉。
 */
export function clearRecipePatch(
  gen: NodeGen,
  prev?: Record<string, unknown>,
  extra?: Partial<NodeGen>
): Partial<NodeGen> {
  const rp = { ...(gen.recipeParams ?? {}) }
  for (const k of Object.keys(prev ?? {})) delete rp[k]
  if (!prev) for (const k of ROUTE_KEYS) delete rp[k]
  const had = (k: string): boolean => !prev || k in prev
  return {
    recipeId: '',
    recipeParams: Object.keys(rp).length ? rp : undefined,
    ...(had('lora') ? { lora: undefined } : {}),
    ...(had('lora_strength') ? { loraStrength: undefined } : {}),
    ...(had('sampler') ? { sampler: undefined } : {}),
    ...(had('steps') ? { steps: undefined } : {}),
    ...(had('cfg') ? { cfg: undefined } : {}),
    ...(extra ?? {})
  }
}