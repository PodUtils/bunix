#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Make the files that the tests of real work use, always the same ones.

    material.py DIR

  DIR/letter.docx   20 pages: headings, paragraphs, a table on each page
  DIR/sums.xlsx     2,000 rows; F2002 is the sum of the column F
  DIR/site/         a page of a realistic size: 600 paragraphs, 60 pictures,
                    a style sheet of 150 KB and a script of 400 KB
  DIR/form.html     a form, a link to a file of 5 MB, a video
  DIR/speed.html    a fixed work load for the JavaScript engine

The photo and the video need ImageMagick and ffmpeg (material.sh).
"""
import os
import random
import struct
import sys
import zipfile
import zlib

R = random.Random(20261223)
WORDS = ("system page window memory kernel browser process letter table machine paper river stone garden signal "
         "winter number garden music travel bridge engine market silver story doctor morning history station "
         "reader window simple follow report change answer result report under over after before between").split()


def sentence():
    w = [R.choice(WORDS) for _ in range(R.randint(7, 16))]
    return " ".join(w).capitalize() + "."


def paragraph(n=5):
    return " ".join(sentence() for _ in range(n))


def zip_write(path, files):
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as z:
        for name, data in files:
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            z.writestr(info, data)


XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PKG = "http://schemas.openxmlformats.org/package/2006"


def docx(path):
    w = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"'

    def run(t, extra=""):
        return f'<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/>{extra}</w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>'

    body = []
    for page in range(1, 21):
        brk = '<w:pageBreakBefore/>' if page > 1 else ""
        body.append(f'<w:p><w:pPr><w:pStyle w:val="Heading1"/>{brk}</w:pPr>{run(f"Chapter {page}: {sentence()[:-1]}", "<w:b/><w:sz w:val=\"32\"/>")}</w:p>')
        for _ in range(5):
            body.append(f"<w:p><w:pPr><w:jc w:val=\"both\"/></w:pPr>{run(paragraph())}</w:p>")
        rows = "".join("<w:tr>" + "".join(f'<w:tc><w:tcPr><w:tcW w:w="2300" w:type="dxa"/></w:tcPr><w:p>{run(R.choice(WORDS) if c else str(r))}</w:p></w:tc>' for c in range(4)) + "</w:tr>" for r in range(6))
        borders = "".join(f'<w:{s} w:val="single" w:sz="4" w:color="808080"/>' for s in ("top", "left", "bottom", "right", "insideH", "insideV"))
        body.append(f"<w:tbl><w:tblPr><w:tblW w:w=\"9200\" w:type=\"dxa\"/><w:tblBorders>{borders}</w:tblBorders></w:tblPr>{rows}</w:tbl>")
        body.append(f"<w:p>{run(f'End of page {page}.')}</w:p>")
    zip_write(path, [
        ("[Content_Types].xml", XML + f'<Types xmlns="{PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
        ("_rels/.rels", XML + f'<Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="word/document.xml"/></Relationships>'),
        ("word/document.xml", XML + f'<w:document {w}><w:body>{"".join(body)}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>'),
    ])


def xlsx(path):
    m = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"'
    rows = ['<row r="1">' + "".join(f'<c r="{c}1" t="inlineStr"><is><t>{t}</t></is></c>' for c, t in zip("ABCDEF", ("Item", "Name", "Count", "Price", "Rate", "Sum"))) + "</row>"]
    for r in range(2, 2002):
        n, p, q = R.randint(1, 90), R.randint(100, 9999) / 100, R.choice((0, 7, 19))
        rows.append(f'<row r="{r}"><c r="A{r}"><v>{r - 1}</v></c><c r="B{r}" t="inlineStr"><is><t>{R.choice(WORDS)}</t></is></c><c r="C{r}"><v>{n}</v></c><c r="D{r}"><v>{p}</v></c><c r="E{r}"><v>{q}</v></c><c r="F{r}"><f>C{r}*D{r}*(1+E{r}/100)</f></c></row>')
    rows.append('<row r="2002"><c r="F2002"><f>SUM(F2:F2001)</f></c></row>')
    zip_write(path, [
        ("[Content_Types].xml", XML + f'<Types xmlns="{PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'),
        ("_rels/.rels", XML + f'<Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>'),
        ("xl/workbook.xml", XML + f'<workbook {m} xmlns:r="{REL}"><sheets><sheet name="Sums" sheetId="1" r:id="rId1"/></sheets><calcPr fullCalcOnLoad="1"/></workbook>'),
        ("xl/_rels/workbook.xml.rels", XML + f'<Relationships xmlns="{PKG}/relationships"><Relationship Id="rId1" Type="{REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'),
        ("xl/worksheets/sheet1.xml", XML + f"<worksheet {m}><sheetData>{''.join(rows)}</sheetData></worksheet>"),
    ])


def png(path, w, h, seed):
    """A picture with soft colours and some noise, so that it does not pack to nothing."""
    r, raw = random.Random(seed), bytearray()
    a, b, c = r.random(), r.random(), r.random()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            n = r.randint(0, 24)
            raw += bytes((int(110 + 100 * a * x / w) + n, int(90 + 120 * b * y / h) + n, int(100 + 110 * c * (x + y) / (w + h)) + n))

    def chunk(t, d):
        return struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    with open(path, "wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(bytes(raw), 6)) + chunk(b"IEND", b""))


def site(d):
    os.makedirs(d, exist_ok=True)
    for i in range(20):
        png(f"{d}/p{i}.png", 240, 160, i)
    css = ["body{font:16px/1.5 sans-serif;margin:0;color:#222;background:#fafafa}main{max-width:900px;margin:auto;padding:1em}nav{position:sticky;top:0;background:#234;color:#fff;padding:.6em 1em}nav a{color:#cde;margin-right:1em}.card{border:1px solid #ccc;border-radius:8px;padding:1em;margin:1em 0;box-shadow:0 1px 4px #0002;background:#fff}.card img{float:right;margin:0 0 .5em 1em;border-radius:6px}h2{color:#246}"]
    css += [f".u{i}{{padding:{i % 9}px;color:#{i % 4096:03x};margin-left:{i % 13}px}}.u{i}:hover>a.k{i}{{text-decoration:underline}}" for i in range(1500)]
    open(f"{d}/s.css", "w").write("\n".join(css))
    js = [f"function f{i}(a,b){{const t=[];for(let i=0;i<{i % 7 + 1};i++)t.push(a*i+b);return t.map((x)=>x*{i % 11 + 1}).reduce((x,y)=>x+y,0)}}" for i in range(3200)]
    js.append("let sum=0;for(let i=0;i<3200;i++)sum+=globalThis['f'+i]?.(i,1)??0;")
    js.append("document.querySelectorAll('.card').forEach((c,i)=>{const b=document.createElement('button');b.textContent='Note '+i;b.onclick=()=>c.classList.toggle('u'+i);c.append(b)});")
    js.append("addEventListener('load',()=>requestAnimationFrame(()=>setTimeout(()=>{document.title='loaded';navigator.sendBeacon('/done?load='+Math.round(performance.now()))},0)));")
    open(f"{d}/s.js", "w").write("\n".join(js))
    cards = []
    for i in range(120):
        im = f'<img src="p{i % 20}.png?{i}" width="240" height="160" alt="">' if i % 2 == 0 else ""
        cards.append(f'<section class="card u{i}"><h2 id="c{i}">{sentence()[:-1]}</h2>{im}' + "".join(f'<p class="u{R.randrange(1500)}">{paragraph()} <a class="k{i}" href="#c{(i * 7) % 120}">{R.choice(WORDS)}</a></p>' for _ in range(5)) + "</section>")
    open(f"{d}/index.html", "w").write(f'<!doctype html><meta charset="utf-8"><title>loading</title><link rel="stylesheet" href="s.css"><nav>{"".join(f"<a href=#c{i * 10}>{R.choice(WORDS)}</a>" for i in range(10))}</nav><main><h1>Stored page</h1>{"".join(cards)}</main><script src="s.js"></script>')


FORM = """<!doctype html><meta charset="utf-8"><title>form</title>
<style>body{font:18px sans-serif;margin:2em;background:#fff}input{font:inherit;width:20em;padding:.3em}</style>
<h1>Form</h1>
<form action="/form" method="get"><label>Name <input name="name" autofocus></label> <button>Send</button></form>
<p><a id="file" href="/big.bin" download>A file of 5 MB</a></p>
"""
VIDEO = """<!doctype html><meta charset="utf-8"><title>video</title><style>body{margin:0;background:#000}</style>
<video src="/clip.webm" width="854" height="480" autoplay muted></video>
<script>
const v = document.querySelector("video"), t0 = performance.now(); let first = 0;
v.onplaying = () => { first ||= performance.now() - t0; };
v.onended = () => { const q = v.getVideoPlaybackQuality(); const s = new URLSearchParams({ first: Math.round(first), wall: Math.round(performance.now() - t0), shown: q.totalVideoFrames - q.droppedVideoFrames, all: q.totalVideoFrames }); document.title = "video done"; navigator.sendBeacon("/video?" + s); };
v.onerror = () => navigator.sendBeacon("/video?error=" + encodeURIComponent(v.error.message));
</script>
"""
SPEED = """<!doctype html><meta charset="utf-8"><title>speed</title><pre id="o" style="font-size:20px">running</pre>
<script>
// A fixed work load, each part some hundred ms on a PC. The checks are fixed too.
const parts = {
	numbers() { let x = 123456789, s = 0; for (let i = 0; i < 2e7; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; s = (s + (x & 255)) | 0; } return s; },
	floats() { const n = 90, a = [], b = []; for (let i = 0; i < n * n; i++) { a.push(i % 7 + .5); b.push(i % 5 - .5); } let t = 0; for (let k = 0; k < 6; k++) for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) { let s = 0; for (let m = 0; m < n; m++) s += a[i * n + m] * b[m * n + j]; t += s; } return Math.round(t); },
	objects() { const m = new Map(); for (let i = 0; i < 2e5; i++) { const k = "k" + (i * 7919 % 50021); m.set(k, (m.get(k) || 0) + 1); } let s = 0; for (const [k, v] of m) s += k.length * v; return s; },
	json() { const o = Array.from({ length: 4000 }, (_, i) => ({ id: i, name: "name " + i, tags: ["a", "b", String(i % 10)], v: i / 3 })); let n = 0; for (let i = 0; i < 8; i++) n += JSON.stringify(JSON.parse(JSON.stringify(o))).length; return n; },
	text() { let s = ""; for (let i = 0; i < 30000; i++) s += "word" + i % 97 + " "; let n = 0; for (let i = 0; i < 20; i++) { n += s.split(" ").length; n += (s.match(/word[1-5]\\d /g) || []).length; } return n; },
	page() { const d = document.createElement("div"); document.body.append(d); let h = 0; for (let r = 0; r < 12; r++) { d.replaceChildren(); for (let i = 0; i < 600; i++) { const e = document.createElement("p"); e.className = "c" + i % 9; e.textContent = "row " + i; d.append(e); } h += d.offsetHeight > 0 ? 1 : 0; } d.remove(); return h; },
};
setTimeout(() => { const r = {}; for (const [k, f] of Object.entries(parts)) { const t = performance.now(), v = f(); r[k] = Math.round((performance.now() - t) * 10) / 10; r[k + "_is"] = v; } document.title = "speed done"; o.textContent = JSON.stringify(r, null, 1); fetch("/speed?" + new URLSearchParams(r)); }, 500);
</script>
"""


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    d = sys.argv[1]
    os.makedirs(d, exist_ok=True)
    docx(f"{d}/letter.docx")
    xlsx(f"{d}/sums.xlsx")
    site(f"{d}/site")
    for name, text in (("form.html", FORM), ("video.html", VIDEO), ("speed.html", SPEED)):
        open(f"{d}/{name}", "w").write(text)
    with open(f"{d}/big.bin", "wb") as f:
        f.write(R.randbytes(5 << 20))


main()
