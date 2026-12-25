// SPDX-License-Identifier: 0BSD

export async function many(x, start, details) {
	const a = await x.tab();
	await a.waitView("setup");
	const info = await start(x, a);
	const check = `cd /usr/share/review-layers || exit 1
n=0
for f in entries/*; do
	read -r value < "$f" && [ "$value" = "\${f##*/}" ] || exit 1
	n=$((n + 1))
done
read -r last < latest && echo "$n $last"`;
	x.eq(await a.must(check, "user"), "2047 2047", "each added file and the last replacement in the guest");
	const sum = await a.must("head -c 8192 /dev/urandom > ~/review-many && sync && sha256sum ~/review-many", "user");
	const id = await a.p.evaluate("bunix.record.id");
	await a.p.evaluate("bunix.session.powerOff()");
	await a.waitFor("['off', 'gone'].includes(bunix.session?.state)");
	await a.p.goto(`${x.s.url}?m=${id}`);
	const seen = await a.waitRunning(180_000);
	x.eq(seen.how, "booted", "cold boot");
	x.eq(await a.must(check, "user"), "2047 2047", "all layer entries after cold boot");
	x.eq(await a.must("sha256sum ~/review-many", "user"), sum, "user's own file after cold boot");
	x.eq((await details(a)).volumes, info.layers.map(v => v.sha256), "the complete ordered volume set");
	x.note(`2048 source layers, ${info.layers.length} volumes, 2047 entries, cold boot ${seen.readyMs} ms.`);
}
