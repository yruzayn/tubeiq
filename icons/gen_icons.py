#!/usr/bin/env python3
"""Generate TubeIQ extension icons (16/48/128 px) with Pillow.

A rounded red->magenta tile with a white play triangle and an ascending
bar-chart, evoking "video + analytics". Run: python3 gen_icons.py
"""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def make(size):
    # supersample for crisp edges
    S = size * 4
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    # diagonal gradient background, rounded
    top = (255, 0, 60)       # YouTube-ish red
    bot = (150, 20, 200)     # magenta/purple
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        gd.line([(0, y), (S, y)], fill=lerp(top, bot, y / S) + (255,))

    radius = int(S * 0.22)
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, S - 1, S - 1], radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)

    # ascending bars (analytics)
    white = (255, 255, 255, 235)
    bw = int(S * 0.11)
    gap = int(S * 0.06)
    base_y = int(S * 0.76)
    heights = [0.20, 0.34, 0.48]
    x = int(S * 0.20)
    for h in heights:
        top_y = base_y - int(S * h)
        d.rounded_rectangle([x, top_y, x + bw, base_y], radius=int(bw * 0.35), fill=white)
        x += bw + gap

    # play triangle (video), top-right
    cx, cy = int(S * 0.66), int(S * 0.36)
    r = int(S * 0.17)
    tri = [(cx - r * 0.55, cy - r), (cx - r * 0.55, cy + r), (cx + r, cy)]
    d.polygon(tri, fill=(255, 255, 255, 245))

    return img.resize((size, size), Image.LANCZOS)


def main():
    for s in (16, 48, 128):
        make(s).save(os.path.join(HERE, f"icon{s}.png"))
        print(f"wrote icon{s}.png")


if __name__ == "__main__":
    main()
