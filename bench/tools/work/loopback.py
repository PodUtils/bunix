# SPDX-License-Identifier: 0BSD
"""Set the interface "lo" up. The native root has a network of its own."""
import fcntl
import socket
import struct

s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
name = b"lo"
flags = struct.unpack("16xh", fcntl.ioctl(s, 0x8913, struct.pack("16sh", name, 0) + bytes(24))[:18])[0]
fcntl.ioctl(s, 0x8914, struct.pack("16sh", name, flags | 1) + bytes(24))
