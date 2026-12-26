// SPDX-License-Identifier: 0BSD
// apt calls this hook under its lock with the operations it will give dpkg.
// A later terminal change cannot add a removal to the saved plan.
export const RESUME = `set -eu
export LC_ALL=C DEBIAN_FRONTEND=noninteractive
command -v apt-get >/dev/null || { echo other; exit 0; }
d=$(mktemp -d)
trap 'rm -rf "$d"' EXIT
[ "$#" -gt 0 ] || { echo removed; exit 0; }
: >"$d/allowed"
native=$(dpkg --print-architecture)
for name do
  shift
  [ -s /usr/lib/podos/image-packages ] || { echo "The image package list is missing." >&2; exit 1; }
  grep -Fxq -- "\${name%%:*}" /usr/lib/podos/image-packages && continue
  set -- "$@" "$name"
  case "$name" in
    *:*) echo "$name" ;;
    *) printf '%s\\n' "$name:$native" "$name:all" ;;
  esac >>"$d/allowed"
done
[ "$#" -gt 0 ] || { echo removed; exit 0; }
cat >"$d/check" <<'HOOK'
#!/bin/sh
set -eu
read -r protocol
[ "$protocol" = "VERSION 3" ]
while IFS= read -r setting && [ -n "$setting" ]; do :; done
while read -r name old arch multi direction new newarch newmulti action; do
  dir=\${0%/*}
  if [ "$action" != '**REMOVE**' ] || ! grep -Fxq -- "$name:$arch" "$dir/allowed"; then
    echo "The saved removal does not include $action for $name:$arch." >&2
    exit 1
  fi
done
HOOK
chmod 700 "$d/check"
apt-get -y --no-download --auto-remove -o APT::Get::Purge=false \\
  -o DPkg::Options::=--force-confold -o DPkg::Lock::Timeout=120 \\
  -o "DPkg::Pre-Install-Pkgs::=$d/check" -o "DPkg::Tools::Options::$d/check::Version=3" \\
  remove -- "$@" >&2
rows=$(dpkg-query -W -f '\${binary:Package} \${db:Status-Abbrev}\\n')
[ -n "$rows" ]
printf '%s\\n' "$rows" | awk -v native="$native" 'NR==FNR {asked[$1]=1; next}
  {p=$1; if (p !~ /:/) p=p ":" native}
  (asked[p] || asked[$1 ":all"]) && $2 !~ /^.[nc]$/ {print "Still installed: " $1 > "/dev/stderr"; bad=1}
  END {exit bad}' "$d/allowed" -
echo removed`;

/** Preserve manual choices made after a cut. The saved list and the locked dpkg hook still bound the removal. */
export const RESUME_DESKTOP = `set -efu
export LC_ALL=C
requested=$1; shift
allowed=" $* "
set --
for p in $requested; do
  dpkg-query -W "$p" >/dev/null 2>&1 && set -- "$@" "$p"
done
plan=$(apt-get -s --auto-remove remove -- "$@")
set --
for name in $(printf '%s\\n' "$plan" | awk '$1 == "Remv" {print $2}'); do
  case "$allowed" in
    *" $name "*) set -- "$@" "$name" ;;
    *) echo "The saved removal does not include $name." >&2; exit 1 ;;
  esac
done
${RESUME}`;
