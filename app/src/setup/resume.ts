// SPDX-License-Identifier: 0BSD
// apt sends its actual actions to this hook while it holds its frontend lock.
export const RESUME = `set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
if ! command -v apt-get >/dev/null; then
  [ ! -d /var/lib/dpkg ] || { echo "Linux could not start apt-get." >&2; exit 1; }
  echo other
  exit 0
fi
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
native=$(dpkg --print-architecture)
qualified() {
  case "$1" in *:*) echo "$1";; *) printf '%s\\n' "$1:$native" "$1:all";; esac
}
while [ "$1" != -- ]; do qualified "$1"; shift; done >"$d/roots"
shift
[ "$#" -gt 0 ] || { echo done; exit 0; }
base=/usr/lib/podos/image-packages
[ -s "$base" ] || { echo "The image package list is missing." >&2; exit 1; }
apt-mark showmanual >"$d/manual"
: >"$d/allowed"
for p do
  shift
  grep -Fxq -- "\${p%%:*}" "$base" && continue
  keys=$(qualified "$p")
  if ! printf '%s\\n' "$keys" | grep -Fxq -f "$d/roots" &&
     { grep -Fxq -- "$p" "$d/manual" || grep -Fxq -- "\${p%%:*}" "$d/manual"; }; then
    printf 'keep %s\\n' "$p"
    continue
  fi
  printf '%s\\n' "$keys" >>"$d/allowed"
  set -- "$@" "$p"
done
[ "$#" -gt 0 ] || { echo done; exit 0; }
cat >"$d/check" <<'HOOK'
#!/bin/sh
set -eu
dir=\${0%/*}
read -r protocol
[ "$protocol" = "VERSION 3" ]
while IFS= read -r line && [ -n "$line" ]; do :; done
apt-mark showmanual >"$dir/manual-now"
while read -r name old arch multi direction new newarch newmulti action; do
  if [ "$action" != '**REMOVE**' ] || ! grep -Fxq -- "$name:$arch" "$dir/allowed"; then
    echo "The saved removal does not include $action for $name:$arch." >&2
    exit 1
  fi
  if ! grep -Fxq -- "$name:$arch" "$dir/roots" &&
     { grep -Fxq -- "$name" "$dir/manual-now" || grep -Fxq -- "$name:$arch" "$dir/manual-now"; }; then
    echo "$name:$arch is marked manual. Check the removal again." >&2
    exit 1
  fi
done
HOOK
chmod 700 "$d/check"
apt-get -y --no-download --auto-remove -o APT::Get::Purge=false -o DPkg::ConfigurePending=false \\
  -o APT::Status-Fd=3 -o DPkg::Use-Pty=0 -o DPkg::Options::=--force-confold -o DPkg::Lock::Timeout=120 \\
  -o "DPkg::Pre-Install-Pkgs::=$d/check" -o "DPkg::Tools::Options::$d/check::Version=3" \\
  remove -- "$@" 3>&1 >&2
rows=$(dpkg-query -W -f '\${binary:Package} \${db:Status-Abbrev}\\n')
[ -n "$rows" ]
printf '%s\\n' "$rows" | awk -v native="$native" 'NR==FNR {asked[$1]=1; next}
  {p=$1; if (p !~ /:/) p=p ":" native}
  (asked[p] || asked[$1 ":all"]) && $2 !~ /^.[nc]$/ {print "Still installed: " $1 > "/dev/stderr"; bad=1}
  END {exit bad}' "$d/allowed" -
echo done`;
