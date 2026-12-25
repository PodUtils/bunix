# SPDX-License-Identifier: 0BSD
# Press keys as a real keyboard does, through Windows and not through the
# browser's test interface: only so the keys of Windows and of the browser's
# window come into play. For keys-windows.ts, on a test machine only: it
# ends the programs that a key opened. One command on each line of the input,
# one line of answer:
#
#   front TITLE          put the window whose title begins so in front
#   press Ctrl+W 60      press, hold for 60 ms, let go; answers the window in front
#   end                  end Task Manager, the search and the screenshot tool
#   shot FILE            a picture of the whole screen
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class K {
	[StructLayout(LayoutKind.Sequential)] struct KI { public ushort vk, scan; public uint flags, time; public IntPtr extra; }
	[StructLayout(LayoutKind.Explicit, Size = 40)] struct I { [FieldOffset(0)] public uint type; [FieldOffset(8)] public KI k; }
	delegate bool Each(IntPtr w, IntPtr p);
	[DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint n, I[] i, int size);
	[DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
	[DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
	[DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr w);
	[DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
	[DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
	[DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, IntPtr p);
	[DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool on);
	[DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
	[DllImport("user32.dll")] static extern bool SystemParametersInfo(uint a, uint b, IntPtr c, uint d);
	[DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
	static string Title(IntPtr w) { var s = new StringBuilder(300); GetWindowText(w, s, 300); return s.ToString(); }
	public static string Front() { return Title(GetForegroundWindow()); }
	public static string ToFront(string title) {
		IntPtr found = IntPtr.Zero;
		EnumWindows((w, p) => { if (IsWindowVisible(w) && Title(w).StartsWith(title)) { found = w; return false; } return true; }, IntPtr.Zero);
		if (found == IntPtr.Zero) return "no window";
		for (int i = 0; i < 10 && GetForegroundWindow() != found; i++) {
			SystemParametersInfo(0x2001, 0, IntPtr.Zero, 0); /* no wait before another window may come to the front */
			uint other = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero), me = GetCurrentThreadId();
			AttachThreadInput(me, other, true);
			BringWindowToTop(found);
			SetForegroundWindow(found);
			AttachThreadInput(me, other, false);
			System.Threading.Thread.Sleep(100);
		}
		return Front();
	}
	static void Key(int code, bool up) {
		var i = new I[1];
		i[0].type = 1;
		i[0].k.scan = (ushort)(code & 0xff);
		i[0].k.flags = 8u | (code > 0xff ? 1u : 0u) | (up ? 2u : 0u);
		if (SendInput(1, i, Marshal.SizeOf(typeof(I))) != 1) throw new Exception("SendInput: " + Marshal.GetLastWin32Error());
		System.Threading.Thread.Sleep(30);
	}
	/* Codes above 0xff have the prefix E0. */
	public static void Press(int[] codes, int hold) {
		foreach (int c in codes) Key(c, false);
		System.Threading.Thread.Sleep(hold);
		for (int i = codes.Length - 1; i >= 0; i--) Key(codes[i], true);
	}
}
"@
# Scan codes of set 1, and 0x100 for the prefix E0.
$scan = @{ Esc = 0x01; Tab = 0x0F; Enter = 0x1C; Space = 0x39; Ctrl = 0x1D; Shift = 0x2A; Alt = 0x38; Win = 0x15B; Menu = 0x15D; PrintScreen = 0x137; Delete = 0x153; End = 0x14F; Left = 0x14B
	F1 = 0x3B; F2 = 0x3C; F3 = 0x3D; F4 = 0x3E; F5 = 0x3F; F6 = 0x40; F7 = 0x41; F8 = 0x42; F9 = 0x43; F10 = 0x44; F11 = 0x57; F12 = 0x58
	W = 0x11; R = 0x13; T = 0x14; P = 0x19; D = 0x20; L = 0x26; N = 0x31; J = 0x24; A = 0x1E; '1' = 0x02 }
[Console]::OutputEncoding = [Text.Encoding]::UTF8
while ($null -ne ($line = [Console]::In.ReadLine())) {
	$verb, $what, $n = $line.Split(' ')
	try {
		$say = switch ($verb) {
			front { [K]::ToFront($what) }
			press {
				$codes = [int[]]@($what.Split('+') | ForEach-Object { if (-not $scan.ContainsKey($_)) { throw "no key $_" }; $scan[$_] })
				[K]::Press($codes, [int]$n)
				Start-Sleep -Milliseconds 400
				[K]::Front()
			}
			end { Get-Process Taskmgr, SnippingTool, ScreenClippingHost, SearchApp, SearchHost, StartMenuExperienceHost -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; 'ended' }
			shot {
				$b = [Windows.Forms.SystemInformation]::VirtualScreen
				$p = New-Object Drawing.Bitmap $b.Width, $b.Height
				[Drawing.Graphics]::FromImage($p).CopyFromScreen($b.Location, [Drawing.Point]::Empty, $b.Size)
				$p.Save($what)
				'saved'
			}
		}
	} catch { $say = "FAILED $($_.Exception.Message)" }
	[Console]::Out.WriteLine("$say".Replace("`n", ' ').Replace("`r", ''))
}
