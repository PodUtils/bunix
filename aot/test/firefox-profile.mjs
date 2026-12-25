// SPDX-License-Identifier: 0BSD
// Test a registered profile on a fresh installation of the locked Firefox layer.
import assert from 'node:assert/strict';

// Release three uses this install section for /usr/lib/firefox-esr.
const install = '3B6073811A6ABF12';
const home = 'guest_home=$(getent passwd "$(id -u)" | cut -d: -f6); test -n "$guest_home"';
const directory = 'dir="${XDG_CONFIG_HOME:-$guest_home/.config}/mozilla/firefox"';
const relative = 'bunix.default-esr';

export async function prepareProfile(t) {
  // Write only registration data. Firefox creates private data in this installation.
  const bytes = await t.must(`set -eu
    ${home}
    ${directory}
    for base in "$dir" "$guest_home/.mozilla/firefox"; do
      test ! -e "$base/profiles.ini" && test ! -e "$base/installs.ini" || exit 1
    done
    umask 077
    mkdir -p "$dir"
    cd "$dir"
    mkdir ${relative}
    cat >profiles.ini <<'END'
[Install${install}]
Default=${relative}
Locked=1

[Profile0]
Name=default-esr
IsRelative=1
Path=${relative}
Default=1

[General]
StartWithLastProfile=1
Version=2
END
    cat >installs.ini <<'END'
[${install}]
Default=${relative}
Locked=1
END
    wc -c <profiles.ini
    wc -c <installs.ini`, 'user');
  const sizes = bytes.split(/\s+/).map(Number);
  assert.ok(sizes.length === 2 && sizes.every(n => Number.isSafeInteger(n) && n > 0));
  return sizes[0] + sizes[1];
}

export async function checkPreparedProfile(t, pid) {
  assert.match(pid, /^[1-9]\d*$/);
  await t.must(`set -eu
    ${home}
    ${directory}
    file="$dir/${relative}/places.sqlite"
    test -s "$file"
    for fd in /proc/${pid}/fd/*; do
      if test "$fd" -ef "$file"; then exit 0; fi
    done
    echo 'The window process has no open Places database in the prepared profile.' >&2
    exit 1`, 'user');
}
