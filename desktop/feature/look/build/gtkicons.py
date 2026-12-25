#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""The icon theme of the GTK programs, bunix-light and bunix-dark.

Only names that the programs of the features ask for, and only pictures: GTK
puts them into its cache in the build, so a program maps them and reads no
SVG. What is not here comes from Adwaita."""
import os, re
from concurrent.futures import ThreadPoolExecutor
import icons

PLACES = """folder folder-open folder-documents folder-download folder-music folder-pictures folder-videos folder-templates folder-publicshare folder-remote
folder-recent folder-saved-search folder-new user-home user-desktop user-trash user-trash-full network-workgroup network-server start-here"""
TYPES = """text-x-generic text-plain text-html text-css text-x-script text-x-python text-x-csrc application-x-executable application-x-shellscript application-pdf application-json
application-xml application-zip application-x-tar application-x-7z-compressed application-x-compressed-tar application-x-deb package-x-generic image-x-generic image-svg+xml
audio-x-generic video-x-generic font-x-generic x-office-document x-office-spreadsheet x-office-presentation x-office-drawing inode-directory unknown application-octet-stream text-markdown"""
DEVICES = """drive-harddisk drive-removable-media drive-optical media-removable media-optical media-flash computer printer input-keyboard input-mouse audio-card video-display camera-photo"""
ACTIONS = """go-previous go-next go-up go-down go-home go-jump go-first go-last view-refresh view-list-icons view-list-details view-list-compact view-grid view-sort-ascending
view-sort-descending view-fullscreen view-restore edit-copy edit-cut edit-paste edit-delete edit-undo edit-redo edit-clear edit-find edit-find-replace edit-rename edit-select-all document-new
document-open document-open-recent document-save document-save-as document-print document-properties document-revert document-send folder-new list-add list-remove tab-new window-new window-close
application-exit process-stop help-about help-contents bookmark-new zoom-in zoom-out zoom-original zoom-fit-best system-run system-search media-playback-start media-playback-stop
media-eject open-menu archive-extract archive-insert format-text-bold format-text-italic preferences-other user-bookmarks"""
STATUS = """dialog-information dialog-warning dialog-error dialog-question dialog-password image-missing image-loading folder-drag-accept security-high security-low audio-volume-high audio-volume-low
audio-volume-medium audio-volume-muted network-wired network-offline starred non-starred"""
EMBLEMS = "emblem-default emblem-symbolic-link emblem-readonly emblem-unreadable emblem-important emblem-favorite emblem-shared"
SIZES = {"places": (16, 22, 24, 32, 48, 64), "mimetypes": (16, 22, 24, 32, 48, 64), "devices": (16, 22, 24, 32, 48, 64), "actions": (16, 22, 24), "status": (16, 22, 24, 48), "emblems": (16, 22)}
NAMES = {"places": PLACES, "mimetypes": TYPES, "devices": DEVICES, "actions": ACTIONS, "status": STATUS, "emblems": EMBLEMS}


def signs(adwaita):
    """All one-colour signs of Adwaita that a window can show: {name: file}."""
    found = {}
    for d in ("actions", "places", "devices", "status", "mimetypes", "ui", "categories", "emblems"):
        base = "%s/symbolic/%s" % (adwaita, d)
        for f in sorted(os.listdir(base)) if os.path.isdir(base) else ():
            if f.endswith("-symbolic.svg") and "rtl" not in f:
                found.setdefault(f[:-4], "%s/%s" % (base, f))
    return found


def make(out, papirus, adwaita, c, mode, double=False, apps=None):
    jobs, dirs = [], []
    for kind, names in NAMES.items():
        for size, times in [(s, t) for s in SIZES[kind] for t in ((1, 2) if double else (1,))]:
            d = "%dx%d%s/%s" % (size, size, "@2" if times == 2 else "", kind)
            dirs.append((d, size, kind, times))
            os.makedirs("%s/%s" % (out, d), exist_ok=True)
            for name in names.split():
                svg = papirus.svg(name, size * times)
                if svg:  # the signs of Papirus have the colour of the text
                    svg = re.sub(r"currentColor|#444444|#dfdfdf", "#" + c["ink"], svg)
                    jobs.append(("%s/%s/%s.png" % (out, d, name), svg, size * times))
    # At scale 2 GTK gives such a picture twice its room; there the SVG files of Adwaita are used.
    for times in () if double else (1,):
        d = "16x16%s/signs" % ("@2" if times == 2 else "")
        dirs.append((d, 16, "actions", times))
        os.makedirs("%s/%s" % (out, d), exist_ok=True)
        for name, path in signs(adwaita).items():
            jobs.append(("%s/%s/%s.symbolic.png" % (out, d, name), re.sub(r"#[0-9a-fA-F]{6}\b", "#000000", open(os.path.realpath(path)).read()), 16 * times))
    # The programs: their windows show the same round picture as the dock.
    for size, times in [(s, t) for s in (16, 24, 32, 48) for t in ((1, 2) if double else (1,))]:
        d = "%dx%d%s/apps" % (size, size, "@2" if times == 2 else "")
        dirs.append((d, size, "apps", times))
        os.makedirs("%s/%s" % (out, d), exist_ok=True)
        for name, draw in (apps or {}).items():
            draw(size * times).save("%s/%s/%s.png" % (out, d, name), optimize=True)
    with ThreadPoolExecutor() as pool:
        list(pool.map(lambda j: icons.draw(j[1], j[2]).save(j[0], optimize=True), jobs))
    with open(out + "/index.theme", "w") as f:
        f.write("[Icon Theme]\nName=bunix %s\nInherits=Adwaita,hicolor\nExample=folder\nDirectories=%s\n" % (mode, ",".join(d for d, _, _, _ in dirs)))
        for d, size, kind, times in dirs:
            f.write("\n[%s]\nSize=%d\nScale=%d\nContext=%s\nType=Fixed\n" % (d, size, times, {"mimetypes": "MimeTypes", "apps": "Applications"}.get(kind, kind.capitalize())))
    return len(jobs)
