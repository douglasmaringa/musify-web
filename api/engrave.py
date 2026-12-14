"""Draws the score on the server, so the browser only has to show finished pages.

MusicXML -> SVG pages with Verovio, in two widths: "wide" for computers and
print, "narrow" for phones. Every bar is a <g class="measure"> in page order,
which is how the app highlights the bar being played.
"""
from __future__ import annotations

from pathlib import Path

LAYOUTS = {
    # page width in tenths of a millimetre at the given scale
    "wide": {"pageWidth": 2100, "scale": 40, "spacingSystem": 14},
    "narrow": {"pageWidth": 1150, "scale": 40, "spacingSystem": 12},
}


def engrave(musicxml: str, out_dir: Path) -> dict[str, int]:
    """Writes <out_dir>/<layout>/<n>.svg and returns how many pages each layout has."""
    import verovio

    pages = {}
    for name, opt in LAYOUTS.items():
        verovio.enableLog(verovio.LOG_ERROR)
        tk = verovio.toolkit()
        tk.setOptions({
            "pageWidth": opt["pageWidth"], "scale": opt["scale"], "spacingSystem": opt["spacingSystem"],
            "pageHeight": 2970, "adjustPageHeight": True, "breaks": "auto",
            "pageMarginLeft": 60, "pageMarginRight": 60, "pageMarginTop": 60, "pageMarginBottom": 60,
            "footer": "none", "header": "auto" if name == "wide" else "none",
            "svgViewBox": True, "svgRemoveXlink": True, "condense": "none",
        })
        if not tk.loadData(musicxml):
            return {}
        d = out_dir / name
        d.mkdir(parents=True, exist_ok=True)
        n = tk.getPageCount()
        for i in range(1, n + 1):
            svg = tk.renderToSVG(i)
            (d / f"{i}.svg").write_text(svg, encoding="utf-8")
        pages[name] = n
    return pages
