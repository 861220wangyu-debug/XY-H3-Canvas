# -*- coding: utf-8 -*-
"""生成 Windows 发行 zip：条目一律用 `/`（PowerShell 5.1 的 ZipFile 会写反斜杠，跨平台解压工具不识别）。

用法: python scripts/make_zip.py <dist/H3-Canvas-win32-x64> <output.zip>
排除：__pycache__、*.pyc、*.pdb、debug.log、*.bak*（运行期缓存、调试符号和本地备份，不进发行包）。
"""
import os
import sys
import time
import zipfile

src, dst = sys.argv[1], sys.argv[2]
base = os.path.basename(os.path.normpath(src))
t0 = time.time()
count = 0
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED, compresslevel=1, allowZip64=True) as z:
    for root, dirs, files in os.walk(src):
        dirs[:] = [d for d in dirs if d != '__pycache__']
        for name in files:
            lower_name = name.lower()
            if (
                lower_name.endswith('.pyc')
                or lower_name.endswith('.pdb')
                or name == 'debug.log'
                or '.bak' in lower_name
            ):
                continue
            full = os.path.join(root, name)
            rel = os.path.relpath(full, src).replace('\\', '/')
            z.write(full, base + '/' + rel)
            count += 1
print('zipped %d files -> %s (%.1f MB) in %.1fs' % (count, dst, os.path.getsize(dst) / 1048576.0, time.time() - t0))
