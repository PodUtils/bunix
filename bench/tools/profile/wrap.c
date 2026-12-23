// SPDX-License-Identifier: 0BSD
// A wrapper that measures one program. profile.sh renames PROGRAM to
// PROGRAM.real and puts this file at its place. Each run adds one line to
// /tmp/profile.log: name, start, end, user time, system time (seconds), and the
// C file of the command. With the name "mark" it writes the start of a phase.
#define _GNU_SOURCE
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static double now(void)
{
	struct timespec t;
	clock_gettime(CLOCK_MONOTONIC, &t);
	return t.tv_sec + t.tv_nsec / 1e9;
}

static double seconds(struct timeval t)
{
	return t.tv_sec + t.tv_usec / 1e6;
}

static void put(const char *name, double start, double end, const struct rusage *r, int argc, char **argv)
{
	char line[600];
	const char *file = "-";
	int fd, n;

	for (int i = 1; i < argc; i++) {
		size_t k = strlen(argv[i]);
		if (k > 2 && !strcmp(argv[i] + k - 2, ".c"))
			file = argv[i];
	}
	n = snprintf(line, sizeof(line), "%.200s %.6f %.6f %.6f %.6f %.100s\n", name, start, end, seconds(r->ru_utime), seconds(r->ru_stime), file);
	fd = open("/tmp/profile.log", O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0666);
	if (fd < 0 || write(fd, line, n) != n)
		_exit(125);
	close(fd);
}

int main(int argc, char **argv)
{
	double start = now();
	struct rusage r = { 0 };
	char path[4200], name[300];
	ssize_t n = readlink("/proc/self/exe", path, 4000);
	pid_t child;
	int status;

	if (n < 0)
		return 126;
	path[n] = 0;
	snprintf(name, sizeof(name), "%s", strrchr(path, '/') + 1);
	if (!strcmp(name, "mark")) {
		snprintf(name, sizeof(name), "@%s", argc > 1 ? argv[1] : "");
		put(name, start, start, &r, 0, argv);
		return 0;
	}
	strcat(path, ".real");
	child = vfork();
	if (!child) {
		execv(path, argv);
		_exit(127);
	}
	signal(SIGINT, SIG_IGN);
	if (child < 0 || waitpid(child, &status, 0) != child)
		return 126;
	getrusage(RUSAGE_CHILDREN, &r);
	put(name, start, now(), &r, argc, argv);
	if (WIFSIGNALED(status)) {
		signal(WTERMSIG(status), SIG_DFL);
		raise(WTERMSIG(status));
	}
	return WEXITSTATUS(status);
}
