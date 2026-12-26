// SPDX-License-Identifier: 0BSD
// Read the CPU ticks of live processes from the installed Firefox directory.
import assert from 'node:assert/strict';

const scan = String.raw`
use strict;
use warnings;
sub stat_fields {
    my ($path) = @_;
    open my $stat, "<", $path or return;
    my $line = <$stat>;
    return unless defined $line;
    $line =~ /^(\d+) \((.*)\) ([A-Z]) (.*)$/ or die "Invalid process stat";
    return ($1, $2, split / /, $4);
}

my ($proc) = @ARGV;
for my $dir (glob "$proc/[0-9]*") {
    my $exe = readlink "$dir/exe";
    next unless defined $exe && $exe =~ m{^/usr/lib/firefox-esr/[^/]+$};
    my ($id) = $dir =~ m{/(\d+)$};
    my ($tid, $comm, @lead) = stat_fields("$dir/task/$id/stat");
    my ($pid, $name, @group) = stat_fields("$dir/stat");
    next unless defined $tid && defined $pid && $lead[18] == $group[18];
    die "Invalid process name" if $name =~ /[\t\r\n]/;
    print join("\t", $pid, @group[0,18,10,11,12,13], @lead[10,11], $name), "\n";
}
`;

async function sample(t, trial, round, phase, point) {
  const clock = () => t.p.evaluate('performance.now()');
  const from = await clock();
  const r = await t.exec('/usr/bin/perl', ['-e', scan, '/proc']);
  const to = await clock();
  assert.equal(r.exitCode, 0, 'guest process scan failed: ' + r.stderr);
  const tasks = r.stdout.trimEnd().split('\n').filter(Boolean).map(line => {
    const fields = line.split('\t');
    assert.equal(fields.length, 10);
    const name = fields.pop();
    assert.ok(fields.every(f => /^\d+$/.test(f) && Number.isSafeInteger(Number(f))));
    const [pid, parent, start, user, system, waitedUser, waitedSystem, leadUser, leadSystem] = fields.map(Number);
    return {pid, parent, start, user, system, waitedUser, waitedSystem, leadUser, leadSystem, name};
  });
  console.log(JSON.stringify({trial, round, guestCpu: phase, point, from, to, tasks}));
}

export function guestCpuTrace(t, trial, round, phase) {
  if (process.env.FIREFOX_GUEST_CPU !== '1') return null;
  let next = Infinity;
  return async point => {
    if (point === 'probe' && Date.now() < next) return;
    await sample(t, trial, round, phase, point);
    next = Date.now() + 6000;
  };
}
