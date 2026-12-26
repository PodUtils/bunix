// SPDX-License-Identifier: 0BSD
// Read dpkg and change apt's marks under the same frontend lock as apt.
// Clear only automatic marks for desktop dependencies that have gone.
export const cleanRemovedMarks = `if [ -s /var/lib/bunix/desktop-brought ]; then
eval "$(apt-config shell marks Dir::State::extended_states/f status Dir::State::status/f)"
flock --fcntl -w 45 "\${status%/*}/lock-frontend" /bin/sh -se -- "$marks" <<'CLEAN'
[ -f "$1" ] || exit 0
file=$(readlink -f "$1")
parent=$(dirname "$file")
d=$(mktemp -d "$parent/.bunix-marks.XXXXXX")
trap 'rm -r "$d"' EXIT
dpkg-query -W -f '\${db:Status-Status} \${Package} \${Architecture}\\n' >"$d/status"
# Only the matching flag lines change. Other apt fields and formatting stay.
awk '
FILENAME == ARGV[1] { ours[$1] = 1; next }
FILENAME == ARGV[2] { if ($1 != "not-installed" && $1 != "config-files") present[$2,$3] = 1; next }
function finish() {
    if (flag && name in ours && arch != "" && !((name,arch) in present) && !((name,"all") in present) && !((name,"") in present))
        print flag "s/1/0/"
    flag = 0; name = arch = ""
}
{ sub(/\\r$/, "") }
NF == 0 { finish(); next }
tolower($1) == "package:" { name = $2 }
tolower($1) == "architecture:" { arch = $2 }
tolower($1) == "auto-installed:" && $2 == "1" { flag = FNR }
END { finish() }
' /var/lib/bunix/desktop-brought "$d/status" "$file" >"$d/edit"
[ -s "$d/edit" ] || exit 0
sed -f "$d/edit" "$file" >"$d/next"
cp --attributes-only --preserve=all "$file" "$d/next"
sync "$d/next"
mv -fT "$d/next" "$file"
sync "$parent"
CLEAN
fi`;
