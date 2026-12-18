import fs from 'node:fs'
import path from 'node:path'

/**
 * 画布侧「预览桥」——只写进 Tela 的 .venv\Lib\site-packages，不碰 studio/ 下任何文件、不改签名清单。
 *
 * 背景：Studio 在 studio/core/config_store.py 的 _tela_runtime_env() 里把 TELA_PREVIEW_PROTO 硬编码成
 * "ansi"（终端半块字符画，40 列 × 12 行 → 80×48 像素，且 4 MP 这类大图采样期间只有暗棋盘占位；
 * 真帧要到采样末尾才随 ANSI 出来）。画布要的是之前的 kitty 真帧（TAEH3 解码，256×146）。
 *
 * 做法：在 venv 的 site-packages 放一个 .pth + 一个小模块，用 Python 的 import hook 包住
 * studio.app 的加载：等官方模块执行完后，把 studio.app 上的 _tela_runtime_env 包一层——
 * 只把返回 dict 里的 TELA_PREVIEW_PROTO 改成 "kitty"，其余环境变量（TELA_MODELS 等）原样保留。
 *
 *   - Studio 文件（含未被签名的 config_store.py）一个字节都不改 → verify_studio_integrity 仍 ok；
 *   - Studio 升级替换 studio/ 时，这个 venv 里的桥不会被覆盖；
 *   - 若未来 Studio 把私有函数 _tela_runtime_env 改名，wrapper 只是装不上（Studio 照常按 ansi 跑），
 *     画布 service.ts 里仍保留 ANSI HUD → PNG 的映射兜底。
 */

const MODULE_FILE = 'h3_canvas_preview_bridge.py'
const PTH_FILE = 'h3_canvas_preview_bridge.pth'
const BRIDGE_VERSION = '1'

const PY_SOURCE = `# -*- coding: utf-8 -*-
"""H3-Canvas preview bridge (managed by H3-Canvas; lives in the Tela venv, NOT in Studio source).

Studio hard-codes TELA_PREVIEW_PROTO=ansi in _tela_runtime_env(); the canvas wants kitty graphics
frames (real TAEH3 pictures) for the node preview. This import hook wraps studio.app._tela_runtime_env
and flips only that env key at call time. No Studio file is modified.
"""
import sys
import importlib.machinery

BRIDGE_VERSION = '${BRIDGE_VERSION}'
_TARGET = 'TELA_PREVIEW_PROTO'
_VALUE = 'kitty'


def _wrap(orig):
    if getattr(orig, '_h3_preview_bridge', False):
        return orig

    def _tela_runtime_env(cfg, _orig=orig):
        env = _orig(cfg)
        try:
            if isinstance(env, dict):
                env[_TARGET] = _VALUE
        except Exception:
            pass
        return env

    _tela_runtime_env._h3_preview_bridge = True
    return _tela_runtime_env


def _patch_loaded_studio_modules():
    for name in list(sys.modules.keys()):
        if name != 'studio.app' and not str(name).startswith('studio.'):
            continue
        mod = sys.modules.get(name)
        if mod is None:
            continue
        try:
            orig = getattr(mod, '_tela_runtime_env', None)
            if callable(orig) and not getattr(orig, '_h3_preview_bridge', False):
                setattr(mod, '_tela_runtime_env', _wrap(orig))
        except Exception:
            pass


class _H3LoaderWrapper:
    def __init__(self, orig):
        self._orig = orig

    def create_module(self, spec):
        fn = getattr(self._orig, 'create_module', None)
        return fn(spec) if fn is not None else None

    def exec_module(self, module):
        self._orig.exec_module(module)
        try:
            _patch_loaded_studio_modules()
        except Exception:
            pass

    def __getattr__(self, name):
        return getattr(self._orig, name)


class _H3Finder:
    def find_spec(self, fullname, path=None, target=None):
        if fullname != 'studio.app':
            return None
        try:
            sys.meta_path.remove(self)
        except ValueError:
            pass
        try:
            spec = importlib.machinery.PathFinder.find_spec(fullname, path)
        except Exception:
            spec = None
        finally:
            try:
                sys.meta_path.insert(0, self)
            except Exception:
                pass
        try:
            if spec is not None and spec.loader is not None and hasattr(spec.loader, 'exec_module'):
                spec.loader = _H3LoaderWrapper(spec.loader)
        except Exception:
            pass
        return spec


def install():
    try:
        if any(isinstance(f, _H3Finder) for f in sys.meta_path):
            return True
        sys.meta_path.insert(0, _H3Finder())
        return True
    except Exception:
        return False


install()
`

export interface PreviewBridgeResult {
  ok: boolean
  detail: string
}

/** 把预览桥写进 <root>\.venv\Lib\site-packages（幂等；只在内容变化时写盘） */
export function ensurePreviewBridge(root: string): PreviewBridgeResult {
  try {
    const site = path.join(root, '.venv', 'Lib', 'site-packages')
    if (!fs.existsSync(site)) return { ok: false, detail: 'venv site-packages 不存在' }
    const modPath = path.join(site, MODULE_FILE)
    const pthPath = path.join(site, PTH_FILE)
    const pth = `import ${MODULE_FILE.replace(/\.py$/, '')}; h3_canvas_preview_bridge.install()\n`
    let changed = false
    const curMod = fs.existsSync(modPath) ? fs.readFileSync(modPath, 'utf8') : ''
    if (curMod !== PY_SOURCE) {
      fs.writeFileSync(modPath, PY_SOURCE, 'utf8')
      changed = true
    }
    const curPth = fs.existsSync(pthPath) ? fs.readFileSync(pthPath, 'utf8') : ''
    if (curPth !== pth) {
      fs.writeFileSync(pthPath, pth, 'utf8')
      changed = true
    }
    return { ok: true, detail: changed ? 'installed' : 'unchanged' }
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) }
  }
}
