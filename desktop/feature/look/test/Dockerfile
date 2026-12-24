# The desktop, native: the same Debian snapshot as the image of bunix.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
ENV DEBIAN_FRONTEND=noninteractive
RUN rm -f /etc/apt/sources.list.d/* && printf "%s\n" \
 "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20261201T000000Z trixie main" \
 "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian/20261201T000000Z trixie-updates main" "deb [check-valid-until=no] http://snapshot.debian.org/archive/debian-security/20261201T000000Z trixie-security main" > /etc/apt/sources.list
RUN apt-get -o Acquire::Retries=5 update && apt-get install -y --allow-downgrades libc6=2.41-12+deb13u5 libc-bin=2.41-12+deb13u5 && apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
 icewm icewm-common pcmanfm lxterminal l3afpad x11-xserver-utils x11-xkb-utils xvfb xserver-xephyr \
 fonts-dejavu-core fonts-liberation librsvg2-common librsvg2-bin adwaita-icon-theme desktop-file-utils \
 dbus-x11 xdotool x11-utils x11-apps imagemagick scrot wmctrl xauth procps strace valgrind file \
 jgmenu rofi thunar xfce4-appfinder gcc libc6-dev libx11-dev libxft-dev libxpm-dev make pkg-config \
 python3 python3-pil fonts-inter fonts-noto-core xsettingsd xterm mousepad locales
CMD ["bash"]
