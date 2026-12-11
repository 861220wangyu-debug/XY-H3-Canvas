# H3-Canvas 品牌资产生成：把 AI 出的透明标志图做成应用图标 + 横版字标
# 依赖 Pillow；字体用系统 Arial Black / Arial
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = r"E:\TWY画布"
OUT = os.path.join(ROOT, "resources")
BRAND = os.path.join(OUT, "brand")
SRC = os.path.join(BRAND, "H3-mark-raw.png")

WHITE = (245, 245, 240, 255)
INK = (14, 14, 16, 255)
F_BLACK = r"C:\Windows\Fonts\ariblk.ttf"
F_REG = r"C:\Windows\Fonts\arial.ttf"
F_BOLD = r"C:\Windows\Fonts\arialbd.ttf"


def font(path, size):
    try:
        return ImageFont.truetype(path, size)
    except Exception:
        return ImageFont.truetype(F_BOLD, size)


def trimmed(img, pad_ratio=0.0):
    bbox = img.split()[3].getbbox()
    if not bbox:
        return img
    cut = img.crop(bbox)
    if pad_ratio <= 0:
        return cut
    side = int(max(cut.size) * (1 + pad_ratio * 2))
    canvas = Image.new("RGBA", (side, side), (0, 0, 0, 0))
    canvas.paste(cut, ((side - cut.width) // 2, (side - cut.height) // 2), cut)
    return canvas


def fit(img, box):
    """等比缩放并居中到 box 大小的透明画布"""
    w, h = img.size
    s = min(box[0] / w, box[1] / h)
    nw, nh = max(1, int(w * s)), max(1, int(h * s))
    r = img.resize((nw, nh), Image.LANCZOS)
    canvas = Image.new("RGBA", box, (0, 0, 0, 0))
    canvas.paste(r, ((box[0] - nw) // 2, (box[1] - nh) // 2), r)
    return canvas


def white_outline(mark, grow=12):
    """给标志垫一圈白边：深底上也能看清黑色线条（后现代贴纸感）"""
    a = mark.split()[3].filter(ImageFilter.MaxFilter(grow * 2 + 1))
    edge = Image.new("RGBA", mark.size, (255, 255, 255, 255))
    edge.putalpha(a)
    return Image.alpha_composite(edge, mark)


def rounded(size, radius, fill):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, size - 1, size - 1], radius=radius, fill=fill)
    return img


mark_src = Image.open(SRC).convert("RGBA")
mark = trimmed(mark_src)
print("标志裁切后:", mark.size)

# 透明标志（1024 版）
mark_1024 = fit(mark, (1024, 1024))
mark_1024.save(os.path.join(BRAND, "h3-mark-1024.png"))
mark_1024.resize((256, 256), Image.LANCZOS).save(os.path.join(BRAND, "h3-mark-256.png"))

# 应用图标：微暖白底 + 小圆角 + 标志
ICON = 1024
icon = rounded(ICON, 150, WHITE)
glyph = fit(mark, (ICON - 260, ICON - 260))
icon.alpha_composite(glyph, ((ICON - glyph.width) // 2, (ICON - glyph.height) // 2))
icon.save(os.path.join(OUT, "icon.png"))
icon.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, "icon-256.png"))
icon.save(
    os.path.join(OUT, "icon.ico"),
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)

# 横版字标：mark + H3 / CANVAS
def wordmark(bg, ink, glow):
    W, H = 2048, 900
    canvas = Image.new("RGBA", (W, H), bg)
    m = fit(mark, (620, 620))
    if glow:
        m = white_outline(m, 8)
    canvas.alpha_composite(m, (110, (H - m.height) // 2))
    d = ImageDraw.Draw(canvas)
    x = 800
    f_h3 = font(F_BLACK, 330)
    d.text((x, 168), "H3", font=f_h3, fill=ink)
    f_cv = font(F_REG, 96)
    # 字距放开：逐字画
    cx = x + 6
    for ch in "CANVAS":
        d.text((cx, 540), ch, font=f_cv, fill=ink)
        cx += d.textlength(ch, font=f_cv) + 26
    # 后现代小色块：压在 CANVAS 尾端，故意错位
    d.rectangle([cx + 4, 528, cx + 34, 558], fill=(232, 255, 0, 255))
    d.rectangle([cx + 40, 534, cx + 58, 552], fill=(255, 61, 139, 255))
    return canvas


wordmark(WHITE, INK, False).save(os.path.join(BRAND, "h3-logo-light-2048.png"))
wordmark((11, 11, 13, 255), (245, 245, 240, 255), True).save(os.path.join(BRAND, "h3-logo-dark-2048.png"))

print("done")
for f in ("icon.png", "icon-256.png", "icon.ico"):
    p = os.path.join(OUT, f)
    print(f, os.path.getsize(p))