// SPDX-License-Identifier: 0BSD
// Make a target from its name: SYSTEM-DISTRO[?key=value&...].
//
//   unkernel-alpine              the published package, in Chromium
//   native-debian                the same distribution on the host CPU
//   qemu-alpine                  the arm64 distribution with qemu-user
//   windows-debian               the Windows build of the few same programs
//   unkernel-alpine?cpus=1       one guest CPU
//   unkernel-alpine?mem=1024     guest memory in MiB
//   native-alpine?work=1.2       20% more work: the planted fault of selftest.mjs
//   native-alpine?as=again       a second name for the same target
//
// A target needs three methods:
//
//   boot()                start; { ms } until the first command has an answer
//   exec(cmd)             { stdout, stderr, exit, ms }, for one line of sh. The
//                         programs of the checks are in /root/bench, for the
//                         CPU that "uname -m" names (tools/prepare.sh)
//   stats()               { footprint, processes, cpuUs, peak, detail }, as
//                         Group.usage() in lib/system.mjs gives it
//
// It can have more. The harness uses them when they exist:
//
//   identify()            hashes of all that runs
//   prepare()             make the prepared state one time (not timed)
//   openPrepared()        a new copy of that state with a cold cache
//   openEmpty(), reopen() a first and a second visit (check "boot")
//   cpuUs(), limits()     CPU time and limits, without a cost for a timed run
//   shutdown(), close()   the normal end, and the end after a fault
//   checks, only          the checks and the samples that have a meaning here
//
// ms comes from the clock of the page or of the host, never from the guest.
import { Fake } from "./fake.mjs";
import { Native, Qemu } from "./native.mjs";
import { Own } from "./own.mjs";
import { Unkernel } from "./unkernel.mjs";
import { Windows } from "./windows.mjs";

const SYSTEMS = { native: Native, qemu: Qemu, unkernel: Unkernel, own: Own, windows: Windows, fake: Fake };

export function parseSpec(text) {
	const [name, query = ""] = text.split("?");
	const m = /^([a-z]+)-([a-z]+)$/.exec(name);
	if (!m || !SYSTEMS[m[1]]) throw new Error(`unknown target ${text} (systems: ${Object.keys(SYSTEMS).join(", ")})`);
	const options = Object.fromEntries(new URLSearchParams(query));
	return { system: m[1], distro: m[2], name: text, work: Number(options.work ?? 1), ...options, label: text };
}

export function makeTarget(text, env) {
	const spec = parseSpec(text);
	return new SYSTEMS[spec.system](spec, env);
}
