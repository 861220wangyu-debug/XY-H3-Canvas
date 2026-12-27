import fs from 'node:fs'
import path from 'node:path'

/**
 * 画布侧「预览桥」——只写进 Tela 的 .venv\Lib\site-packages，不碰 studio/ 下任何文件、不改签名清单。
 *
 * 背景（v2）：
 *  1) Studio 在 _tela_runtime_env() 里把 TELA_PREVIEW_PROTO 硬编码成 ansi；视频任务画布要 kitty 真帧
 *     （TAEH3 解码，256×144）。这里把该 env 改成 kitty。
 *  2) 图片任务：TAEH3 在图片 / 4MP+ 大图上不做逐步解码，Studio 下发的 --preview on 在大图采样期间只有
 *     暗色占位（无画面信息）。实测 --preview linear 才会每步输出 latent 线性投影的 ANSI 彩色块。
 *     所以在已加载的 resolver 上包一层：is_image=True 且没关预览时返回 "linear"；视频/换人保持 TAEH3。
 *
 * 做法：site-packages 里放 .pth + 本模块，import hook 包住 studio.app / studio.compilers.* 的加载。
 * 不改 Studio 源码 → verify_studio_integrity 仍 ok；Studio 升级不覆盖 venv 里的桥。
 */

const MODULE_FILE = 'h3_canvas_preview_bridge.py'
const PTH_FILE = 'h3_canvas_preview_bridge.pth'
const BRIDGE_VERSION = '3'

const PY_SOURCE = `# -*- coding: utf-8 -*-
"""H3-Canvas preview bridge v${BRIDGE_VERSION} (managed by H3-Canvas; lives in Tela venv, NOT in Studio source).

1) Forces TELA_PREVIEW_PROTO=kitty for TAEH3 true frames (video/swap).
2) For IMAGE jobs, forces --preview linear (latent colour-block HUD) because TAEH3 produces no
   stepwise frames for images/large images. Video/swap preview stays on TAEH3.
3) Removes Studio's hidden 0..2 clamp on LoRA strengths while compiling CLI args, so custom values
   (including negative and >2) pass through. No Studio file is modified.
"""
import sys
import math
import importlib.machinery

BRIDGE_VERSION = '${BRIDGE_VERSION}'
_TARGET = 'TELA_PREVIEW_PROTO'
_VALUE = 'kitty'
_PREVIEW_LINEAR_MODULES = ('studio.compilers.specs_features', 'studio.compilers.pipelines')
_LORA_STRENGTH_MODULE = 'studio.compilers.specs_features'
_TARGETS = ('studio.app',) + _PREVIEW_LINEAR_MODULES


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


def _wrap_preview_resolver(orig):
    if getattr(orig, '_h3_linear_bridge', False):
        return orig

    def _resolve_preview_cli_value(cfg, scan=None, tela_caps=None, *, is_image=False, _orig=orig):
        try:
            if is_image:
                pm = ''
                if isinstance(cfg, dict):
                    pm = str(cfg.get('preview_mode') or '').lower()
                if pm == 'off':
                    return 'off'
                # images: latent linear preview (ANSI colour blocks updating each step).
                return 'linear'
        except Exception:
            pass
        return _orig(cfg, scan=scan, tela_caps=tela_caps, is_image=is_image)

    _resolve_preview_cli_value._h3_linear_bridge = True
    return _resolve_preview_cli_value


def _patch_preview_resolvers():
    for name in _PREVIEW_LINEAR_MODULES:
        mod = sys.modules.get(name)
        if mod is None:
            continue
        try:
            orig = getattr(mod, 'resolve_preview_cli_value', None)
            if callable(orig) and not getattr(orig, '_h3_linear_bridge', False):
                setattr(mod, 'resolve_preview_cli_value', _wrap_preview_resolver(orig))
        except Exception:
            pass


def _wrap_format_lora_spec(orig):
    if getattr(orig, '_h3_free_lora_strength', False):
        return orig

    def _format(lora_file, strength, lora_mode, is_lowbit_ckpt, _orig=orig):
        try:
            s = float(strength if strength is not None else 1.0)
            if not math.isfinite(s):
                s = 1.0
        except Exception:
            s = 1.0
        if s == 1.0:
            return _orig(lora_file, 1.0, lora_mode, is_lowbit_ckpt)
        try:
            base = _orig(lora_file, 1.0, lora_mode, is_lowbit_ckpt)
            head = str(lora_file) + ':1'
            if isinstance(base, str) and base.startswith(head):
                return str(lora_file) + ':' + format(s, 'g') + base[len(head):]
        except Exception:
            pass
        return _orig(lora_file, s, lora_mode, is_lowbit_ckpt)

    _format._h3_free_lora_strength = True
    return _format


def _wrap_normalize_extra_loras(orig):
    if getattr(orig, '_h3_free_lora_strength', False):
        return orig

    def _normalize(extra_loras=None, *, legacy_lora2='', legacy_lora2_strength=1.0, default_mode='auto', primary_lora='', _orig=orig):
        res = _orig(
            extra_loras=extra_loras,
            legacy_lora2=legacy_lora2,
            legacy_lora2_strength=legacy_lora2_strength,
            default_mode=default_mode,
            primary_lora=primary_lora,
        )
        try:
            wanted = {}

            def _remember(raw_name, raw_strength):
                name = str(raw_name or '').strip().lower()
                if not name or name in wanted:
                    return
                try:
                    val = float(raw_strength if raw_strength is not None else 1.0)
                except Exception:
                    return
                if math.isfinite(val):
                    wanted[name] = val

            if legacy_lora2 and str(legacy_lora2).strip():
                _remember(legacy_lora2, legacy_lora2_strength)
            if isinstance(extra_loras, list):
                for item in extra_loras:
                    if isinstance(item, dict):
                        _remember(item.get('file') or item.get('lora') or item.get('name'), item.get('strength', 1.0))
                    elif isinstance(item, str):
                        _remember(item, 1.0)
            if isinstance(res, list):
                for row in res:
                    if not isinstance(row, dict):
                        continue
                    val = wanted.get(str(row.get('file') or '').strip().lower())
                    if val is not None:
                        row['strength'] = val
        except Exception:
            pass
        return res

    _normalize._h3_free_lora_strength = True
    return _normalize


def _patch_lora_strength():
    mod = sys.modules.get(_LORA_STRENGTH_MODULE)
    if mod is None:
        return
    try:
        fmt = getattr(mod, '_format_lora_spec', None)
        if callable(fmt) and not getattr(fmt, '_h3_free_lora_strength', False):
            setattr(mod, '_format_lora_spec', _wrap_format_lora_spec(fmt))
        nrm = getattr(mod, '_normalize_extra_loras', None)
        if callable(nrm) and not getattr(nrm, '_h3_free_lora_strength', False):
            setattr(mod, '_normalize_extra_loras', _wrap_normalize_extra_loras(nrm))
    except Exception:
        pass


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
    _patch_preview_resolvers()
    _patch_lora_strength()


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
            _patch_preview_resolvers()
            _patch_lora_strength()
        except Exception:
            pass

    def __getattr__(self, name):
        return getattr(self._orig, name)


class _H3Finder:
    def find_spec(self, fullname, path=None, target=None):
        if fullname not in _TARGETS:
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
        try:
            _patch_preview_resolvers()
            _patch_lora_strength()
        except Exception:
            pass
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
