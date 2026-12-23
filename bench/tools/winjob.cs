// SPDX-License-Identifier: 0BSD
// The Windows helper of lib/windows.mjs. The C# compiler of .NET Framework 4,
// which each Windows has, builds it (tools/setup-windows.sh). Two modes:
//
//   winjob run PIPE MASK COMMIT RATE -- COMMAND LINE
//       Start the command in a new job object. MASK: the CPUs, as a hexadecimal
//       mask, 0 for all. COMMIT: the limit of committed memory in bytes, 0 for
//       none. RATE: the hard limit of CPU time, in 1/10000 of all CPUs of the
//       host, 0 for none. The command gets the standard handles of this program. The named
//       pipe PIPE takes one command for each line and gives one line back:
//         cpu        CPU time of all processes of the job in us, ended ones too
//         usage      JSON: memory of each process, peak, CPU time
//         limits     JSON: the limits that Windows says the job has
//         stop MS    wait up to MS for the end of all processes, then end them;
//                    gives the number of processes that stayed
//       When the pipe closes, or when this program ends in any way, Windows ends
//       all processes of the job. So a harness that dies leaves nothing.
//
//   winjob slow MASK PERCENT
//       Take the first PERCENT of each 8 ms of all CPUs in MASK at the same
//       time, with a high priority. So a program there sees slower CPUs, and a
//       thread cannot escape to the other CPU. It ends when its standard input
//       ends.
//
//   winjob meter
//       Commands on standard input:
//         cpus             idle, kernel and user time of each CPU, in us
//         spin CPU         the time of a fixed loop on this CPU, in us
//         affinity PID MASK
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class WinJob {
	[StructLayout(LayoutKind.Sequential)]
	struct BasicLimits {
		public long ProcessTime, JobTime;
		public uint Flags;
		public UIntPtr MinWorkingSet, MaxWorkingSet;
		public uint ActiveProcesses;
		public UIntPtr Affinity;
		public uint Priority, Scheduling;
	}
	[StructLayout(LayoutKind.Sequential)]
	struct ExtendedLimits {
		public BasicLimits Basic;
		public ulong Io0, Io1, Io2, Io3, Io4, Io5;
		public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
	}
	[StructLayout(LayoutKind.Sequential)]
	struct CpuRate { public uint Flags, Rate; }
	[StructLayout(LayoutKind.Sequential)]
	struct Accounting {
		public long User, Kernel, PeriodUser, PeriodKernel;
		public uint PageFaults, Total, Active, Terminated;
	}
	[StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
	struct StartupInfo {
		public int Size;
		public string Reserved, Desktop, Title;
		public int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
		public short Show, Reserved2;
		public IntPtr Reserved3, Input, Output, Error;
	}
	[StructLayout(LayoutKind.Sequential)]
	struct ProcessInfo {
		public IntPtr Process, Thread;
		public int ProcessId, ThreadId;
	}
	[StructLayout(LayoutKind.Sequential)]
	struct Performance {
		public int Size;
		public UIntPtr CommitTotal, CommitLimit, CommitPeak, PhysicalTotal, PhysicalAvailable, SystemCache, KernelTotal, KernelPaged, KernelNonpaged, PageSize;
		public int Handles, Processes, Threads;
	}

	const string K = "kernel32.dll", N = "ntdll.dll";
	[DllImport(K, SetLastError = true, CharSet = CharSet.Unicode)] static extern IntPtr CreateJobObjectW(IntPtr security, string name);
	[DllImport(K, SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits info, int size);
	[DllImport(K, SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref CpuRate info, int size);
	[DllImport(K, SetLastError = true)] static extern IntPtr CreateWaitableTimerExW(IntPtr security, IntPtr name, uint flags, uint access);
	[DllImport(K, SetLastError = true)] static extern bool SetWaitableTimer(IntPtr timer, ref long due, int period, IntPtr routine, IntPtr arg, bool resume);
	[DllImport(K)] static extern uint WaitForSingleObject(IntPtr handle, uint ms);
	[DllImport(K, SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, int size, IntPtr got);
	[DllImport(K, SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
	[DllImport(K, SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
	[DllImport(K, SetLastError = true, CharSet = CharSet.Unicode)]
	static extern bool CreateProcessW(string app, StringBuilder line, IntPtr ps, IntPtr ts, bool inherit, uint flags, IntPtr env, string dir, ref StartupInfo si, out ProcessInfo pi);
	[DllImport(K, SetLastError = true)] static extern uint ResumeThread(IntPtr thread);
	[DllImport(K, SetLastError = true)] static extern bool TerminateProcess(IntPtr process, uint code);
	[DllImport(K)] static extern IntPtr GetStdHandle(int which);
	[DllImport(K)] static extern bool SetHandleInformation(IntPtr handle, uint mask, uint flags);
	[DllImport(K)] static extern bool GetExitCodeProcess(IntPtr process, out uint code);
	[DllImport(K, SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
	[DllImport(K)] static extern bool CloseHandle(IntPtr handle);
	[DllImport(K, SetLastError = true)] static extern bool SetProcessAffinityMask(IntPtr process, UIntPtr mask);
	[DllImport(K)] static extern UIntPtr SetThreadAffinityMask(IntPtr thread, UIntPtr mask);
	[DllImport(K)] static extern IntPtr GetCurrentThread();
	[DllImport(K)] static extern bool K32GetPerformanceInfo(out Performance info, int size);
	[DllImport(N)] static extern int NtQuerySystemInformation(int kind, IntPtr info, int size, out int got);
	[DllImport(N)] static extern int NtQueryInformationProcess(IntPtr process, int kind, IntPtr info, int size, out int got);

	static IntPtr job;

	static void Check(bool ok, string what) {
		if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), what + ": " + new Win32Exception().Message);
	}

	static T Query<T>(int kind) {
		int size = Marshal.SizeOf(typeof(T));
		IntPtr p = Marshal.AllocHGlobal(size);
		try {
			Check(QueryInformationJobObject(job, kind, p, size, IntPtr.Zero), "QueryInformationJobObject");
			return (T)Marshal.PtrToStructure(p, typeof(T));
		} finally { Marshal.FreeHGlobal(p); }
	}

	static long CpuUs() { var a = Query<Accounting>(1); return (a.User + a.Kernel) / 10; }
	static uint Active() { return Query<Accounting>(1).Active; }

	static long[] Pids() {
		int size = 8 + 8 * 4096;
		IntPtr p = Marshal.AllocHGlobal(size);
		try {
			Check(QueryInformationJobObject(job, 3, p, size, IntPtr.Zero), "the process list");
			var ids = new long[Marshal.ReadInt32(p, 4)];
			for (int i = 0; i < ids.Length; i++) ids[i] = Marshal.ReadInt64(p, 8 + 8 * i);
			return ids;
		} finally { Marshal.FreeHGlobal(p); }
	}

	static IntPtr System(int kind, int size) {
		int got;
		for (;;) {
			IntPtr p = Marshal.AllocHGlobal(size);
			int status = NtQuerySystemInformation(kind, p, size, out got);
			if (status == 0) return p;
			Marshal.FreeHGlobal(p);
			if (status != unchecked((int)0xC0000004)) throw new Exception("NtQuerySystemInformation: " + status.ToString("x"));
			size *= 2;
		}
	}

	/** The --type of a Chromium process, or the name of the program. */
	static string Kind(long pid, string image) {
		IntPtr h = OpenProcess(0x1000, false, (int)pid);
		if (h == IntPtr.Zero) return image;
		IntPtr p = Marshal.AllocHGlobal(1 << 16);
		try {
			int got;
			if (NtQueryInformationProcess(h, 60, p, 1 << 16, out got) != 0) return image;
			string line = Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, 8), (ushort)Marshal.ReadInt16(p) / 2);
			int i = line.IndexOf("--type=");
			if (i < 0) return image;
			int end = line.IndexOf(' ', i);
			return line.Substring(i + 7, (end < 0 ? line.Length : end) - i - 7).Trim('"');
		} finally { Marshal.FreeHGlobal(p); CloseHandle(h); }
	}

	static string Usage() {
		var ids = Pids();
		// SYSTEM_PROCESS_INFORMATION of 64-bit Windows. It is the only source of
		// the private working set that needs no handle and no counter service.
		IntPtr all = System(5, 1 << 20);
		long priv = 0, commit = 0, full = 0;
		int n = 0;
		var list = new StringBuilder();
		try {
			for (IntPtr p = all; ; p = new IntPtr(p.ToInt64() + Marshal.ReadInt32(p))) {
				long pid = Marshal.ReadInt64(p, 0x50);
				if (Array.IndexOf(ids, pid) >= 0) {
					string image = Marshal.PtrToStringUni(Marshal.ReadIntPtr(p, 0x40), (ushort)Marshal.ReadInt16(p, 0x38) / 2);
					long ws = Marshal.ReadInt64(p, 0x08), pb = Marshal.ReadInt64(p, 0xC8), fs = Marshal.ReadInt64(p, 0x90);
					priv += ws; commit += pb; full += fs;
					list.AppendFormat("{0}{{\"type\":\"{1}\",\"private\":{2},\"commit\":{3},\"workingSet\":{4}}}", n++ > 0 ? "," : "", Kind(pid, image).Replace("\\", "/"), ws, pb, fs);
				}
				if (Marshal.ReadInt32(p) == 0) break;
			}
		} finally { Marshal.FreeHGlobal(all); }
		var limits = Query<ExtendedLimits>(9);
		Performance s;
		K32GetPerformanceInfo(out s, Marshal.SizeOf(typeof(Performance)));
		ulong page = s.PageSize.ToUInt64();
		return string.Format("{{\"private\":{0},\"commit\":{1},\"workingSet\":{2},\"processes\":{3},\"cpuUs\":{4},\"peakCommit\":{5},\"systemCommit\":{6},\"available\":{7},\"list\":[{8}]}}",
			priv, commit, full, n, CpuUs(), limits.PeakJobMemory.ToUInt64(), s.CommitTotal.ToUInt64() * page, s.PhysicalAvailable.ToUInt64() * page, list);
	}

	static string Limits(bool rate) {
		var l = Query<ExtendedLimits>(9);
		var r = rate ? Query<CpuRate>(15) : new CpuRate();
		return string.Format("{{\"flags\":{0},\"affinity\":{1},\"commitMax\":{2},\"cpuRate\":{3},\"cpuRateFlags\":{4}}}", l.Basic.Flags, l.Basic.Affinity.ToUInt64(), l.JobMemory.ToUInt64(), r.Rate, r.Flags);
	}

	static uint Stop(int ms) {
		var t = Stopwatch.StartNew();
		while (Active() > 0 && t.ElapsedMilliseconds < ms) Thread.Sleep(20);
		uint left = Active();
		if (left > 0) TerminateJobObject(job, 1);
		while (Active() > 0) Thread.Sleep(5);
		return left;
	}

	static int Run(string pipeName, string mask, string commit, string rate) {
		var limits = new ExtendedLimits();
		limits.Basic.Flags = 0x2000; // end the processes when the last handle closes
		ulong cpus = Convert.ToUInt64(mask, 16), bytes = ulong.Parse(commit);
		if (cpus != 0) { limits.Basic.Flags |= 0x10; limits.Basic.Affinity = new UIntPtr(cpus); }
		if (bytes != 0) { limits.Basic.Flags |= 0x200; limits.JobMemory = new UIntPtr(bytes); }
		job = CreateJobObjectW(IntPtr.Zero, null);
		Check(job != IntPtr.Zero, "CreateJobObject");
		Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))), "SetInformationJobObject");

		var cpu = new CpuRate();
		cpu.Flags = 1 | 4; // on, hard limit
		cpu.Rate = uint.Parse(rate);
		if (cpu.Rate != 0) Check(SetInformationJobObject(job, 15, ref cpu, 8), "the limit of CPU time");

		var pipe = new NamedPipeServerStream(pipeName, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous);
		// The raw command line after " -- ", so no argument is quoted again.
		string raw = Environment.CommandLine;
		var line = new StringBuilder(raw.Substring(raw.IndexOf(" -- ") + 4));
		var si = new StartupInfo();
		si.Size = Marshal.SizeOf(typeof(StartupInfo));
		si.Flags = 0x100;
		si.Input = GetStdHandle(-10); si.Output = GetStdHandle(-11); si.Error = GetStdHandle(-12);
		foreach (var h in new[] { si.Input, si.Output, si.Error }) SetHandleInformation(h, 1, 1);
		ProcessInfo pi;
		Check(CreateProcessW(null, line, IntPtr.Zero, IntPtr.Zero, true, 0x4, IntPtr.Zero, null, ref si, out pi), "CreateProcess " + line);
		if (!AssignProcessToJobObject(job, pi.Process)) {
			int e = Marshal.GetLastWin32Error();
			TerminateProcess(pi.Process, 1);
			throw new Win32Exception(e, "AssignProcessToJobObject");
		}
		ResumeThread(pi.Thread);

		var connected = pipe.BeginWaitForConnection(null, null);
		if (!connected.AsyncWaitHandle.WaitOne(20000)) return 1;
		pipe.EndWaitForConnection(connected);
		var input = new StreamReader(pipe);
		var output = new StreamWriter(pipe) { AutoFlush = true, NewLine = "\n" };
		try {
			for (string s; (s = input.ReadLine()) != null; ) {
				var w = s.Split(' ');
				if (w[0] == "cpu") output.WriteLine(CpuUs());
				else if (w[0] == "usage") output.WriteLine(Usage());
				else if (w[0] == "limits") output.WriteLine(Limits(cpu.Rate != 0));
				else if (w[0] == "stop") {
					uint left = Stop(int.Parse(w[1])), code;
					GetExitCodeProcess(pi.Process, out code);
					output.WriteLine(left);
					return (int)code;
				} else output.WriteLine("unknown command");
			}
		} catch (IOException) { }
		TerminateJobObject(job, 1);
		return 1;
	}

	static ulong Spin(int cpu, out double us) {
		SetThreadAffinityMask(GetCurrentThread(), new UIntPtr(1UL << cpu));
		Thread.Sleep(0);
		ulong x = 88172645463325252UL;
		var t = Stopwatch.StartNew();
		for (int i = 0; i < 4000000; i++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; }
		us = t.Elapsed.TotalMilliseconds * 1000;
		return x;
	}

	static int Slow(string mask, int percent) {
		ulong cpus = Convert.ToUInt64(mask, 16);
		long whole = Stopwatch.Frequency * 8 / 1000, busy = whole * percent / 100;
		long early = Stopwatch.Frequency / 2500; // the timer is about 0.4 ms late
		// The caller can have an affinity without these CPUs, and a child gets it.
		Process.GetCurrentProcess().ProcessorAffinity = new IntPtr((long)cpus);
		Process.GetCurrentProcess().PriorityClass = ProcessPriorityClass.High;
		for (int c = 0; c < 64; c++) {
			if ((cpus >> c & 1) == 0) continue;
			var one = new UIntPtr(1UL << c);
			var t = new Thread(() => {
				Thread.BeginThreadAffinity();
				if (SetThreadAffinityMask(GetCurrentThread(), one) == UIntPtr.Zero) Environment.Exit(1);
				// 2: a timer with a high resolution, Windows 10 1803 and later.
				IntPtr timer = CreateWaitableTimerExW(IntPtr.Zero, IntPtr.Zero, 2, 0x1F0003);
				for (;;) {
					long at;
					while ((at = Stopwatch.GetTimestamp() % whole) < busy || at > whole - early) { }
					long due = -((whole - early - at) * 10000000 / Stopwatch.Frequency);
					if (!SetWaitableTimer(timer, ref due, 0, IntPtr.Zero, IntPtr.Zero, false)) Environment.Exit(1);
					WaitForSingleObject(timer, 100);
				}
			});
			t.IsBackground = true;
			t.Priority = ThreadPriority.Highest;
			t.Start();
		}
		while (Console.In.ReadLine() != null) { }
		return 0;
	}

	static int Meter() {
		Thread.BeginThreadAffinity();
		for (string s; (s = Console.In.ReadLine()) != null; ) {
			var w = s.Split(' ');
			if (w[0] == "cpus") {
				IntPtr p = System(8, 48 * Environment.ProcessorCount);
				var b = new StringBuilder("[");
				for (int i = 0; i < Environment.ProcessorCount; i++)
					b.AppendFormat("{0}[{1},{2},{3}]", i > 0 ? "," : "", Marshal.ReadInt64(p, 48 * i) / 10, Marshal.ReadInt64(p, 48 * i + 8) / 10, Marshal.ReadInt64(p, 48 * i + 16) / 10);
				Marshal.FreeHGlobal(p);
				Console.Out.WriteLine(b.Append("]"));
			} else if (w[0] == "spin") {
				double us;
				ulong x = Spin(int.Parse(w[1]), out us);
				Console.Out.WriteLine("[" + us.ToString("F1", global::System.Globalization.CultureInfo.InvariantCulture) + ",\"" + x.ToString("x") + "\"]");
			} else if (w[0] == "affinity") {
				IntPtr h = OpenProcess(0x0200 | 0x0400, false, int.Parse(w[1]));
				Check(h != IntPtr.Zero && SetProcessAffinityMask(h, new UIntPtr(Convert.ToUInt64(w[2], 16))), "affinity");
				CloseHandle(h);
				Console.Out.WriteLine("true");
			} else Console.Out.WriteLine("null");
			Console.Out.Flush();
		}
		return 0;
	}

	static int Main(string[] a) {
		try {
			if (a.Length == 1 && a[0] == "meter") return Meter();
			if (a.Length == 3 && a[0] == "slow") return Slow(a[1], int.Parse(a[2]));
			if (a.Length > 6 && a[0] == "run" && a[5] == "--") return Run(a[1], a[2], a[3], a[4]);
			Console.Error.WriteLine("usage: winjob run PIPE MASK COMMIT RATE -- COMMAND | winjob slow MASK PERCENT | winjob meter");
			return 64;
		} catch (Exception e) {
			Console.Error.WriteLine("winjob: " + e.Message);
			return 1;
		}
	}
}
