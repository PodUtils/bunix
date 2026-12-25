#!/bin/sh
# SPDX-License-Identifier: 0BSD
# Run a command with a drive of 12 MB at $SMALL_DRIVE. The drive is in a
# namespace of its own: nobody else sees it, and it ends with the command.
# setpriv: without it the command is root there, and no permission stops it.
#   small-drive.sh node test/storage/storage.ts folder-mv
set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
export SMALL_DRIVE="$dir/small"
mkdir "$SMALL_DRIVE"
unshare -Urm sh -c 'mount -t tmpfs -o size=12m tmpfs "$SMALL_DRIVE" && exec setpriv --bounding-set=-all --inh-caps=-all "$@"' sh "$@"
