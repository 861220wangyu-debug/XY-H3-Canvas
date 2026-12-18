import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

/**
 * Studio 完整性【只读】巡检。
 *
 * 规则对齐官方 studio/core/integrity_guard.py（v0.5.x）：
 *   - 以 studio/integrity_manifest.json 的 files 表为准，逐个文件比对 SHA-256；
 *   - .py/.js/.html/.css/.json/.txt/.bat/.ps1/.sh/.md 先做 CRLF → LF 归一化再算哈希
 *     （官方 release zip 里就是 CRLF，guard 自己也做同样的归一化）；
 *   - 只读：画布不写、不修、不替换任何 Studio / tela 运行时文件。
 *     不一致时只报告文件名，由用户用官方完整包修复。
 *
 * 签名（RSA-2048）与联网复核由 Studio 自己的 integrity_guard 在启动/生成时执行，
 * 画布这里只做一次本地预检，用于尽早给出可读的失败原因。
 */

const TEXT_HASH_EXTENSIONS = new Set(['.py', '.js', '.html', '.css', '.json', '.txt', '.bat', '.ps1', '.sh', '.md'])

export interface RuntimeIntegrity {
  /** 0.5.x 起才有签名清单；旧版没有时 hasManifest=false、ok=true */
  hasManifest: boolean
  version: string
  ok: boolean
  /** 与清单不一致或缺失的文件（相对 tela 根目录） */
  mismatched: string[]
}

function canonicalSha256(file: string, text: boolean): string {
  let buf = fs.readFileSync(file)
  if (text) {
    // latin1 是逐字节映射，等价于 Python 的 bytes.replace(b"\r\n", b"\n")
    buf = Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1')
  }
  return crypto.createHash('sha256').update(buf).digest('hex')
}

/** 只读巡检运行时根的 Studio 签名清单（不联网、不写盘） */
export function runtimeIntegrity(root: string): RuntimeIntegrity {
  const manifestPath = path.join(root, 'studio', 'integrity_manifest.json')
  if (!fs.existsSync(manifestPath)) {
    return { hasManifest: false, version: '', ok: true, mismatched: [] }
  }
  let files: Record<string, unknown> = {}
  let version = ''
  try {
    const j = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { version?: unknown; files?: unknown }
    version = String(j.version ?? '')
    if (!j.files || typeof j.files !== 'object' || Array.isArray(j.files)) {
      return { hasManifest: true, version, ok: false, mismatched: ['studio/integrity_manifest.json'] }
    }
    files = j.files as Record<string, unknown>
  } catch {
    return { hasManifest: true, version, ok: false, mismatched: ['studio/integrity_manifest.json'] }
  }

  const entries = Object.entries(files)
  if (entries.length === 0) {
    return { hasManifest: true, version, ok: false, mismatched: ['studio/integrity_manifest.json'] }
  }
  const mismatched: string[] = []
  for (const [rel, expected] of entries) {
    const target = path.join(root, rel.split('/').join(path.sep))
    try {
      if (!fs.statSync(target).isFile()) {
        mismatched.push(rel)
        continue
      }
      const actual = canonicalSha256(target, TEXT_HASH_EXTENSIONS.has(path.extname(target).toLowerCase()))
      if (actual !== String(expected ?? '').toLowerCase()) mismatched.push(rel)
    } catch {
      mismatched.push(rel)
    }
  }
  return { hasManifest: true, version, ok: mismatched.length === 0, mismatched }
}

/** 后端在线时让官方自己判一次（只读 POST /api/integrity/verify；manual 触发会绕过 30s 缓存） */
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
