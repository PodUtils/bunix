# SPDX-License-Identifier: 0BSD
# shellcheck shell=bash
# The files of the set "work" (checks/work.mjs), in $W/work: common, x86_64 and
# aarch64. setup.sh reads this file.
: "${here:?}" "${W:?}" "${node:?}"
NODE_VERSION=24.22.2
ZLIB=1.3.1
XTERM=6.0.0
# The project for git: Redis, a tag and the 1000 newest steps of its history.
PROJECT=https://github.com/redis/redis
PROJECT_TAG=7.2.5
PROJECT_COMMIT=f60370ce28b946c1146dcea77c9c399d39601aaa

# The files of the set "unseen" (checks/unseen.mjs), in $W/unseen.
unseen_files() {
	local t=unseen/tmp
	fetch bzip2-1.0.8.tar.gz https://sourceware.org/pub/bzip2/bzip2-1.0.8.tar.gz
	rm -rf unseen && mkdir -p $t/src
	tar -xzf dl/bzip2-1.0.8.tar.gz -C $t/src --strip-components=1
	rm $t/src/manual.ps $t/src/manual.pdf $t/src/manual.html
	tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -cf - -C $t src | gzip -9n >unseen/src.tar.gz
	cp "$here"/unseen/job.* unseen/
	rm -rf $t
}

work_files() {
	local c=work/common arch deb
	fetch "zlib-$ZLIB.tar.gz" "https://github.com/madler/zlib/releases/download/v$ZLIB/zlib-$ZLIB.tar.gz"
	fetch "xterm-$XTERM.tgz" "https://registry.npmjs.org/@xterm/xterm/-/xterm-$XTERM.tgz"
	mkdir -p dist/xterm $c/npm
	tar -xzOf "dl/xterm-$XTERM.tgz" package/lib/xterm.mjs >dist/xterm/xterm.mjs
	cp "dl/zlib-$ZLIB.tar.gz" $c/zlib.tar.gz
	cp "$here"/work/{report,count,loopback}.py $c/
	cp -r "$here"/work/{registry.mjs,ping.mjs,app} $c/npm/
	"$node" "$here/work/npm-pack.mjs" "$here/work/npm.txt" $c/npm/packages
	if [ ! -f $c/tree.tar.gz ]; then
		say "make the inputs of the set work"
		rm -rf work/tmp && mkdir -p work/tmp
		python3 -I "$here/work/make.py" work/tmp
		cp work/tmp/sales.csv work/tmp/table.c $c/
		tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -czf $c/tree.tar.gz.part -C work/tmp tree
		mv $c/tree.tar.gz.part $c/tree.tar.gz
		rm -rf work/tmp
	fi
	if [ ! -d $c/project.git ]; then
		say "fetch $PROJECT $PROJECT_TAG"
		rm -rf work/project.part
		git clone -q --bare --depth 1000 --single-branch --branch $PROJECT_TAG $PROJECT work/project.part
		[ "$(git -C work/project.part rev-parse "$PROJECT_TAG^{commit}")" = $PROJECT_COMMIT ] || { say "$PROJECT_TAG is not the pinned commit"; exit 1; }
		# A branch, so that a clone has files.
		git -C work/project.part update-ref refs/heads/main $PROJECT_COMMIT
		git -C work/project.part symbolic-ref HEAD refs/heads/main
		mv work/project.part $c/project.git
	fi
	for arch in x86_64 aarch64; do
		deb=$([ $arch = x86_64 ] && echo x64 || echo arm64)
		fetch "node-v$NODE_VERSION-linux-$deb.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$deb.tar.xz"
		mkdir -p work/$arch
		cp -u "dl/node-v$NODE_VERSION-linux-$deb.tar.xz" work/$arch/node.tar.xz
		# The repository for apt: these packages and all that they need.
		rm -rf work/$arch/repo && mkdir work/$arch/repo
		cp pool/debianwork-repo/$arch/*.deb work/$arch/repo/
		(cd work/$arch/repo && for d in *.deb; do
			dpkg-deb -f "$d"
			printf 'Filename: ./%s\nSize: %s\nSHA256: %s\n\n' "$d" "$(stat -c %s "$d")" "$(sha256sum "$d" | cut -d' ' -f1)"
		done >Packages)
	done
}
