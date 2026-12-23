#!/usr/bin/env python3
# SPDX-License-Identifier: 0BSD
"""Serve the site beside this file on this PC: python3 serve.py [PORT]

Then open http://localhost:8080/ in Chrome or Edge. Only this PC can reach it.
It needs Python 3.8 or later and nothing else."""

import http.server
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "site")
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json",
         ".webmanifest": "application/manifest+json", ".wasm": "application/wasm", ".svg": "image/svg+xml", ".png": "image/png"}


class Site(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self, body=True):
        path = self.path.split("?")[0].split("#")[0]
        if path.endswith("/"):
            path += "index.html"
        parts = [p for p in path.split("/") if p]
        file = os.path.join(ROOT, *parts)
        plain = all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]*", p) for p in parts)
        if not plain or not os.path.isfile(file):
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        size = os.path.getsize(file)
        first, last, status = 0, size - 1, 200
        m = re.fullmatch(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
        if m and int(m[1]) < size:
            first, last, status = int(m[1]), min(int(m[2] or last), last), 206
        self.send_response(status)
        self.send_header("Content-Type", TYPES.get(os.path.splitext(file)[1], "application/octet-stream"))
        self.send_header("Content-Length", str(last - first + 1))
        self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", f"bytes {first}-{last}/{size}")
        self.send_header("Cache-Control", "public, max-age=31536000, immutable" if re.match(r"/[a-z]/[0-9a-f]+/", path) else "no-cache")
        for name, value in (("Opener-Policy", "same-origin"), ("Embedder-Policy", "require-corp"), ("Resource-Policy", "same-origin")):
            self.send_header("Cross-Origin-" + name, value)
        self.end_headers()
        if not body:
            return
        with open(file, "rb") as f:
            f.seek(first)
            left = last - first + 1
            while left > 0:
                block = f.read(min(left, 1 << 18))
                if not block:
                    break
                self.wfile.write(block)
                left -= len(block)

    def do_HEAD(self):
        self.do_GET(body=False)

    def log_message(self, *args):
        pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    if not os.path.isfile(os.path.join(ROOT, "site.json")):
        sys.exit(f"serve: {ROOT} has no site.json")
    server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Site)
    server.daemon_threads = True
    print(f"Open http://localhost:{port}/ in Chrome or Edge. Ctrl-C stops the server.", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
