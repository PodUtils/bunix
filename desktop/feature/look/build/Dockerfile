# SPDX-License-Identifier: 0BSD
# Where the look is made: the Debian of the image, on x86-64, with a compiler for arm64.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ENV DEBIAN_FRONTEND=noninteractive
RUN rm -f /etc/apt/sources.list.d/* && for s in "debian/20261201T000000Z trixie" "debian/20261201T000000Z trixie-updates" "debian-security/20261201T000000Z trixie-security"; do \
	echo "deb [check-valid-until=no] http://snapshot.debian.org/archive/$s main"; done >/etc/apt/sources.list && \
	dpkg --add-architecture arm64 && apt-get -o Acquire::Retries=5 -q update && \
	apt-get install -y -q --allow-downgrades libc6=2.41-12+deb13u5 libc-bin=2.41-12+deb13u5 && \
	apt-get -o Acquire::Retries=5 install -y -q --no-install-recommends python3 python3-pil librsvg2-bin librsvg2-common imagemagick fonttools \
	adwaita-icon-theme fonts-jetbrains-mono git ca-certificates curl dpkg-dev gcc-aarch64-linux-gnu libc6-dev-arm64-cross libx11-dev:arm64 libfreetype-dev:arm64
