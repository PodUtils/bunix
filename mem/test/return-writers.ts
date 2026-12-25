// SPDX-License-Identifier: 0BSD
// Report Linux write accounting after a return to a disposable guest.
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { Chrome, profile, Tab, TestSite } from "../../app/test/site.ts";

// Write samples to the guest console. No disk file is needed for the log.
const arm = String.raw`cat > /dev/shm/return-writers <<'PERL'
use strict;
use Time::HiRes qw(usleep);
use IO::Handle;
open(my $out, ">", "/dev/console") or die "no guest console";
$out->autoflush(1);
my %previous;
for my $sample (0..180) {
    my %current;
    for my $dir (glob("/proc/[0-9]*")) {
        open(my $stat, "<", "$dir/stat") or next;
        my ($name, $rest) = <$stat> =~ /^\d+ \((.*)\) (.+)$/;
        next unless defined($rest) && $name =~ m{^[-A-Za-z0-9_/.]+$};
        my $start = (split / /, $rest)[19];
        my $key = "$dir/$start/$name";
        open(my $io, "<", "$dir/io") or next;
        my ($bytes) = map { /^write_bytes: (\d+)/ ? $1 : () } <$io>;
        next unless defined $bytes;
        $current{$key} = $bytes;
        if (exists $previous{$key} && $bytes > $previous{$key}) {
            print $out "RIO bytes $sample $name ", $bytes - $previous{$key}, "\n";
        }
    }
    print $out "RIO sample $sample ", scalar(keys %current), "\n";
    %previous = %current;
    usleep(250000);
}
PERL
setsid perl /dev/shm/return-writers </dev/null >/dev/null 2>&1 &`;

// Listen only to new serial output. The terminal text restored from RAM
// can include samples from before suspend.
const observe = String.raw`(() => {
    globalThis.bunixTest = { session: { auto: false } };
    const result = globalThis.writerSamples = { first: null, last: null, tasks: 0, bytes: Object.create(null) };
    let pending = "";
    const dispatch = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (event) {
        if (event.type === "output" && event.detail instanceof Uint8Array) {
            const lines = (pending + new TextDecoder().decode(event.detail)).split("\n");
            pending = lines.pop().slice(-256);
            for (const line of lines) {
                const mark = line.match(/RIO sample (\d+) (\d+)\s*$/);
                if (mark) {
                    result.last = Number(mark[1]);
                    result.first ??= result.last;
                    result.tasks = Number(mark[2]);
                }
                const delta = line.match(/RIO bytes (\d+) ([-A-Za-z0-9_/.]+) (\d+)\s*$/);
                if (delta && result.first !== null && Number(delta[1]) >= result.first + 2) {
                    const name = delta[2];
                    result.bytes[name] = (result.bytes[name] ?? 0) + Number(delta[3]);
                }
            }
        }
        return dispatch.call(this, event);
    };
})()`;

const dir = profile("return-writers-" + randomUUID());
const site = await new TestSite().start();
let browser: Chrome | undefined;
try {
	browser = await Chrome.launch(dir);
	let tab = await Tab.open(browser, site, observe);
	await tab.make();
	await tab.waitRunning();
	await tab.must(arm, "root");
	await tab.waitFor("writerSamples.last >= 1 && writerSamples.tasks > 0", 15_000);
	await tab.p.evaluate("bunix.session.sleep()");
	await tab.p.close();
	tab = await Tab.open(browser, site, observe);
	assert.equal((await tab.waitRunning()).how, "resumed");
	await tab.waitFor("writerSamples.first !== null && writerSamples.last >= writerSamples.first + 20", 30_000);
	console.log(JSON.stringify(await tab.p.evaluate("writerSamples")));
} finally {
	await browser?.close();
	await site.stop();
	rmSync(dir, { recursive: true, force: true });
}
