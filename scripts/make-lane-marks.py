#!/usr/bin/env python3
"""Renders the frames of the board's animated lane marks as static PNGs.

Orca's components panels accept only still png/jpg/webp images (animated images are refused), so
the panel cycles these frames itself: a pulsing red dot for "needs you" (needs-you-N.png) and a
ticking green clock after "Running" for a session running only because a background job will
wake it (wait-clock-N.png). The "running" mark is Orca's built-in Spinner and needs no asset.

Run from the repository root: python3 scripts/make-lane-marks.py  (needs Pillow)
"""
import math
from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).resolve().parent.parent / "plugin" / "coordinator-board" / "assets"
SIZE = 48          # final pixels
SCALE = 4          # draw large, then downsample for smooth edges
RED = (239, 68, 68)
FRAMES = 3         # keep in step with NEEDS_YOU_FRAMES in src/panel.tsx
GREEN = (34, 197, 94)  # mid green: reads on the dark and the light theme, near Orca's success tone
CLOCK_FRAMES = 12  # keep in step with CLOCK_FRAMES in src/panel.tsx; the hand moves 30 degrees a frame


def frame(t):
    """t in [0, 1): the ring grows from the dot and fades out."""
    big = SIZE * SCALE
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = big / 2
    dot = big * 0.17
    ring = dot + (big * 0.44 - dot) * (0.25 + 0.75 * t)
    alpha = int(220 * (1 - t) + 35)
    w = int(big * 0.07)
    d.ellipse([c - ring, c - ring, c + ring, c + ring], outline=RED + (alpha,), width=w)
    d.ellipse([c - dot, c - dot, c + dot, c + dot], fill=RED + (255,))
    return img.resize((SIZE, SIZE), Image.LANCZOS)


def clock(i):
    """Frame i of CLOCK_FRAMES: a round face with one hand, starting at 12 o'clock, clockwise."""
    big = SIZE * SCALE
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    c = big / 2
    r = big * 0.42
    w = int(big * 0.09)
    d.ellipse([c - r, c - r, c + r, c + r], outline=GREEN + (255,), width=w)
    a = 2 * math.pi * i / CLOCK_FRAMES
    hand = r * 0.66
    x, y = c + hand * math.sin(a), c - hand * math.cos(a)
    d.line([c, c, x, y], fill=GREEN + (255,), width=w)
    cap = w * 0.5
    for px, py in ((c, c), (x, y)):  # round the hand's ends
        d.ellipse([px - cap, py - cap, px + cap, py + cap], fill=GREEN + (255,))
    return img.resize((SIZE, SIZE), Image.LANCZOS)


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.webp"):
        old.unlink()
    for i in range(FRAMES):
        path = OUT / f"needs-you-{i}.png"
        frame(i / FRAMES).save(path, optimize=True)
        print(f"{path.name}: {path.stat().st_size} bytes")
    for old in OUT.glob("wait-clock-*.png"):
        old.unlink()
    for i in range(CLOCK_FRAMES):
        path = OUT / f"wait-clock-{i}.png"
        clock(i).save(path, optimize=True)
        print(f"{path.name}: {path.stat().st_size} bytes")
