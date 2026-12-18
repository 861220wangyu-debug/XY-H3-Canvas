"""
Tela / 画布的统一网络决策：按目标域自动选代理，代理死了自动退回直连。

为什么需要它：
  Python 的 requests 只看环境变量（HTTP_PROXY/HTTPS_PROXY），既不看系统代理也不看 TUN。
  apihub.agnes-ai.com 这类海外网关在国内被 DNS 污染，必须走本地代理；
  但反过来，把代理写死进用户级环境变量有两个副作用：
    1) 代理软件关掉后，所有依赖该变量的程序（pip / git / 其它脚本）全部连不上外网；
    2) 用户改用国内端点（火山方舟 / 通义 / DeepSeek / 智谱…）时会平白多绕一跳，甚至直接失败。
  所以这里在进程启动时统一做一次决策，规则：
    - 本地/私有地址、国内域名  → 永远直连
    - 国外域名                 → 探测本地代理端口，活着才走；全死则直连（宁可报超时，也不要 ProxyError 死锁）
    - 探测结果缓存 30s，代理中途关掉也能自动退回

放置位置：venv 的 site-packages/sitecustomize.py
  Python 每次启动会自动 import 它，和 studio 源码解耦，Tela 升级不会覆盖。
副作用范围：仅该 venv 里的 Python 进程，不改系统/用户环境变量。
"""
from __future__ import annotations

import os
import socket
import time
from urllib.parse import urlparse

# ── 国内 / 本地直连名单 ────────────────────────────────────────────────
# 命中即直连，不看代理死活。加新端点来这里加一条即可，不要改判断逻辑。
_DIRECT_SUFFIXES = (
    # 国内云与大模型网关
    ".cn",
    "volces.com", "volcengine.com",           # 火山引擎 / 豆包方舟
    "aliyuncs.com", "aliyun.com",             # 通义 / DashScope
    "aliyuncs.cn",
    "deepseek.com",
    "bigmodel.cn", "zhipuai.cn",              # 智谱
    "moonshot.cn", "moonshotai.com",          # Kimi
    "baichuan-ai.com",
    "sensenova.com", "sensetime.com",         # 商汤
    "hunyuan.tencent.com", "tencentcloudapi.com",
    "baidubce.com", "bcebos.com",
    "xf-yun.com", "iflytek.com",
    "siliconflow.cn", "siliconflow.com",
    "modelscope.cn", "modelscope.com",
    "minimaxi.com", "minimax.io",
    "dashscope.com",
    "bailian.console.aliyun.com",
    "open.bigmodel.cn",
    "ark.cn-beijing.volces.com",
    # 本地开发与自建服务
    "localhost", ".local",
    "127.0.0.1", "0.0.0.0", "::1",
    ".lan",
)
_PRIVATE_PREFIXES = ("10.", "192.168.", "172.16.", "172.17.", "172.18.", "172.19.",
                     "172.20.", "172.21.", "172.22.", "172.23.", "172.24.", "172.25.",
                     "172.26.", "172.27.", "172.28.", "172.29.", "172.30.", "172.31.",
                     "169.254.")

# 本地代理常见端口：只在 loopback 上探测，不猜远端
_PROXY_PORTS = (7890, 7891, 10801, 10808, 1080, 8888, 8118)
_PROBE_TIMEOUT = 0.5
_CACHE_TTL = 30.0

_proxy_cache: tuple[float, tuple[str, int] | None] | None = None


def _parse_proxy(value: str) -> tuple[str, int] | None:
    """从 http://127.0.0.1:7890 这类值里取 host/port。"""
    try:
        u = urlparse(value.strip() if "://" in value else f"http://{value.strip()}")
        if u.hostname and u.port:
            return u.hostname, int(u.port)
    except Exception:
        return None
    return None


def _is_loopback(host: str) -> bool:
    return host in ("127.0.0.1", "localhost", "::1")


def _probe(host: str, port: int) -> bool:
    try:
        with socket.create_connection((host, port), _PROBE_TIMEOUT):
            return True
    except OSError:
        return False


def live_proxy() -> tuple[str, int] | None:
    """返回当前活着的本地代理 (host, port)，没有则 None。结果缓存 _CACHE_TTL 秒。"""
    global _proxy_cache
    now = time.monotonic()
    if _proxy_cache and now - _proxy_cache[0] < _CACHE_TTL:
        return _proxy_cache[1]

    found: tuple[str, int] | None = None
    # 1) 环境变量里声明的（尊重用户显式配置，但必须验活）
    for name in ("HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"):
        v = os.environ.get(name, "").strip()
        if not v:
            continue
        addr = _parse_proxy(v)
        if addr and (not _is_loopback(addr[0]) or _probe(addr[0], addr[1])):
            found = addr
            break
    # 2) 常见本地端口扫一遍
    if not found:
        for port in _PROXY_PORTS:
            if _probe("127.0.0.1", port):
                found = ("127.0.0.1", port)
                break

    _proxy_cache = (now, found)
    return found


def is_direct_host(host: str) -> bool:
    h = (host or "").lower().strip()
    if not h:
        return True
    if h.startswith(_PRIVATE_PREFIXES):
        return True
    if h in ("127.0.0.1", "localhost", "0.0.0.0", "::1"):
        return True
    return any(h == s or h.endswith(s) if not s.startswith(".") else h.endswith(s) for s in _DIRECT_SUFFIXES)


def proxies_for(url: str) -> dict[str, str]:
    """该 URL 应该用什么代理：{} = 直连。"""
    host = (urlparse(url).hostname or "").lower()
    if is_direct_host(host):
        return {}
    proxy = live_proxy()
    if not proxy:
        return {}
    val = f"http://{proxy[0]}:{proxy[1]}"
    return {"http": val, "https": val}


# ── 1. 启动时清理：环境里指向死代理的变量直接摘掉 ───────────────────────
# 否则 pip / httpx / urllib 等不经过下面 patch 的库仍会撞到死代理。
def _sanitize_env() -> None:
    proxy = live_proxy()
    if proxy:
        # 活着就保留；顺手把 NO_PROXY 补成本地地址，避免自己连自己被代理拦
        np = os.environ.get("NO_PROXY", "")
        if "127.0.0.1" not in np:
            os.environ["NO_PROXY"] = ",".join(x for x in (np, "127.0.0.1,localhost") if x)
        return
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        os.environ.pop(name, None)


_sanitize_env()


# ── 2. 让 requests 按域名决策 ───────────────────────────────────────────
def _install_requests_hook() -> None:
    try:
        import requests.sessions as _sess
    except Exception:
        return

    def get_environ_proxies(url, no_proxy=None):  # noqa: ANN001
        return proxies_for(url)

    # Session.merge_environment_settings 调用的是本模块命名空间里的名字，
    # 只 patch requests.utils 不生效，必须同时覆盖 sessions 里的引用。
    _sess.get_environ_proxies = get_environ_proxies
    try:
        import requests.utils as _u
        _u.get_environ_proxies = get_environ_proxies
    except Exception:
        pass


_install_requests_hook()
