# SPDX-License-Identifier: 0BSD
"""Small signs have one continuous face and one soft shoulder."""
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd


def outline(name):
    im = Image.new("L", (96, 96))
    draw = ImageDraw.Draw(im)
    if name == "folder":
        draw.rounded_rectangle((5, 16, 43, 49), radius=6, fill=255)
        draw.rounded_rectangle((5, 26, 91, 82), radius=6, fill=255)
    elif name == "bin":
        draw.rounded_rectangle((24, 24, 73, 88), radius=7, fill=255)
        draw.rounded_rectangle((15, 21, 82, 32), radius=4, fill=255)
        draw.rounded_rectangle((35, 11, 61, 24), radius=4, fill=255)
    elif name == "firefox":
        draw.arc((13, 12, 85, 84), 298, 608, fill=255, width=13)
        draw.polygon([(65, 7), (84, 18), (83, 36), (67, 29), (72, 23)], fill=255)
    elif name == "mark":
        for x, y, w, h in ((29, 13, 10, 47), (29, 70, 10, 12), (57, 13, 10, 13),
                           (57, 36, 10, 46), (12, 28, 12, 10), (45, 28, 39, 10),
                           (12, 58, 40, 10), (73, 58, 11, 10)):
            draw.rectangle((x, y, x+w, y+h), fill=255)
    elif name == "prompt":
        draw.line([(17, 22), (44, 43), (17, 64)], fill=255, width=10)
        draw.rounded_rectangle((44, 66, 82, 74), radius=3, fill=255)
    elif name == "picture":
        draw.polygon([(8, 79), (33, 44), (49, 59), (64, 36), (89, 79)], fill=255)
        draw.ellipse((17, 16, 34, 33), fill=255)
    else:
        draw.polygon([(21, 8), (59, 8), (78, 28), (78, 87), (21, 87)], fill=255)
        for y in (45, 58, 71):
            draw.rectangle((32, y, 67, y+4), fill=0)
    return im


def shoulder(mask, width):
    boundary = nd.distance_transform_edt(np.pad(mask > .45, 1))[1:-1, 1:-1]
    t = np.clip((boundary-.35)/max(.75, width), 0, 1)
    return mask*np.sqrt(t*(2-t))


def stamp(name, w, h, k):
    mask = np.asarray(outline(name).resize((w, h), Image.Resampling.LANCZOS))/255
    return shoulder(mask, min(2.4*k, .065*min(w, h)))


def toolbar_glyph(rgb):
    h, w = rgb.shape[:2]
    if min(h, w) < 3:
        return np.zeros((h, w), np.float32)
    border = np.concatenate((rgb[0], rgb[-1], rgb[:, 0], rgb[:, -1]))
    ground = np.median(border, axis=0)
    contrast = np.max(abs(rgb-ground), axis=2)
    mask = np.clip((contrast-18)/70, 0, 1)
    # A control can have a border around the hit target.
    labels, count = nd.label(mask > .4, np.ones((3, 3), bool))
    for index, pair in enumerate(nd.find_objects(labels, max_label=count), 1):
        if pair and pair[0].stop-pair[0].start >= h-1 and pair[1].stop-pair[1].start >= w-1:
            if w > 23 or h > 23:
                mask[labels == index] = 0
    return nd.gaussian_filter(mask.astype(np.float32), .39)
