# SPDX-License-Identifier: 0BSD
"""Run one cache arm on a new guest disk. Check the first real dock click."""
import json
from pathlib import Path
from tempfile import NamedTemporaryFile
import subprocess
import sys

arm, = sys.argv[1:]
assert arm in ("control", "retain")
source = Path("aot/test/firefox-start.mjs")
s = source.read_text()
guest = Path(__file__).with_name("guest.py").read_text()
hook = """
async function cacheTrial(t, step) {
  const r = await t.exec('/usr/bin/python3', ['-c', GUEST, step, ARM],
    ['toolbar', 'page'].includes(step) ? 'root' : 'user');
  assert.equal(r.exitCode, 0, r.stderr);
  console.log(r.stdout.trim());
}
""".replace("GUEST", json.dumps(guest)).replace("ARM", json.dumps(arm))
def change(old, new):
    global s
    assert s.count(old) == 1, old
    s = s.replace(old, new)
change("async function showFirefox(", hook + "\nasync function showFirefox(")
change("if (!initialized) await emptyInitializedProfile(t);", "await emptyInitializedProfile(t);\n      await cacheTrial(t,'prepare');")
change("await checkProfileBeforeClick(t, initialized);", "await checkProfileBeforeClick(t, false);\n      await cacheTrial(t,'before');")
begin = s.index("    for (const phase of ['first', 'second'])")
end = s.index("  } catch (error)", begin)
s = s[:begin]+"""    await showFirefox(x, t, 'first', round, {atToolbar: () => cacheTrial(t, 'toolbar')});
    await cacheTrial(t, 'page');
    await closeFirefox(t);
    console.log('Cold Firefox visit completed.');
"""+s[end:]
s = s[:s.index("for (const [field, label] of")]
with NamedTemporaryFile(mode="w",suffix=".mjs",dir=source.parent) as f:
    f.write(s)
    f.flush()
    subprocess.run(["node", "--check", f.name], check=True)
    subprocess.run(["nice", "node", f.name, "1", "empty-profile-control"], check=True)
