import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * Studio 签名清单自愈。
 *
 * 背景（2026-12 官方 v0.5.2 的实际状态）：
 *   - `studio/integrity_manifest.json` 期望 `studio/updater.py` = 43904B / e31fe6…，
 *     与 release 里单独发布的 `integrity-manifest.json` 完全一致；
 *   - 但 release 的更新包 `Tela-H3-Studio-v0.5.2.zip` 里打进去的却是 45087B / ead06f… 的版本；
 *   - 结果：任何人用界面或更新包升到 0.5.2，落盘的 updater.py 都与清单不符，
 *     本地 sha 比对直接判「核心文件被非法修改」，`/api/generate/*` 全部 403，界面只剩一句「生成失败」。
 *
 * 所以这里在拉起服务前做一次比对：只要签名清单在、而磁盘上的 updater.py 与清单不符，
 * 就从官方 tag 拉回清单要求的那一份（先校验 sha 再落盘，校验不过绝不覆盖），
 * 事后备份旧文件，避免把别人的现场改没了。
 */

const UPDATER = 'studio/updater.py'

export interface IntegrityDrift {
  /** 有签名清单（0.5.0+）；旧版没有，整块跳过 */
  hasManifest: boolean
  version: string
  /** 磁盘当前 sha */
  sha: string
  /** 清单期望 sha */
  expect: string
  size: number
  /** 一致才算 ok */
  ok: boolean
}

export interface HealResult {
  ok: boolean
  /** 本次是否真的写盘修复了 */
  changed: boolean
  message: string
}

function sha256(buf: Buffer | string): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

function readManifest(root: string): { version: string; repo: string; files: Record<string, string> } | null {
  const p = path.join(root, 'studio', 'integrity_manifest.json')
  try {
    if (!fs.existsSync(p)) return null
    const j = JSON.parse(fs.readFileSync(p, 'utf8')) as {
      version?: string
      repo?: string
      files?: Record<string, string>
    }
    if (!j.files || typeof j.files !== 'object') return null
    return { version: String(j.version ?? ''), repo: String(j.repo ?? 'panxxpan/Tela-H3-Studio'), files: j.files }
  } catch {
    return null
  }
}

/** 只读探查：磁盘上的 updater.py 是否与签名清单一致（不联网、不写盘） */
export function inspectUpdater(root: string): IntegrityDrift | null {
  const m = readManifest(root)
  if (!m) return null
  const expect = m.files[UPDATER]
  if (!expect) return null
  const f = path.join(root, UPDATER)
  if (!fs.existsSync(f)) {
    return { hasManifest: true, version: m.version, sha: '', expect, size: 0, ok: false }
  }
  const buf = fs.readFileSync(f)
  const sha = sha256(buf)
  return { hasManifest: true, version: m.version, sha, expect, size: buf.length, ok: sha === expect }
}

/** 官方 tag 上的 raw 地址：直连优先，代理/镜像兜底（国内裸网连不上 raw.githubusercontent.com） */
function sources(repo: string, version: string): string[] {
  const tag = version ? `v${version.replace(/^v/i, '')}` : 'main'
  const raw = `https://raw.githubusercontent.com/${repo}/${tag}/${UPDATER}`
  return [
    raw,
    `https://gh-proxy.org/${raw}`,
    `https://raw.gitmirror.com/${repo}/${tag}/${UPDATER}`,
    `https://cdn.jsdelivr.net/gh/${repo}@${tag}/${UPDATER}`
  ]
}

async function fetchBuffer(url: string, timeoutMs = 20_000): Promise<Buffer | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' })
    if (!res.ok) return null
    const ab = await res.arrayBuffer()
    return Buffer.from(ab)
  } catch {
    return null
  }
}

/**
 * 自愈。返回 changed=true 时调用方应该提示用户（界面 toast），
 * 因为这时用户很可能刚点过更新、之前所有生成都被 403 拦着。
 */
