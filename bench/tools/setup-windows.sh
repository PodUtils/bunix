#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Prepare a Windows host, in the shell of Git for Windows. setup.sh runs on a
# Linux host first. Copy these files from its $BENCH_WORK to the same places
# below $BENCH_WORK of the Windows host:
#
#   dist/unkernel  images/*.erofs  images/tools-*.ext4  images/tools-*.sha256
#   inputs/*.txt   inputs/SHA256   bin/windows   unseen (for debianwork)
#
# and references.json of a session with the native targets. This script checks
# the files and builds winjob.exe. It changes nothing in Windows.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
W=$(cygpath -u "${BENCH_WORK:?set BENCH_WORK, for example C:/bench/work}")
csc=/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe
mkdir -p "$W/bin/windows"
"$csc" -nologo -optimize+ -platform:x64 -warnaserror+ -nowarn:0649,0169 \
	-out:"$(cygpath -w "$W/bin/windows/winjob.exe")" "$(cygpath -w "$here/winjob.cs")"
(cd "$W/inputs" && sha256sum -c --quiet SHA256)
for f in "$W"/images/tools-*.ext4; do
	echo "$(tr -d '\r\n' <"$f.sha256")  $f" | sha256sum -c --quiet
done
echo "setup: ready in $W"
