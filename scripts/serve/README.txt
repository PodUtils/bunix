bunix: a real Linux in a browser tab

This is a test version. An update can make a machine that you start with it
unusable. Do not keep anything in it that you need.

1. Start the small server in this directory.
   Windows:        powershell -ExecutionPolicy Bypass -File serve.ps1
   Linux, macOS:   python3 serve.py
2. Open http://localhost:8080/ in Chrome or Edge (version 137 or later).
3. Click "Start Linux".

The directory site/ is the whole site. Any web server can send it: the page
needs https (or localhost), and two headers that docs/hosting.md of the
repository names.

The Linux in the tab gets its raw connections through a relay. The file
site/relay.json is not in this archive, because its token ends after three
days. To make one, run in a checkout of the repository:
   node app/relay-file.ts site/relay.json
and write { "relayFile": "relay.json" } into site/config.json.
Without it, plain web names work, and other connections do not.

Licences and the source of the kernel, the emulator and the Debian packages:
THIRD_PARTY.md, SOURCES.md
https://github.com/PodUtils/bunix