export async function healStudioUpdater(
  root: string,
  log: (line: string) => void = () => undefined
): Promise<HealResult> {
  const d = inspectUpdater(root)
  if (!d) return { ok: true, changed: false, message: '' }
  if (d.ok) return { ok: true, changed: false, message: '' }

  const m = readManifest(root)
  if (!m) return { ok: true, changed: false, message: '' }
  const file = path.join(root, UPDATER)
  log(
    `[integrity] ${UPDATER} 与签名清单不符：磁盘 ${d.size}B/${d.sha.slice(0, 8) || '缺失'}，清单要求 ${d.expect.slice(0, 8)}（v${m.version}）`
  )

  let got: Buffer | null = null
  let used = ''
  for (const url of sources(m.repo, m.version)) {
    const buf = await fetchBuffer(url)
    if (!buf) {
      log(`[integrity] 源不可用：${url}`)
      continue
    }
    if (sha256(buf) !== d.expect) {
      log(`[integrity] sha 不符，弃用：${url}（${buf.length}B/${sha256(buf).slice(0, 8)}）`)
      continue
    }
    got = buf
    used = url
    break
  }

  if (!got) {
    return {
      ok: false,
      changed: false,
      message:
        `Studio 完整性校验未通过，自动修复也失败：拿不到与签名清单一致的 ${UPDATER}。` +
        `联网正常时重试一次即可（画布会自动修复）；长期不通请检查代理。` +
        `在此之前所有生成都会被后端以「核心文件被非法修改」拦下。`
    }
  }

  // 先备份旧文件再覆盖：万一这份才是对的（比如官方后续换了清单），还能手工还原
  try {
    if (fs.existsSync(file)) {
      const bakDir = path.join(root, '.integrity-bak')
      fs.mkdirSync(bakDir, { recursive: true })
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
      fs.copyFileSync(file, path.join(bakDir, `updater-${d.size}B-${d.sha.slice(0, 8)}-${stamp}.py`))
    }
  } catch {
    /* 备份失败不阻断修复 */
  }

  try {
    fs.writeFileSync(file, got)
  } catch (e) {
    return {
      ok: false,
      changed: false,
      message: `Studio 完整性修复写入失败：${(e as Error).message}（文件可能被占用，重启画布后再试）`
    }
  }

  const after = inspectUpdater(root)
  if (!after || !after.ok) {
    return { ok: false, changed: true, message: 'Studio 完整性修复后复查仍未通过，请手动用官方更新包覆盖 studio/updater.py' }
  }

  log(`[integrity] 已修复 ${UPDATER} ← ${used}`)
  return {
    ok: true,
    changed: true,
    message:
      `已自动修复 Studio 完整性：更新包把 studio/updater.py 写成了与签名清单不符的版本，` +
      `已从官方 v${m.version} 恢复（旧文件备份在 studio 同级的 .integrity-bak）。生成功能恢复正常。`
  }
}

/** 后端在线时再让官方自己判一次（本地清单可能比远程旧，manual 触发会绕过 30s 缓存） */
export async function verifyOnline(baseUrl: string): Promise<{ ok: boolean; tampered: string[]; reason: string }> {
  const raw = baseUrl.replace(/\/+$/, '')
  try {
    const res = await fetch(`${raw}/api/integrity/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trigger: 'manual' }),
      signal: AbortSignal.timeout(15_000)
    })
    const text = await res.text()
    const j = JSON.parse(text || '{}') as { ok?: boolean; tampered_files?: string[]; reason?: string }
    return { ok: !!j.ok, tampered: j.tampered_files ?? [], reason: j.reason ?? '' }
  } catch {
    /* 老版本没有这个端点，或服务没起 */
    try {
      const res = await fetch(`${raw}/api/integrity/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(15_000)
      })
      const j = (await res.json()) as { ok?: boolean; tampered_files?: string[]; reason?: string }
      return { ok: !!j.ok, tampered: j.tampered_files ?? [], reason: j.reason ?? '' }
    } catch {
      return { ok: true, tampered: [], reason: 'unavailable' }
    }
  }
}
