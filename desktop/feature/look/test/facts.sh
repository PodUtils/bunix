#!/bin/bash
# SPDX-License-Identifier: 0BSD
# A tool for the hand of whoever works on the look, in its container: short, and not part of any build.
# shellcheck disable=SC2046,SC2164,SC2155,SC2034,SC2115,SC2038,SC2140,SC1007,SC2086
# facts.sh OUT : what fastfetch says in each system, with its logo, for the screenshots (on the host, with docker)
# The system, its version, the shell and the logo are real, from a container of that system. Lines that only our
# machine knows are written here by hand: processor, desktop, windows.
out=$1; mkdir -p $out
conf() { # KEY-COLOUR
cat <<J
{ "logo": { "padding": { "top": 1, "left": 2, "right": 4 } },
  "display": { "separator": "  ", "color": { "keys": "$1", "title": "$1" }, "key": { "width": 11 } },
  "modules": [ "break", { "type": "custom", "format": "{#1}{#$1}user@bunix{#}" }, { "type": "custom", "format": "{#$2}-----------{#}" },
    { "type": "os", "key": "System", "format": "{name} {version}" }, { "type": "custom", "key": "Kernel", "format": "Linux 7, aarch64" }, { "type": "custom", "key": "Runs in", "format": "a browser tab" },
    { "type": "shell", "key": "Shell", "format": "{pretty-name} {version}" }, { "type": "custom", "key": "Desktop", "format": "bunix, IceWM 3.7" }, { "type": "custom", "key": "Terminal", "format": "LXTerminal" },
    { "type": "custom", "key": "Font", "format": "JetBrains Mono" }, "break", { "type": "colors", "symbol": "circle" } ] }
J
}
one() { # NAME IMAGE INSTALL LIGHT-KEYS DARK-KEYS
  [ -s $out/$1-dark.ans ] && return; for m in light dark; do conf $([ $m = light ] && echo $4 || echo $5) "$([ $m = light ] && echo '38;2;207;208;199' || echo '38;2;74;68;61')" > $out/conf-$m.json; done
  docker run --rm -v $out:/o $2 sh -c "($3) >/dev/null 2>&1; for m in light dark; do SHELL=/bin/bash bash -c \"fastfetch --pipe false -c /o/conf-\$m.json; :\" > /o/$1-\$m.ans; done; cat /etc/os-release | head -3"; ls -la $out/$1-*.ans; }
one debian look-apps true '38;2;31;76;86' '38;2;159;196;191'
one ubuntu ubuntu:26.04 'apt-get update; apt-get install -y fastfetch bash' '38;2;154;74;44' '38;2;230;160;124'
one arch archlinux:latest 'pacman -Sy --noconfirm fastfetch bash' '38;2;39;80;138' '38;2;157;187;230'
one alpine alpine:latest 'apk add fastfetch bash' '38;2;63;95;56' '38;2;179;207;156'
sync
