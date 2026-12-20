#!/usr/bin/env python3
"""수업일지 앱 아이콘 생성기 — 외곽선 없는 플랫 2D, 고대비 원색."""
from PIL import Image, ImageDraw
import os

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
S = 1024  # supersample

def draw_icon():
    img = Image.new("RGB", (S, S), "#3182F6")
    d = ImageDraw.Draw(img)
    # 밝은 하늘색 원형 장식 (외곽선 없음)
    d.ellipse((-180, 690, 380, 1250), fill="#2B74E4")
    # 흰 노트 페이지
    d.rounded_rectangle((214, 150, 810, 880), radius=78, fill="#FFFFFF")
    # 제목 바 (코랄)
    d.rounded_rectangle((300, 228, 724, 300), radius=36, fill="#FF6B6B")
    # 본문 줄 3개 (파랑 계열, 점점 짧게)
    d.rounded_rectangle((300, 356, 660, 412), radius=28, fill="#9CC4FF")
    d.rounded_rectangle((300, 462, 590, 518), radius=28, fill="#9CC4FF")
    d.rounded_rectangle((300, 568, 520, 624), radius=28, fill="#D6E6FF")
    # 초록 체크 원
    cx, cy, r = 652, 742, 116
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill="#00C471")
    # 흰 체크 (굵은 도형)
    d.line([(590, 744), (636, 792), (722, 694)], fill="#FFFFFF", width=40, joint="curve")
    # 체크 끝 둥글게
    for (px, py) in [(590, 744), (722, 694), (636, 792)]:
        d.ellipse((px - 20, py - 20, px + 20, py + 20), fill="#FFFFFF")
    # 노란 번개 배지 (오른쪽 위)
    bx, by, br = 770, 236, 124
    d.ellipse((bx - br, by - br, bx + br, by + br), fill="#FFB800")
    bolt = [
        (bx + 22, by - 86), (bx - 58, by + 12), (bx - 4, by + 12),
        (bx - 26, by + 88), (bx + 60, by - 18), (bx + 4, by - 18),
    ]
    d.polygon(bolt, fill="#191F28")
    return img

def main():
    big = draw_icon()
    for size in (512, 192):
        out = big.resize((size, size), Image.LANCZOS)
        path = os.path.join(ROOT, f"icon-{size}.png")
        out.save(path, "PNG", optimize=True)
        print("saved", path, os.path.getsize(path))

if __name__ == "__main__":
    main()
