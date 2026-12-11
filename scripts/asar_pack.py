#!/usr/bin/env python3
"""Electron ASAR packer (no deps) - compatible with @electron/asar header layout."""
import json
import os
import struct
import sys


def align4(n):
    return n + ((4 - n % 4) % 4)


def build_tree(root, entries, offset):
    files = {}
    for name in sorted(entries):
        full = os.path.join(root, name)
        if os.path.isdir(full):
            children = os.listdir(full)
            sub_files, offset = build_tree(full, children, offset)
            files[name] = {"files": sub_files}
        else:
            size = os.path.getsize(full)
            files[name] = {"size": size, "offset": str(offset)}
            offset += size
    return files, offset


def write_files(fh, root, entries):
    for name in sorted(entries):
        full = os.path.join(root, name)
        if os.path.isdir(full):
            write_files(fh, full, os.listdir(full))
        else:
            with open(full, "rb") as f:
                fh.write(f.read())


def main():
    src, out = sys.argv[1], sys.argv[2]
    entries = os.listdir(src)
    files, total = build_tree(src, entries, 0)
    header_str = json.dumps({"files": files}, separators=(",", ":")).encode("utf-8")
    json_len = len(header_str)
    # 官方 asar 布局（对照 LibTV app.asar 实测 [4, 40132, 40128, 40123]）：
    # [uint32 4][uint32 pickle_size][uint32 payload_size][uint32 json_len][json+pad]
    # payload_size = 4 + json_len 向上对齐 4；pickle_size = payload_size + 4
    payload_size = 4 + json_len
    payload_size += (4 - payload_size % 4) % 4
    pickle_size = payload_size + 4
    header_buf = struct.pack("<III", pickle_size, payload_size, json_len) + header_str + b"\x00" * ((4 - json_len % 4) % 4)
    size_buf = struct.pack("<I", 4)

    out_dir = os.path.dirname(os.path.abspath(out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)

    with open(out, "wb") as f:
        f.write(size_buf)
        f.write(header_buf)
        write_files(f, src, entries)
    print(
        f"packed {out}: data={total} header={len(size_buf) + len(header_buf)} total={os.path.getsize(out)}"
    )


if __name__ == "__main__":
    main()
