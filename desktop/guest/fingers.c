// SPDX-License-Identifier: 0BSD
/* The agent's side of touch and pen: the devices are with a service of the
 * system (hid.c), because the user must not open /dev/uhid. */
#include "agent.h"

#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#define SERVICE "/run/web-desktop-hid"

static int s = -1;
/* The kinds of devices that X reads. */
static uint8_t opened;

int fingers_can(void) { return !access(SERVICE, W_OK); }
int fingers_fd(void) { return s; }

void fingers_tell(void)
{
	if (opened) frame('i', 0, &opened, 1);
}

static void end(void)
{
	close(s);
	s = -1, opened = 0;
	frame('i', 0, &opened, 1);
}

/* One message of the service. 1: the answer to an order, 0: news, -1: none. */
static int take(void)
{
	uint8_t d[2];
	if (recv(s, d, 2, 0) != 2) return end(), -1;
	if (d[1] != opened) opened = d[1], frame('i', 0, &opened, 1);
	return d[0];
}

void fingers_read(void) { take(); }

void fingers_order(const uint8_t *d, size_t n)
{
	if (s < 0) {
		struct sockaddr_un a = { .sun_family = AF_UNIX, .sun_path = SERVICE };
		if (!n || d[0] != 'd') return;
		/* The service has one client. Behind another one we would wait for
		 * ever, and the keyboard of the user with us. It starts now, and a
		 * slow PC needs its time for that. */
		struct timeval patience = { .tv_sec = 5 };
		s = socket(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0);
		setsockopt(s, SOL_SOCKET, SO_RCVTIMEO, &patience, sizeof patience);
		if (s < 0 || connect(s, (void *)&a, sizeof a)) {
			perror("web-desktop-agent: " SERVICE);
			close(s), s = -1;
			return;
		}
	}
	if (send(s, d, n, MSG_NOSIGNAL) < 0) return end();
	/* The kernel must have it before X is asked about the next key. */
	while (!take());
}
