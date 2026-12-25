#!/usr/bin/env python3
"""Render a plain-text terminal session log to an MP4 (terminal recording
equivalent): paginated monospace frames via PIL, encoded with ffmpeg.

Usage: render-terminal-video.py <session.txt> <output.mp4> [title]
The input must already be desensitized — this script renders it verbatim.
"""
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1280, 720
BG = (13, 17, 23)
FG = (230, 237, 243)
ACCENT = (88, 196, 255)
MUTED = (139, 148, 158)
def _font(candidates):
    for path in candidates:
        if Path(path).exists():
            return path
    return None  # PIL falls back to its bundled default font


FONT = _font([
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
    "/System/Library/Fonts/Menlo.ttc",
    "C:/Windows/Fonts/consola.ttf",
])
FONT_BOLD = _font([
    "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
    "/System/Library/Fonts/Menlo.ttc",
    "C:/Windows/Fonts/consolab.ttf",
]) or FONT
LINES_PER_PAGE = 30
WRAP = 104


def wrap_lines(lines):
    out = []
    for line in lines:
        if len(line) <= WRAP:
            out.append(line)
        else:
            out.extend(textwrap.wrap(
                line, WRAP, subsequent_indent="    ",
                break_long_words=True, break_on_hyphens=False) or [""])
    return out


def render_page(page_lines, title, page_no, page_count, path):
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)
    title_font = (ImageFont.truetype(FONT_BOLD, 21) if FONT_BOLD
                  else ImageFont.load_default(size=21))
    body_font = (ImageFont.truetype(FONT, 17) if FONT
                 else ImageFont.load_default(size=17))
    draw.text((36, 22), title, font=title_font, fill=ACCENT)
    draw.line([(36, 58), (W - 36, 58)], fill=(48, 54, 61), width=2)
    y = 74
    for line in page_lines:
        color = FG
        if line.startswith("===") or line.startswith("[conclusion]"):
            color = ACCENT
        elif line.startswith("[merchant]") or line.startswith("[note]"):
            color = MUTED
        draw.text((36, y), line, font=body_font, fill=color)
        y += 20
    draw.text((36, H - 34),
              f"Allowance402 - Stellar testnet - page {page_no}/{page_count}",
              font=body_font, fill=MUTED)
    img.save(path)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    session = Path(sys.argv[1]).read_text(encoding="utf-8").splitlines()
    output = Path(sys.argv[2])
    title = sys.argv[3] if len(sys.argv) > 3 else "Allowance402 terminal session"
    lines = wrap_lines(session)
    pages = [lines[i:i + LINES_PER_PAGE]
             for i in range(0, max(len(lines), 1), LINES_PER_PAGE)]
    with tempfile.TemporaryDirectory() as tmp:
        concat = []
        for idx, page in enumerate(pages, 1):
            frame = Path(tmp) / f"page-{idx:03d}.png"
            render_page(page, title, idx, len(pages), frame)
            duration = min(14.0, max(4.0, 0.42 * len(page)))
            concat.append(f"file '{frame}'\nduration {duration:.2f}")
        # Concat demuxer needs the last file repeated to honour duration.
        concat.append(f"file '{Path(tmp) / f'page-{len(pages):03d}.png'}'")
        list_file = Path(tmp) / "concat.txt"
        list_file.write_text("\n".join(concat) + "\n", encoding="utf-8")
        cmd = [
            "ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_file),
            "-vf", "fps=30,format=yuv420p", "-c:v", "libx264",
            "-preset", "medium", "-crf", "23", "-movflags", "+faststart",
            str(output),
        ]
        subprocess.run(cmd, check=True, capture_output=True, text=True)
    print(f"Wrote {output} ({len(pages)} pages, {len(lines)} lines)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
