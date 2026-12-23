#!/bin/bash
# SPDX-License-Identifier: 0BSD
# Runs in the system under test (Debian, set "work"): build zlib without and
# with the wrapper, with one job of make, and print the log of wrap.c.
set -eu
W=/root/work
build() {
	rm -rf /root/zlib && mkdir /root/zlib && cd /root/zlib
	"$1" unpack && tar -xzf $W/zlib.tar.gz --strip-components=1
	"$1" configure && ./configure >/dev/null
	"$1" make && make -s -j1 >/dev/null 2>&1
	"$1" "make test" && [ "$(make -s test 2>&1 | grep -c OK)" -ge 2 ]
	"$1" end
}
TIMEFORMAT=%R
echo "plain $({ time build true; } 2>&1)"

gcc -O2 -o /tmp/mark /tmp/wrap.c
tools="gcc as ld make dash ar ranlib nm sed cat rm cp mv ln grep tr expr uname date tee wc head tail ldconfig chmod mkdir sort cmp diff touch basename dirname tar gzip"
paths="$(gcc -print-prog-name=cc1) $(gcc -print-prog-name=collect2)"
for t in $tools; do paths="$paths $(command -v "$t" || true)"; done
for p in $paths; do
	p=$(readlink -f "$p")
	if [ -e "$p.real" ] || [ "${p%.real}" != "$p" ]; then continue; fi
	# rename() puts the wrapper in place in one step: this script uses the
	# same programs.
	cp -p "$p" "$p.real"
	cp /tmp/mark "$p.new"
	perl -e 'rename $ARGV[0], $ARGV[1] or die' "$p.new" "$p"
done
rm -f /tmp/profile.log
echo "profiled $({ time build /tmp/mark; } 2>&1)"
echo LOG
cat.real /tmp/profile.log
