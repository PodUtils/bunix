# SPDX-License-Identifier: 0BSD
# The environment of a shell of a session (docs/hosted-sessions.md). Load
# it in each new shell, from any directory:
#
#   . ./scripts/cloud-env.sh
#
# It puts the tools of scripts/cloud-setup.sh on PATH ($HOME/.local/bin and
# the bin of CARGO_HOME), and gives cargo the limits of AGENTS.md, section
# 7, and docs/maintenance.md, "Rules of the work": 4 jobs (fewer on a
# host with fewer CPUs), and no incremental data (it fills the disk while
# agents build). A value that is
# set already stays. The Claude Code hook (.claude/session-start.sh) loads
# it for each shell command of the session through CLAUDE_ENV_FILE.
# shellcheck shell=sh
case ":$PATH:" in
    *":${CARGO_HOME:-$HOME/.cargo}/bin:"*) ;;
    *) PATH=${CARGO_HOME:-$HOME/.cargo}/bin:$PATH ;;
esac
case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) PATH=$HOME/.local/bin:$PATH ;;
esac
if [ -z "${CARGO_BUILD_JOBS:-}" ]; then
    case "$(nproc 2> /dev/null)" in
        1 | 2 | 3) CARGO_BUILD_JOBS=$(nproc) ;;
        *) CARGO_BUILD_JOBS=4 ;;
    esac
fi
: "${CARGO_INCREMENTAL:=0}"
export PATH CARGO_BUILD_JOBS CARGO_INCREMENTAL
# The inputs of scripts/setup.sh, for the build scripts and the tests of the
# parts. A value that is set already stays.
_bunix_root=$(git rev-parse --show-toplevel 2>/dev/null || :)
if [ -n "$_bunix_root" ] && [ -f "$_bunix_root/inputs.lock.json" ]; then
    [ ! -x "$_bunix_root/.work/zig/zig" ] || PATH=$_bunix_root/.work/zig:$PATH
    [ ! -x "$_bunix_root/.work/podrelay" ] || : "${PODRELAY:=$_bunix_root/.work/podrelay}"
    [ ! -x "$_bunix_root/.work/podnet" ] || : "${PODNET:=$_bunix_root/.work/podnet}"
    : "${UNKERNEL_SRC:=$_bunix_root/.work/unkernel}" "${NODE_PATH_DIR:=$_bunix_root/node_modules}"
    : "${PLAYWRIGHT:=$NODE_PATH_DIR/playwright-core}"
    if [ -z "${CHROME:-}" ] && [ -d "$PLAYWRIGHT" ] && command -v node > /dev/null; then
        CHROME=$(node -p "require('$PLAYWRIGHT').chromium.executablePath()" 2> /dev/null || :)
    fi
    _bunix_in=$_bunix_root/.work/inputs
    # The kernel, the image and the translated code (scripts/inputs.mjs get site).
    # shellcheck source=/dev/null
    [ ! -f "$_bunix_in/site.sh" ] || . "$_bunix_in/site.sh"
    export UNKERNEL_SRC NODE_PATH_DIR PLAYWRIGHT CHROME
    [ -z "${PODRELAY:-}" ] || export PODRELAY
    [ -z "${PODNET:-}" ] || export PODNET
fi
unset _bunix_root _bunix_in
