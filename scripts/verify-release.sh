#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Check a published release of bunix (release.yml) from its public files.
#
#   scripts/verify-release.sh TAG [DIR] [--all] [--commit SHA]
#
# 1. The keyless cosign signature of SHA256SUMS by release.yml at
#    refs/heads/main, in a run of the commit of TAG. The commit always comes
#    from the public tag, and it starts with the end of the tag
#    (bunix-DATE-SHORT). With --commit the two must be equal. Without a good
#    signature nothing else is read.
# 2. Each file but the source archives (with --all each file) matches
#    SHA256SUMS.
# 3. release-index.json: its fields, its files against SHA256SUMS, the signer
#    and the commit (scripts/release-index.py --verify).
# 4. The archive for people has the site, both servers and the licences, and
#    the kernel and the image in it have the SHA-256 of inputs.lock.json.
# 5. The source archives that THIRD_PARTY.md promises are there.
# DIR (default: a new directory, removed at the end) must be empty: a file
# from an earlier check would hide a change of the public one.
# Exit codes: 0 the release holds, 1 a check failed, 64 usage.
set -u

usage="usage: $0 TAG [DIR] [--all] [--commit SHA]"
[ "$#" -ge 1 ] || { echo "$usage" >&2; exit 64; }
tag=$1
shift
all=0 dir="" commit=""
while [ "$#" -gt 0 ]; do
	case "$1" in
	--all) all=1 ;;
	--commit) [ "$#" -ge 2 ] || { echo "$usage" >&2; exit 64; }; commit=$2; shift ;;
	-*) echo "$usage" >&2; exit 64 ;;
	*) dir=$1 ;;
	esac
	shift
done
echo "$tag" | grep -q -x -E 'bunix-[0-9]{8}-[0-9a-f]{7,40}' || { echo "verify-release: $tag is not a tag of the form bunix-DATE-COMMIT" >&2; exit 64; }
root=$(cd "$(dirname "$0")/.." && pwd)
if [ -z "$dir" ]; then
	dir=$(mktemp -d)
	trap 'rm -rf "$dir"' EXIT
fi
mkdir -p "$dir"
[ -z "$(ls -A "$dir")" ] || { echo "verify-release: $dir is not empty" >&2; exit 64; }
repo=${RELEASE_REPO:-https://github.com/PodUtils/bunix}
base=$repo/releases/download/$tag
fail=0
bad() { echo "verify-release: $*" >&2; fail=1; }
get() { curl -qfsSL --retry 3 -o "$dir/$1" "$base/$1"; }

# The public tag says which commit this is. The caller cannot.
public=$(git ls-remote "$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}" 2>/dev/null |
	awk '{ c = $1 } $2 ~ /\^\{\}$/ { p = $1 } END { print (p != "" ? p : c) }')
echo "$public" | grep -q -x '[0-9a-f]\{40\}' || { bad "there is no public tag $tag"; exit 1; }
[ -z "$commit" ] || [ "$commit" = "$public" ] || { bad "the tag $tag is at $public, not at $commit"; exit 1; }
commit=$public
case "$commit" in "${tag##*-}"*) ;; *) bad "the tag $tag is at the commit $commit"; exit 1 ;; esac

get SHA256SUMS && get SHA256SUMS.sigstore.json || { bad "$tag has no SHA256SUMS or no signature"; exit 1; }
command -v cosign >/dev/null || { bad "cosign is not installed: the signature cannot be checked"; exit 1; }
cosign verify-blob --bundle "$dir/SHA256SUMS.sigstore.json" \
	--certificate-identity "https://github.com/PodUtils/bunix/.github/workflows/release.yml@refs/heads/main" \
	--certificate-oidc-issuer https://token.actions.githubusercontent.com \
	--certificate-github-workflow-sha "$commit" "$dir/SHA256SUMS" >/dev/null 2>&1 ||
	{ bad "the signature of SHA256SUMS does not hold for release.yml at main and the commit $commit"; exit 1; }
