#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The frame of the windows: a theme for IceWM, for one mode and one dpi.

Each part is drawn 8 times larger and made smaller, so that lines are smooth.
IceWM cuts the corners with a mask of one bit; a pixel at the edge has the
colour of the line."""
import os
from PIL import Image, ImageDraw

Z = 8


def rgb(h):
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def png(path, im):
    """IceWM also takes XPM, but to read that text costs ten times more."""
    im = im.convert("RGBA")
    if min(im.getchannel("A").getextrema()) == 255:
        im = im.convert("RGB").quantize(256, dither=Image.NONE) if len(im.getcolors(1 << 20)) <= 256 else im.convert("RGB")
    im.save(path, optimize=True)


def corner(size, radius, fill, line):
    big = Image.new("RGBA", (size * Z, size * Z))
    d, far = ImageDraw.Draw(big), 4 * size * Z
    d.rounded_rectangle((0, 0, far, far), radius * Z, fill=line)
    d.rounded_rectangle((Z, Z, far, far), (radius - 1) * Z, fill=fill)
    im = big.resize((size, size), Image.BOX)
    im.putdata([(r, g, b, 255) if a >= 128 else (0, 0, 0, 0) for r, g, b, a in im.getdata()])
    return im


def glyph(d, kind, x, y, r, w, ink):
    def line(*p):
        d.line([(x + a * r, y + b * r) for a, b in p], fill=ink, width=w, joint="curve")
    if kind == "close":
        line((-1, -1), (1, 1)), line((-1, 1), (1, -1))
    elif kind == "minimize":
        line((-1, .1), (1, .1))
    elif kind == "maximize":
        d.rounded_rectangle((x - r, y - r, x + r, y + r), w, outline=ink, width=w)
    else:
        q = r * .5
        d.rounded_rectangle((x - r, y - r + q, x + r - q, y + r), w, outline=ink, width=w)
        d.line([(x - r + q, y - r + w / 2), (x + r - w / 2, y - r + w / 2), (x + r - w / 2, y + r - q)], fill=ink, width=w, joint="curve")


def button(kind, w, h, scale, fill, ink, plates, ink_on, dots):
    """Two pictures below each other: at rest or under the pointer, and pressed."""
    im = Image.new("RGB", (w * Z, 2 * h * Z), fill)
    d = ImageDraw.Draw(im)
    for part, plate in enumerate(plates):
        top, col = part * h * Z, ink_on if plate else ink
        x, y = w * Z / 2, top + h * Z / 2
        if dots:
            r = 8.5 * scale * Z
            d.ellipse((x - r, y - r, x + r, y + r), fill=dots)
            if plate:
                glyph(d, kind, x, y, 3 * scale * Z, round(1.4 * scale * Z), (255, 255, 255))
            continue
        if plate:
            d.rectangle((0, top, w * Z, top + h * Z - 1), fill=plate)
        glyph(d, kind, x, y, 5 * scale * Z, round(1.2 * scale * Z), col)
    return im.resize((w, 2 * h), Image.LANCZOS)


def make(out, c, dpi, font, round_buttons=False):
    scale, s = dpi / 96, lambda n: (n * dpi + 48) // 96
    border, height, width = s(4), s(32), s(34 if round_buttons else 46)
    os.makedirs(out, exist_ok=True)
    states = {"A": (rgb(c["raised"]), rgb(c["ink"]), rgb(c["edge"])), "I": (rgb(c["field"]), rgb(c["soft"]), rgb(c["line"]))}
    for name, (fill, ink, line) in states.items():
        tl = corner(border + height, s(c["round"]), fill, line)
        flips = {"TL": tl, "TR": tl.transpose(Image.FLIP_LEFT_RIGHT)}
        flips["BL"], flips["BR"] = (flips[k].transpose(Image.FLIP_TOP_BOTTOM) for k in ("TL", "TR"))
        top = Image.new("RGB", (64, border), fill)
        top.paste(line, (0, 0, 64, 1))
        left = Image.new("RGB", (border, 64), fill)
        left.paste(line, (0, 0, 1, 64))
        flips.update(T=top, B=top.transpose(Image.FLIP_TOP_BOTTOM), L=left, R=left.transpose(Image.FLIP_LEFT_RIGHT))
        for part, im in flips.items():
            png("%s/frame%s%s.png" % (out, name, part), im)
            png("%s/dframe%s%s.png" % (out, name, part), im)
    for name in "AIO":
        fill, ink, _ = states["I" if name == "I" else "A"]
        for kind in ("close", "minimize", "maximize", "restore"):
            bad = kind == "close"
            over, down = (rgb(c["close"]),) * 2 if bad else (rgb(c["hover"]), rgb(c["press"]))
            dot = rgb(c["line"] if name == "I" else c[{"close": "madder", "minimize": "weld"}.get(kind, "teal")]) if round_buttons else None
            png("%s/%s%s.png" % (out, kind, name), button(kind, width, height, scale, fill, ink, (over if name == "O" else None, down), rgb(c["close-ink"]) if bad else ink, dot))
    col = lambda k: "rgb:%s/%s/%s" % tuple(c[k][i:i + 2].upper() for i in (0, 2, 4))
    ui = "%s:pixelsize=%d" % (font, s(14))
    values = {
        "ThemeDescription": "bunix", "Look": None, "Gradients": "", "BorderSizeX": border, "BorderSizeY": border, "DlgBorderSizeX": border, "DlgBorderSizeY": border,
        "CornerSizeX": s(24), "CornerSizeY": s(24), "TitleBarHeight": height, "TitleBarJustify": 50 if round_buttons else 0, "TitleBarHorzOffset": s(4),
        "ShowMenuButtonIcon": 1, "RolloverButtonsSupported": 1, "TitleButtonsLeft": "s", "TitleButtonsRight": "xmi", "SmallIconSize": s(16), "MenuIconSize": s(16),
        "LargeIconSize": s(32), "HugeIconSize": s(48), "ScrollBarX": s(12), "ScrollBarY": s(12), "QuickSwitchHorzMargin": s(12), "QuickSwitchVertMargin": s(12), "QuickSwitchIconMargin": s(8),
        "QuickSwitchIconBorder": s(6), "TitleFontNameXft": "%s:semibold:pixelsize=%d" % (font, s(14))}
    values.update({k + "FontNameXft": ui for k in ("Menu", "QuickSwitch", "Status", "NormalButton", "ActiveButton", "ListBox", "ToolTip", "Label", "Input")})
    values.update({"Color" + k: col(v) for k, v in {
        "ActiveBorder": "raised", "NormalBorder": "field", "ActiveTitleBar": "raised", "ActiveTitleBarText": "ink", "NormalTitleBar": "field", "NormalTitleBarText": "soft",
        "ActiveTitleButton": "raised", "NormalTitleButton": "field", "NormalMenu": "raised", "NormalMenuItemText": "ink", "ActiveMenuItem": "hover", "ActiveMenuItemText": "ink",
        "DisabledMenuItemText": "soft", "QuickSwitch": "raised", "QuickSwitchText": "ink", "QuickSwitchActive": "press", "QuickSwitchBorder": "line", "Dialog": "raised", "MoveSizeStatus": "raised",
        "MoveSizeStatusText": "ink", "NormalButton": "field", "NormalButtonText": "ink", "ActiveButton": "press", "ActiveButtonText": "ink", "ToolTip": "ink", "ToolTipText": "raised",
        "Label": "raised", "LabelText": "ink", "Input": "field", "InputText": "ink", "InputSelection": "select", "InputSelectionText": "ink", "ListBox": "raised", "ListBoxText": "ink",
        "ListBoxSelected": "select", "ListBoxSelectedText": "ink", "ScrollBar": "field", "ScrollBarSlider": "line", "ScrollBarButton": "field", "ScrollBarArrow": "soft"}.items()})
    with open(out + "/default.theme", "w") as f:
        f.write("# SPDX-License-Identifier: 0BSD\n")
        for k, v in values.items():
            f.write("Look=flat\n" if v is None else "%s=%s\n" % (k, v if isinstance(v, int) else '"%s"' % v))
