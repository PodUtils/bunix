# SPDX-License-Identifier: 0BSD
# Pass SFTP replies through immediately, including the small version reply.
import os
import subprocess
import sys
from pathlib import Path

cut = int(os.environ["CUT"] or "0")
sent = 0
with subprocess.Popen([os.environ["SERVER"]], stdout=subprocess.PIPE) as server:
	try:
		while not cut or sent < cut:
			block = os.read(server.stdout.fileno(), min(65536, cut - sent) if cut else 65536)
			if not block:
				break
			sys.stdout.buffer.write(block)
			sys.stdout.buffer.flush()
			sent += len(block)
	finally:
		if server.poll() is None:
			server.terminate()
		if not cut:
			Path(os.environ["TRACE"]).write_text(str(sent), encoding="ascii")
