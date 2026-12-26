// SPDX-License-Identifier: 0BSD
// A program request must not finish another unfinished installation.
export const ADD_PACKAGES = `set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
if ! command -v apt-get >/dev/null; then
  [ ! -d /var/lib/dpkg ] || { echo "Linux could not start apt-get." >&2; exit 1; }
  echo other
  exit 0
fi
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
    -o APT::Status-Fd=3 -o DPkg::Use-Pty=0 -o DPkg::Options::=--force-confold -o DPkg::Lock::Timeout=120 -o "DPkg::Pre-Install-Pkgs::=$d/check" install -- "$@" 3>&1 >&2
}
install "$@" || {
  # Only a missing package index needs a refresh.
  for name do apt-cache show "$name" >/dev/null 2>&1 || { apt-get update >&2 || exit 1; install "$@" || exit 1; echo done; exit; }; done
  exit 1
}
echo done`;
