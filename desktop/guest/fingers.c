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
/* The kinds of devices that are open, that X has switched on, and that the page
 * knows of. X opens a new device to look at it, closes it, and opens it again
 * some tenths of a second later to read it: a line that is drawn in between
 * reaches nobody. So "open" alone does not count. Without XInput 2 nobody tells
 * what is on, and "open" must do. */
static uint8_t opened, enabled = 0xff, told;

int fingers_can(void) { return !access(SERVICE, W_OK); }
int fingers_fd(void) { return s; }

void fingers_tell(void)
{
	if (told) frame('i', 0, &told, 1);
}

static void news(void)
{
	if (told == (opened & enabled)) return;
	told = opened & enabled;
	frame('i', 0, &told, 1);
}

/* X has met the pen itself, which is a device of its own beside ours. */
static int met;

void fingers_enabled(uint8_t kinds)
{
	met = kinds & PEN_TOOL;
	enabled = kinds & ~PEN_TOOL;
	news();
}

static void end(void)
{
	close(s);
	s = -1, opened = 0;
	news();
}

/* One message of the service. 1: the answer to an order, 0: news, -1: none. */
static int take(void)
{
	uint8_t d[2];
	if (recv(s, d, 2, 0) != 2) return end(), -1;
	opened = d[1];
	news();
	return d[0];
}

void fingers_read(void) { take(); }

/* 0: the kernel has it. */
static int give(const uint8_t *d, size_t n)
{
	if (send(s, d, n, MSG_NOSIGNAL) < 0) return end(), -1;
	/* The kernel must have it before X is asked about the next key. */
	int r;
	while (!(r = take()));
	return r < 0 ? -1 : 0;
}

/* X makes a device for the pen when it comes near for the first time, and loses
 * a press that comes together with that. A pen that never hovers does so: then
 * X hears first that it is near, and has some time for its device. */
static int meet(const uint8_t *d)
{
	uint8_t near[10];
	memcpy(near, d, sizeof near);
	near[1] = d[1] & (1 | 8), near[6] = near[7] = 0;
	if (give(near, sizeof near)) return -1;
	for (int i = 0; i < 50 && !met; i++) usleep(4000), pointer_devices();
	return 0;
}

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
	if (n == 10 && d[0] == 'p' && d[1] & (2 | 16) && enabled != 0xff && !met && meet(d)) return;
	give(d, n);
}
