#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The colours of bunix for the desktop. Their source is design/tokens.json of
the page; what the page does not name (hover, pressed) is made from it here."""
import json


def hexed(c):
    return tuple(int(c.lstrip("#")[i:i + 2], 16) for i in (0, 2, 4))


def text(c):
    return "%02x%02x%02x" % tuple(c)


def mix(under, over, part):
    return text(round(u + (o - u) * part) for u, o in zip(hexed(under), hexed(over)))


def colours(path, mode):
    """All colours of one mode ("light" or "dark") as RRGGBB, without "#"."""
    t = json.load(open(path))
    c = {k: v.lstrip("#") for k, v in t[mode].items()}
    dark = mode == "dark"
    c.update({k: v[dark].lstrip("#") for k, v in t["dyes"].items()})
    c["hover"], c["press"] = mix(c["raised"], c["ink"], .06), mix(c["raised"], c["ink"], .12)
    c["bar"] = c["ground"] if dark else c["field"]
    c["bar-hover"], c["bar-press"] = mix(c["bar"], c["ink"], .07), mix(c["bar"], c["ink"], .13)
    c["select"] = t["terminal"][mode]["selection"].lstrip("#")
    c["close"], c["close-ink"] = ("b4513f" if dark else c["bad"]), "ffffff"
    c["terminal"] = t["terminal"][mode]
    return c


# What is different in each system: the accent, the line under the program that
# has the keyboard, the folders (front, back) and so the picture of "Files".
SYSTEMS = {
    "debian": {"light": ("1f4c56", "8a4a55"), "dark": ("9fc4bf", "d9b98a"), "folder": ("487f80", "253f43")},
    "ubuntu": {"light": ("9a4a2c", "6b2f43"), "dark": ("e6a07c", "e0a95c"), "folder": ("c46f48", "7d3d2a")},
    "arch": {"light": ("27508a", "a06a38"), "dark": ("9dbbe6", "d9ab7c"), "folder": ("4f7db5", "27466f")},
    "alpine": {"light": ("3f5f38", "a06f28"), "dark": ("b3cf9c", "d9ab5c"), "folder": ("6f9457", "3a5433")},
}


def of_system(path, mode, system):
    c, s = colours(path, mode), SYSTEMS[system]
    c["go"], c["weft"] = s[mode]
    c["folder"], c["folder-back"] = s["folder"]
    c["select"] = mix(c["raised"], c["go"], .20 if mode == "light" else .30)
    return c
