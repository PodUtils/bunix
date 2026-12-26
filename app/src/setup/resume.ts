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
base=/usr/lib/podos/image-packages
[ -s "$base" ] || { echo "The image package list is missing." >&2; exit 1; }
: >"$d/request"
while [ "$1" != -- ]; do
  if ! grep -Fxq -- "\${1%%:*}" "$base"; then echo "$1" >>"$d/request"; fi
  shift
done
shift
printf '%s\\n' "$@" >"$d/saved"
[ -s "$d/request" ] || { echo done; exit 0; }
set --
while read -r p; do set -- "$@" "$p"; done <"$d/request"
for p do qualified "$p"; done >"$d/roots"
# Ask with the program roots. Passing dependencies here would ask apt to remove them explicitly.
plan=$(apt-get -s --auto-remove -o APT::Get::Purge=false remove -- "$@")
printf '%s\\n' "$plan" | awk '$1 == "Remv" {print $2}' >"$d/now"
while read -r p; do qualified "$p"; done <"$d/now" >"$d/simulated"
: >"$d/allowed"
: >"$d/keep"
while read -r p; do
  [ -n "$p" ] || continue
  if grep -Fxq -- "\${p%%:*}" "$base"; then continue; fi
  keys=$(qualified "$p")
  if ! printf '%s\\n' "$keys" | grep -Fxf "$d/simulated" >>"$d/allowed"; then
    printf '%s\\n' "$keys" >>"$d/keep"
    state=$(dpkg-query -W -f '\${db:Status-Abbrev}' "$p" 2>/dev/null) || continue
    case "$state" in ?i*) printf 'keep %s\\n' "$p";; esac
  fi
done <"$d/saved"
cat >"$d/check" <<'HOOK'
#!/bin/sh
set -eu
dir=\${0%/*}
read -r protocol
[ "$protocol" = "VERSION 3" ]
while IFS= read -r line && [ -n "$line" ]; do :; done
apt-mark showmanual >"$dir/manual-now"
apt-mark showhold >"$dir/hold-now"
while read -r name old arch multi direction new newarch newmulti action; do
  if [ "$action" != '**REMOVE**' ] || ! grep -Fxq -- "$name:$arch" "$dir/allowed"; then
    echo "The saved removal does not include $action for $name:$arch." >&2
    exit 1
  fi
  if grep -Fxq -- "$name" "$dir/hold-now" || grep -Fxq -- "$name:$arch" "$dir/hold-now"; then
    echo "$name:$arch is on hold." >&2
    exit 1
  fi
  if ! grep -Fxq -- "$name:$arch" "$dir/roots" &&
     { grep -Fxq -- "$name" "$dir/manual-now" || grep -Fxq -- "$name:$arch" "$dir/manual-now"; }; then
    # A package whose removal has begun is broken: apt can only finish it.
    case $(dpkg-query -W -f '\${db:Status-Abbrev}' "$name:$arch") in
      r[HUF]*) ;;
      *) echo "$name:$arch is marked manual. Check the removal again." >&2
         exit 1;;
    esac
  fi
done
# Remember the installed selections under the frontend lock, before dpkg runs.
if [ -s "$dir/keep" ]; then
  rows=$(dpkg-query -W -f '\${Package} \${Architecture} \${db:Status-Abbrev}\\n')
  printf '%s\\n' "$rows" | awk 'FILENAME != "-" {keep[$1]=1; next}
    $3=="ii" && keep[$1 ":" $2] {print $1 ":" $2}' "$dir/keep" - >"$dir/restore"
fi
HOOK
cat >"$d/keep-selected" <<'KEEP'
#!/bin/sh
set -eu
dir=\${0%/*}
# Undo only an install-to-deinstall change made during this apt run.
if [ -s "$dir/restore" ]; then
  rows=$(dpkg-query -W -f '\${binary:Package} \${Architecture} \${db:Status-Abbrev}\\n')
  printf '%s\\n' "$rows" | awk 'FILENAME != "-" {keep[$1]=1; next}
    $3=="ri" {name=$1; sub(/:.*/,"",name); if (keep[name ":" $2]) print $1, "install"}' "$dir/restore" - >"$dir/selections"
  if [ -s "$dir/selections" ]; then DPKG_FRONTEND_LOCKED=true dpkg --set-selections <"$dir/selections"; fi
fi
KEEP
chmod 700 "$d/check" "$d/keep-selected"
# apt forgets automatic marks before dpkg has finished removing the packages.
# Keep the real marks available if this transaction is cut.
eval "$(apt-config shell marks Dir::State::extended_states/f)"
: >"$d/marks"
if [ -f "$marks" ]; then cp "$marks" "$d/marks"; fi
apt-get -o "Dir::State::extended_states=$d/marks" -y --no-download --auto-remove -o APT::Get::Purge=false -o DPkg::ConfigurePending=false \\
  -o APT::Status-Fd=3 -o DPkg::Use-Pty=0 -o DPkg::Options::=--force-confold -o DPkg::Lock::Timeout=180 \\
  -o "DPkg::Post-Invoke::=$d/keep-selected" -o "DPkg::Pre-Install-Pkgs::=$d/check" -o "DPkg::Tools::Options::$d/check::Version=3" \\
  remove -- "$@" 3>&1 >&2
dpkg --triggers-only --pending >&2
rows=$(dpkg-query -W -f '\${binary:Package} \${db:Status-Abbrev}\\n')
[ -n "$rows" ]
printf '%s\\n' "$rows" | awk -v native="$native" 'FILENAME != "-" {asked[$1]=1; next}
  {p=$1; if (p !~ /:/) p=p ":" native}
  (asked[p] || asked[$1 ":all"]) && $2 !~ /^.[nc]$/ {print "Still installed: " $1 > "/dev/stderr"; bad=1}
  END {exit bad}' "$d/allowed" -
echo done`;
