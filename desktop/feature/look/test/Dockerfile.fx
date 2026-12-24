# The programs for true pictures of the desktop, on a machine with a normal kernel.
FROM debian:13-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends firefox-esr icewm xvfb x11-xserver-utils x11-utils xdotool wmctrl imagemagick faketime dbus-x11 python3-numpy python3-pil librsvg2-bin librsvg2-common adwaita-icon-theme fontconfig fonts-liberation libgtk-3-bin libfreetype6 procps
RUN apt-get install -y --no-install-recommends thunar xfconf lxterminal mousepad libreoffice-writer libreoffice-calc libreoffice-gtk3 ristretto vlc vlc-plugin-qt vlc-plugin-video-output qt5-gtk-platformtheme ffmpeg at-spi2-core python3-pyatspi xterm gcc libc6-dev libx11-dev libfreetype-dev pkg-config webp fonts-noto-color-emoji
