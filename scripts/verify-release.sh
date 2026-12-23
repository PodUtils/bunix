#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Check a published release of bunix (release.yml) from its public files.
#
#   scripts/verify-release.sh TAG [DIR] [--all] [--commit SHA]
#
# 1. The keyless cosign signature of SHA256SUMS by release.yml at
#    refs/heads/main, in a run of the commit of TAG. The commit comes from
#    `git ls-remote`, or from --commit (40 hex digits), and starts with the
#    end of the tag (bunix-DATE-SHORT). Without cosign the step fails.
# 2. Each file but the source archives (with --all each file) matches
#    SHA256SUMS.
# 3. release-index.json: its fields, its files against SHA256SUMS, the signer
#    and the commit (scripts/release-index.py --verify).
# 4. The archive for people has the site, both servers and the licences, and
#    the kernel and the image in it have the SHA-256 of inputs.lock.json.
# 5. The source archives that THIRD_PARTY.md promises are there.
# DIR (default .work/release/TAG) keeps the downloads.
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
root=$(cd "$(dirname "$0")/.." && pwd)
dir=${dir:-$root/.work/release/$tag}
base=https://github.com/PodUtils/bunix/releases/download/$tag
mkdir -p "$dir"
fail=0
bad() { echo "verify-release: $*" >&2; fail=1; }
get() { [ -f "$dir/$1" ] || curl -qfsSL --retry 3 --proto '=https' -o "$dir/$1" "$base/$1"; }

get SHA256SUMS && get SHA256SUMS.sigstore.json || { bad "$tag has no SHA256SUMS or no signature"; exit 1; }
if [ -z "$commit" ]; then
	commit=$(git ls-remote https://github.com/PodUtils/bunix.git "refs/tags/$tag" "refs/tags/$tag^{}" 2>/dev/null |
		awk '{ c = $1 } $2 ~ /\^\{\}$/ { p = $1 } END { print (p != "" ? p : c) }')
fi
short=${tag##*-}
echo "$commit" | grep -q -x '[0-9a-f]\{40\}' || { bad "no commit of 40 hex digits for the tag $tag; give --commit SHA"; exit 1; }
echo "$short" | grep -q -x '[0-9a-f]\{7,40\}' || { bad "the tag $tag does not end with a commit"; exit 64; }
case "$commit" in "$short"*) ;; *) bad "the commit $commit does not start with $short of the tag"; exit 1 ;; esac

if ! command -v cosign >/dev/null; then
	bad "cosign is not installed: the signature is not checked"
elif cosign verify-blob --bundle "$dir/SHA256SUMS.sigstore.json" \
	--certificate-identity "https://github.com/PodUtils/bunix/.github/workflows/release.yml@refs/heads/main" \
	--certificate-oidc-issuer https://token.actions.githubusercontent.com \
	--certificate-github-workflow-sha "$commit" "$dir/SHA256SUMS" >/dev/null 2>&1; then
	echo "verify-release: the signature holds (release.yml at main, commit $commit)"
else
	bad "the signature of SHA256SUMS does not hold for release.yml at main and the commit $commit"
fi

n=0
while read -r sum name; do
	case "$name" in source-*) [ "$all" = 1 ] || continue ;; esac
	get "$name" || { bad "cannot download $name"; continue; }
	if [ "$(sha256sum <"$dir/$name" | cut -c1-64)" = "$sum" ]; then n=$((n + 1)); else bad "$name does not match SHA256SUMS"; fi
done <"$dir/SHA256SUMS"
echo "verify-release: $n files match SHA256SUMS"
python3 -I "$root/scripts/release-index.py" --verify "$dir" --commit "$commit" || fail=1

python3 -I - "$dir/$tag.zip" "$dir/inputs.lock.json" "$tag/" <<'PY' || fail=1
import hashlib, json, sys, zipfile
z, lock, top = zipfile.ZipFile(sys.argv[1]), json.load(open(sys.argv[2], encoding="utf-8")), sys.argv[3]
names, bad = set(z.namelist()), []
for n in ("serve.ps1", "serve.py", "README.txt", "LICENSE", "THIRD_PARTY.md", "SOURCES.md", "site/index.html", "site/sw.js", "site/site.json"):
    if top + n not in names:
        bad.append(f"the archive has no {n}")
if not bad:
    # The release of the site names each part by its SHA-256 (app/pack.ts).
    files, digest = lock["release"]["files"], json.loads(z.read(top + "site/site.json"))["release"]
    body = z.read(f"{top}site/c/{digest}/release.json")
    if hashlib.sha256(body).hexdigest() != digest:
        bad.append("release.json does not have the SHA-256 that site.json names")
    release = json.loads(body)
    system = release["systems"][release["system"]]
    for role, want in (("kernel", files["unkernel.wasm"]), ("image", files["web-arm64.erofs"])):
        h = hashlib.sha256()
        for n in release["parts"][system[role]]["files"]:
            h.update(z.read(f"{top}site/c/{system[role]}/{n}"))
        if h.hexdigest() != want["sha256"]:
            bad.append(f"the {role} is not the one of inputs.lock.json")
    if "relay.json" in json.dumps(sorted(names)):
        bad.append("the archive has a token for the relay")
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