echo "verify-release: the signature holds (release.yml at main, commit $commit)"
# A name becomes a path here, so it must be a plain one, and once.
awk 'NF != 2 || $1 !~ /^[0-9a-f]+$/ || length($1) != 64 || $2 !~ /^[A-Za-z0-9_][A-Za-z0-9._-]*$/ || seen[$2]++ { exit 1 }' "$dir/SHA256SUMS" ||
	{ bad "SHA256SUMS has a line that is not a sum and a plain name, or a name two times"; exit 1; }

n=0
while read -r sum name; do
	case "$name" in source-*) [ "$all" = 1 ] || continue ;; esac
	get "$name" || { bad "cannot download $name"; continue; }
	if [ "$(sha256sum <"$dir/$name" | cut -c1-64)" = "$sum" ]; then n=$((n + 1)); else bad "$name does not match SHA256SUMS"; fi
done <"$dir/SHA256SUMS"
[ -f "$dir/$tag.zip" ] || bad "SHA256SUMS does not name the archive $tag.zip"
echo "verify-release: $n files match SHA256SUMS"
python3 -I "$root/scripts/release-index.py" --verify "$dir" --commit "$commit" --tag "$tag" || fail=1

python3 -I - "$dir/$tag.zip" "$dir/inputs.lock.json" "$tag/" <<'PY' || fail=1
import hashlib, json, re, sys, zipfile
z, lock, top = zipfile.ZipFile(sys.argv[1]), json.load(open(sys.argv[2], encoding="utf-8")), sys.argv[3]
names, bad = set(z.namelist()), []
if len(names) != len(z.namelist()):
    bad.append("the archive has a name two times")
for i in z.infolist():
    if not re.fullmatch(re.escape(top) + r"(?:[A-Za-z0-9_][A-Za-z0-9._-]*/)*[A-Za-z0-9_][A-Za-z0-9._-]*", i.filename) or i.external_attr >> 28 not in (0, 8):
        bad.append(f"the archive has {i.filename!r}, which is not a plain file under {top}")
for n in ("serve.ps1", "serve.py", "README.txt", "LICENSE", "THIRD_PARTY.md", "SOURCES.md", "site/index.html", "site/sw.js", "site/site.json"):
    if top + n not in names:
        bad.append(f"the archive has no {n}")
if not bad:
    # The release of the site names each part by its SHA-256 (app/pack.ts).
    files, made_of, digest = lock["release"]["files"], lock["release"]["site"], json.loads(z.read(top + "site/site.json"))["release"]
    body = z.read(f"{top}site/c/{digest}/release.json")
    if hashlib.sha256(body).hexdigest() != digest:
        bad.append("release.json does not have the SHA-256 that site.json names")
    release = json.loads(body)
    system = release["systems"][release["system"]]
    for role, want in (("kernel", files[made_of["kernel"]]), ("image", files[made_of["image"]])):
        h = hashlib.sha256()
        for n in release["parts"][system[role]]["files"]:
            h.update(z.read(f"{top}site/c/{system[role]}/{n}"))
        if h.hexdigest() != want["sha256"]:
            bad.append(f"the {role} is not the one of inputs.lock.json")
for n in names:
    if n.endswith("relay.json") or (z.getinfo(n).file_size < 1 << 20 and re.search(rb"ephm1\.\d{10,}\.", z.read(n))):
        bad.append(f"{n} has a token for the relay")
for b in bad:
    print("verify-release:", b, file=sys.stderr)
print(f"verify-release: the archive has {len(names)} files" if not bad else "", end="\n" if not bad else "")
sys.exit(bool(bad))
PY
for s in source-linux- source-unkernel- source-podos- config-up SOURCES.md web-arm64.packages.txt; do
	awk -v s="$s" 'index($2, s) == 1 { f = 1 } END { exit !f }' "$dir/SHA256SUMS" || bad "the release has no $s"
done
[ "$fail" = 0 ] && echo "verify-release: $tag holds"
exit "$fail"
