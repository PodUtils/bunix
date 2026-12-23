// SPDX-License-Identifier: 0BSD
import assert from "node:assert/strict";
import { Browser } from "../browser.ts";
import { serve } from "../serve.ts";
const [worker, mode] = process.argv.slice(2);
const server = await serve(0, {"/":process.env.OUT,"/img/":process.env.IMG});
const browser = await Browser.launch("delivery-" + process.pid);
try {
  let page = browser.ctx.pages()[0];
  const url = `http://127.0.0.1:${server.port}/index.html?manual&mem=256&net=review-net.js`;
  async function start() {
    await page.goto(url);
    await page.waitForFunction("typeof window.start === 'function'");
    await page.evaluate(async worker => {
      window.bus = new BroadcastChannel("delivery");
      bus.onmessage = ({data}) => { window[data+"Seen"] = true; };
      const m = await window.start({vmWorker:worker});
      await m.ready;
    },worker);
  }
  await start();
  const guest = command => page.evaluate(c => window.machine.exec(c), command);
  const route = await guest("for i in $(seq 50); do ip route get 192.0.2.1 >/dev/null 2>&1 && break; sleep .2; done; ip route get 192.0.2.1");
  assert.equal(route.exitCode,0,route.stderr);
  const receiver = `use IO::Socket::INET;
use IO::Select;
my $s = IO::Socket::INET->new(PeerAddr=>"192.0.2.1",PeerPort=>77,Proto=>"udp") or die $!;
my $select = IO::Select->new($s);
my $handshake = "";
for (1..20) {
  $s->send("hello") or die $!;
  next unless $select->can_read(.5);
  $s->recv($handshake,128);
  last if $handshake eq "ack";
}
die "no handshake" unless $handshake eq "ack";
$s->send("armed") or die $!;
defined($s->recv(my $reply,128)) or die $!;
open(my $out,">","/run/delivery") or die $!;
print $out $reply;
`;
  await guest("cat >/run/reader.pl <<'END'\n"+receiver+"END\nsetsid perl /run/reader.pl </dev/null >/run/reader.log 2>&1 &");
  try { await page.waitForFunction("window.readySeen",null,{timeout:30000}); }
  catch(e) { console.log(await guest("cat /run/reader.log")); throw e; }
  await page.evaluate("machine.freeze().then(() => true)");
  await page.evaluate("bus.postMessage('send')");
  await page.waitForFunction("window.waitingSeen");
  const released = await page.evaluate("machine.release().then(() => 'suspended', e => e.code)");
  assert.equal(released, mode === "base" ? "save-cancelled" : "suspended");
  if (mode === "handover") {
    await page.close();
    page = await browser.ctx.newPage();
    await start();
    assert.equal(await page.evaluate("machine.report.how"),"resumed");
  } else if (released === "suspended") await page.evaluate("machine.resume()");
  const reply = await page.evaluate("machine.exec('for i in $(seq 30); do test -s /run/delivery && break; sleep .1; done; cat /run/delivery').then(r=>r.stdout.trim())");
  console.log(JSON.stringify({worker,mode,released,reply}));
  if (mode === "handover") assert.ok(reply === "" || reply === "receipt");
  else assert.equal(reply, "receipt", "the host had the reply before release");
} finally { await browser.close(); await server.close(); }
