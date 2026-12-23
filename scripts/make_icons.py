#!/usr/bin/env python3
"""Generate Windows/Renderer icon sizes from one square source PNG."""
from __future__ import annotations

import sys
from pathlib import Path

from PIL import Image


def main() -> int:
    if len(sys.argv) < 2:
        print("usage: make_icons.py <source.png> [project_root]")
        return 1

    source = Path(sys.argv[1]).resolve()
    root = Path(sys.argv[2]).resolve() if len(sys.argv) >= 3 else Path(__file__).resolve().parent.parent
    if not source.is_file():
        print(f"source not found: {source}")
        return 1

    img = Image.open(source).convert("RGBA")
    side = min(img.size)
    left = (img.width - side) // 2
    top = (img.height - side) // 2
    img = img.crop((left, top, left + side, top + side))

    outputs: list[tuple[Path, int]] = [
        (root / "resources" / "icon.png", 512),
        (root / "resources" / "icon-256.png", 256),
        (root / "resources" / "brand" / "h3-mark-1024.png", 1024),
        (root / "resources" / "brand" / "h3-mark-256.png", 256),
        (root / "src" / "renderer" / "public" / "h3-icon.png", 256),
    ]
    for path, size in outputs:
        path.parent.mkdir(parents=True, exist_ok=True)
        resized = img.resize((size, size), Image.Resampling.LANCZOS)
        resized.save(path, format="PNG", optimize=True)
        print(f"wrote {path} ({size}x{size})")

    ico_path = root / "resources" / "icon.ico"
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    icons = [img.resize(size, Image.Resampling.LANCZOS) for size in ico_sizes]
    icons[-1].save(ico_path, format="ICO", sizes=ico_sizes, append_images=icons[:-1])
    print(f"wrote {ico_path} ({', '.join(str(s[0]) for s in ico_sizes)})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
