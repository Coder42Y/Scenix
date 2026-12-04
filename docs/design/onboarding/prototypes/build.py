#!/usr/bin/env python3
"""把 *.src.html 里的 {{font:文件名}}、{{icon:名称}} 内联成单文件原型（断网可开）。

  python3 build.py            # 构建同目录下所有 *.src.html → *.html
字体和图标来自 design-taste 素材库的缓存（先 fetch.py lucide geist jetbrains-mono ibm-plex-sans）。
"""
import base64
import re
import sys
from pathlib import Path

CACHE = Path("/Users/kris/Codes/design-taste/design-library/.cache")
FONT_DIRS = ["geist/package/files", "jetbrains-mono/package/files", "ibm-plex-sans/package/files", "inter-tight/package/files"]
ICON_DIR = CACHE / "lucide/package/icons"


def font(name):
    for directory in FONT_DIRS:
        path = CACHE / directory / f"{name}.woff2"
        if path.exists():
            return "data:font/woff2;base64," + base64.b64encode(path.read_bytes()).decode()
    sys.exit(f"找不到字体 {name}")


def icon(name):
    path = ICON_DIR / f"{name}.svg"
    if not path.exists():
        sys.exit(f"找不到图标 {name}")
    svg = path.read_text()
    svg = re.sub(r"<!--.*?-->", "", svg, flags=re.S)
    # 只清理最外层 <svg> 的尺寸和 class，子元素（如 <rect width height>）必须原样保留。
    svg = re.sub(r"<svg\b[^>]*>", lambda m: re.sub(r'\s(width|height|class)="[^"]*"', "", m.group(0)), svg, count=1)
    return svg.replace("<svg", '<svg class="i" aria-hidden="true"', 1).strip()


BRAND_DIR = Path(__file__).resolve().parents[2] / "brand"


def brand(name):
    """品牌图标（单色，跟随 currentColor）；没有官方图标的用 {{icon:}} 的 Lucide 代替。"""
    svg = (BRAND_DIR / f"{name}.svg").read_text().strip()
    return svg.replace("<svg", '<svg class="i" aria-hidden="true"', 1)


def build(source):
    text = source.read_text()
    text = re.sub(r"\{\{include:([^}]+)\}\}", lambda m: (source.parent / m.group(1)).read_text(), text)
    text = re.sub(r"\{\{font:([^}]+)\}\}", lambda m: font(m.group(1)), text)
    text = re.sub(r"\{\{brand:([^}]+)\}\}", lambda m: brand(m.group(1)), text)
    text = re.sub(r"\{\{icon:([^}]+)\}\}", lambda m: icon(m.group(1)), text)
    target = source.with_name(source.name.replace(".src.html", ".html"))
    target.write_text(text)
    print(f"{target.name}  {len(text) // 1024} KB")


if __name__ == "__main__":
    folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).parent
    for source in sorted(folder.glob("*.src.html")):
        build(source)
