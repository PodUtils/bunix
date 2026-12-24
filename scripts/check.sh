#!/bin/sh
# SPDX-License-Identifier: 0BSD
# The gate of bunix: the checks that CI runs on each push (ci.yml), and that
# a session runs before a push. Each check prints one line per fault.
#
#   scripts/check.sh [all|lines|shell|actions|licence|names|commits|record|inputs|scene] [REV...]
#
#   lines    a source file has at most 500 lines (AGENTS.md, section 1), and
#            each text file has LF line ends and a last line end
#   shell    shellcheck (warning level) on each shell script
#   actions  each `uses:` of a workflow names a full commit SHA
#   licence  each source file names its licence in its first lines
#   names    no private address, path, e-mail address or key in the tree, and
#            in the commits of REV... (scripts/private-names.py)
#   commits  .githooks/commit-msg --self-test, and --range REV... when REV is
#            given (CI gives the pushed range)
#   record   cargo todo check (TODO/RULES.md)
#   inputs   each file that names an outside input agrees with
#            inputs.lock.json (scripts/inputs.mjs)
#   scene    the photographs beside setup were made from the layers that
#            inputs.lock.json names (design/scene/same.py)
#
# Exit codes: 0 every check passed, 1 a check failed, 64 usage.
set -u

root=$(cd "$(dirname "$0")/.." && pwd)
cd "$root" || exit 1
fail=0
SNIPPETS='^app/systems/[^/]+/(ops|build)/'
bad() { echo "check: $*" >&2; fail=1; }

# The source files: what git tracks, without patches, generated files and
# Markdown.
sources() {
	git ls-files | grep -E '\.(sh|c|h|cs|rs|py|js|mjs|ts|zig|css|yml|yaml|toml)$|^\.githooks/' |
		grep -v -E '(^|/)patches/|\.min\.'
}

check_lines() {
	for f in $(sources); do
		n=$(wc -l <"$f")
		[ "$n" -le 500 ] || bad "$f: $n lines (at most 500)"
	done
	out=$(git grep -I -l "$(printf '\r')" -- . ':!*.patch' || true)
	[ -z "$out" ] || bad "CR line ends in: $out"
	for f in $(git ls-files | grep -v -E '\.(png|webp|ico|wasm|patch|bin)$'); do
		[ ! -s "$f" ] || [ -L "$f" ] || [ -z "$(tail -c 1 "$f" | tr -d '\n')" ] || bad "$f: no line end at the end of the file"
	done
}

check_shell() {
	command -v shellcheck >/dev/null || { bad "shellcheck is not installed"; return; }
	files=$(git ls-files | grep -v -E '(^|/)patches/' | while read -r f; do
		case "$f" in
		*.sh | .githooks/*) echo "$f" ;;
		*.png | *.ico) ;;
		*) head -n 1 "$f" 2>/dev/null | grep -a -q '^#!.*sh$' && echo "$f" ;;
		esac
	done)
	# The page sends the scripts of app/systems to the guest as text, so they
	# have no first line with a shell and no licence line.
	snippets=$(echo "$files" | grep -E "$SNIPPETS")
	files=$(echo "$files" | grep -v -E "$SNIPPETS")
	# SC1090/SC1091: the sourced files are found at run time.
	# shellcheck disable=SC2086
	shellcheck -S warning -e SC1090,SC1091 $files || bad "shellcheck found faults"
	# shellcheck disable=SC2086
	[ -z "$snippets" ] || shellcheck -s bash -S warning $snippets || bad "shellcheck found faults in the scripts of app/systems"
}

check_actions() {
	out=$(for f in .github/workflows/*.yml; do
		grep -n -E '^\s*-?\s*uses:' "$f" | while IFS= read -r l; do
			ref=$(echo "$l" | sed -E 's/.*uses:\s*//; s/\s+#.*//')
			case "$ref" in
			./*) ;; # a local workflow or action
			*@*) echo "$ref" | grep -q -E '@[0-9a-f]{40}$' ||
				echo "$f:${l%%:*}: $ref is not pinned by a full commit SHA" ;;
			*) echo "$f:${l%%:*}: $ref names no version" ;;
			esac
		done
	done)
	[ -z "$out" ] || { echo "$out" | sed 's/^/check: /' >&2; fail=1; }
}

check_licence() {
	for f in $(sources | grep -v -E '\.(yml|yaml|toml|css)$' | grep -v -E "$SNIPPETS"); do
		head -n 5 "$f" | grep -q 'SPDX-License-Identifier: ' || bad "$f: no SPDX-License-Identifier in its first 5 lines"
	done
}

check_names() {
	py=$(command -v python3 || command -v python) || { bad "python3 is not installed"; return; }
	"$py" -I scripts/private-names.py --self-test || bad "the self-test of scripts/private-names.py failed"
	"$py" -I scripts/private-names.py "$@" || bad "private names (scripts/private-names.py)"
}

check_commits() {
	sh .githooks/commit-msg --self-test >/dev/null || bad "the self-test of .githooks/commit-msg failed"
	if [ "$#" -gt 0 ]; then
		sh .githooks/commit-msg --range "$@" || bad "a commit of $* has an agent attribution line"
	fi
}

check_record() {
	if [ -n "${POD_TODO:-}" ]; then
		"$POD_TODO" check || bad "the record disagrees ($POD_TODO check)"
		return
	fi
	command -v cargo >/dev/null || { bad "cargo is not installed"; return; }
	cargo todo check || bad "the record disagrees (cargo todo check)"
}

check_inputs() {
	command -v node >/dev/null || { bad "node is not installed"; return; }
	node scripts/inputs.mjs check || bad "an input has two versions"
}

check_scene() {
	py=$(command -v python3 || command -v python) || { bad "python3 is not installed"; return; }
	"$py" -I design/scene/same.py || bad "setup shows another desktop than the one that opens"
}

what="${1:-all}"
[ "$#" -gt 0 ] && shift
case "$what" in
all) check_lines; check_shell; check_actions; check_licence; check_names "$@"; check_commits "$@"; check_record; check_inputs; check_scene ;;
lines) check_lines ;;
shell) check_shell ;;
actions) check_actions ;;
licence) check_licence ;;
names) check_names "$@" ;;
commits) check_commits "$@" ;;
record) check_record ;;
inputs) check_inputs ;;
scene) check_scene ;;
*) echo "usage: $0 [all|lines|shell|actions|licence|names|commits|record|inputs|scene] [REV...]" >&2; exit 64 ;;
esac
[ "$fail" = 0 ] && echo "check: $what: pass"
exit "$fail"
