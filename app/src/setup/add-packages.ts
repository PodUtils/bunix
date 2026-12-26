// SPDX-License-Identifier: 0BSD
// A program request must not finish another unfinished installation.
export const ADD_PACKAGES = `set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
command -v apt-get >/dev/null || { echo other; exit 0; }
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
printf '%s\\n' "$@" >"$d/asked"
cat >"$d/check" <<'HOOK'
#!/bin/sh
set -eu
dir=\${0%/*}
rows=$(dpkg-query -W -f '\${binary:Package} \${db:Status-Abbrev}\\n')
[ -n "$rows" ]
printf '%s\\n' "$rows" | awk 'NR==FNR {asked[$1]=1; next}
  $2 !~ /^([ih]i|.[nc])$/ && !asked[$1] {
    print "Finish the pending change to " $1 " in Linux first." > "/dev/stderr"; bad=1
  } END {exit bad}' "$dir/asked" -
HOOK
chmod 700 "$d/check"
install() {
  apt-get -y --no-remove --no-install-recommends -o DPkg::ConfigurePending=false \\
    -o DPkg::Options::=--force-confold -o DPkg::Lock::Timeout=120 -o "DPkg::Pre-Install-Pkgs::=$d/check" install -- "$@" >&2
}
install "$@" || {
  # Only a missing package index needs a refresh.
  for name do apt-cache show "$name" >/dev/null 2>&1 || { apt-get update >&2 || exit 1; install "$@" || exit 1; echo done; exit; }; done
  exit 1
}
echo done`;
