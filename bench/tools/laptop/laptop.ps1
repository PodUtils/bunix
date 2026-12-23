# SPDX-License-Identifier: 0BSD
# What a person with a real, weak Windows laptop sees: the start of the live
# page, a second visit, three commands, and the memory. README.md in this
# directory has the steps for the person.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File laptop.ps1 [-Url URL] [-Headless]
#
# It starts the installed Edge (or Chrome) with an empty profile in a new
# directory, and removes that directory at the end. It installs nothing, needs
# no administrator, and sends nothing: the numbers go to bunix-laptop.json
# beside this script. The file has the type of the PC, the versions and the
# times. It has no names, paths, addresses or serial numbers.
param([string]$Url = 'https://bunix.ajam.dev/', [switch]$Headless)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
$dir = Join-Path ([IO.Path]::GetTempPath()) ('bunix-laptop-' + [guid]::NewGuid())
$file = Join-Path $PSScriptRoot 'bunix-laptop.json'
$result = [ordered]@{ schema = 2; status = 'incomplete'; livePage = $Url -ceq 'https://bunix.ajam.dev/'; headless = [bool]$Headless; warnings = @() }
$stage = 'the search for a browser'

# A value that this PC does not give is null, and the test goes on.
function Get-Safe([scriptblock]$code) { try { & $code } catch { $null } }
function Get-Seconds { $clock.Elapsed.TotalSeconds }

function Find-Browser {
	foreach ($p in 'Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe') {
		foreach ($root in ${env:ProgramFiles(x86)}, $env:ProgramW6432, $env:ProgramFiles, $env:LOCALAPPDATA) {
			if ($root -and (Test-Path (Join-Path $root $p))) { return Join-Path $root $p }
		}
	}
	throw 'This PC has no Edge and no Chrome.'
}

# One command of the DevTools protocol, with one time limit. Events are skipped.
function Send-Command($page, [string]$method, $params = @{}, [int]$seconds = 90) {
	$page.id++
	$bytes = [Text.Encoding]::UTF8.GetBytes((@{ id = $page.id; method = $method; params = $params } | ConvertTo-Json -Depth 6 -Compress))
	$limit = [Threading.CancellationTokenSource]::new(1000 * $seconds)
	try {
		$null = $page.ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, $limit.Token).GetAwaiter().GetResult()
		$part = [ArraySegment[byte]]::new($page.buffer)
		while ($true) {
			$all = [IO.MemoryStream]::new()
			do {
				$got = $page.ws.ReceiveAsync($part, $limit.Token).GetAwaiter().GetResult()
				if ($got.MessageType -eq 'Close') { throw 'the browser closed the connection' }
				$all.Write($page.buffer, 0, $got.Count)
			} until ($got.EndOfMessage)
			$answer = [Text.Encoding]::UTF8.GetString($all.ToArray()) | ConvertFrom-Json
			if ($answer.id -eq $page.id) {
				if ($answer.error) { throw "${method}: $($answer.error.message)" }
				return $answer.result
			}
		}
	} finally { $limit.Dispose() }
}

function Get-Value($page, [string]$code) {
	$r = Send-Command $page 'Runtime.evaluate' @{ expression = $code; awaitPromise = $true; returnByValue = $true }
	if ($r.exceptionDetails) { throw "the page: $($r.exceptionDetails.exception.description)" }
	$r.result.value
}

# Test the expression in the page each 20 ms. The result is the time in seconds.
# It uses no frames: a hidden window has none, and the test must not hang there.
function Wait-Until($page, [string]$code, [string]$what, [int]$seconds) {
	$end = (Get-Seconds) + $seconds
	while ((Get-Seconds) -lt $end) {
		try {
			if (Get-Value $page "new Promise((done) => { const t = performance.now(); const f = () => { let v = false; try { v = Boolean($code); } catch {} if (v) done(true); else if (performance.now() - t > 5000) done(false); else setTimeout(f, 20); }; f(); })") { return Get-Seconds }
		} catch { if ("$_" -notmatch 'context|navigat|Inspected') { throw } ; Start-Sleep -Milliseconds 50 }
	}
	throw "$what did not come in $seconds s"
}

$screen = '(document.querySelector("#term .xterm-rows")?.innerText ?? "").replace(/\u00a0/g, " ").trimEnd()'
$script:marker = 1000
# Type one command and wait for its answer: when it came, how long it took after
# the Enter key, and the last line before the mark.
function Invoke-Guest($page, [string]$command, [int]$seconds = 3000) {
	$script:marker++
	$mark = "Z$($script:marker * 7)Z"
	if (-not (Get-Value $page '(() => { const e = document.querySelector("#term .xterm-helper-textarea"); e?.focus(); return Boolean(e) && document.activeElement === e; })()')) { throw 'the terminal does not take keys' }
	foreach ($c in "echo; $command; echo Z`$(($($script:marker)*7))Z".ToCharArray()) {
		$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyDown'; key = "$c"; text = "$c" }
		$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyUp'; key = "$c" }
	}
	$enter = @{ key = 'Enter'; code = 'Enter'; windowsVirtualKeyCode = 13 }
	$typed = Get-Seconds
	$null = Send-Command $page 'Input.dispatchKeyEvent' ($enter + @{ type = 'keyDown'; text = "`r" })
	$null = Send-Command $page 'Input.dispatchKeyEvent' ($enter + @{ type = 'keyUp' })
	$at = Wait-Until $page "$screen.split('\n').some((l) => l.trim() === '$mark')" $command $seconds
	$lines = @((Get-Value $page $screen) -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
	$i = [array]::LastIndexOf([string[]]$lines, $mark)
	@{ at = $at; seconds = [Math]::Round($at - $typed, 2); output = $(if ($i -gt 0) { $lines[$i - 1] } else { '' }) }
}

# A fixed loop in the browser: the speed of the CPU at that moment.
$loop = '(() => { const all = []; let x = 1; for (let k = 0; k < 5; k++) { const t = performance.now(); for (let i = 0; i < 5e7; i++) x = (x * 31 + i) | 0; all.push(performance.now() - t); } globalThis.keep = x; return all.sort((a, b) => a - b)[2]; })()'

function Get-State($root) {
	$s = [ordered]@{}
	$m = Get-Safe { Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory }
	if ($m) {
		$s.freeMiB = [int]($m.AvailableBytes / 1MB); $s.commitMiB = [int]($m.CommittedBytes / 1MB); $s.commitLimitMiB = [int]($m.CommitLimit / 1MB)
		$s.pagesReadPerSecond = [int]$m.PagesInputPersec
	}
	$power = Get-Safe { Add-Type -AssemblyName System.Windows.Forms; [Windows.Forms.SystemInformation]::PowerStatus }
	if ($power) { $s.power = "$($power.PowerLineStatus)"; $s.batteryPercent = [int](100 * $power.BatteryLifePercent) }
	$mine = Get-Safe {
		$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
		$ids = @([uint32]$root)
		do { $n = $ids.Count; $ids += @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId) } until ($ids.Count -eq $n)
		Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess }
	}
	if ($mine) {
		# In RAM now, and promised. When Windows compresses or pages out, only the second one keeps its size.
		$s.browserRamMiB = [int](($mine | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB)
		$s.browserCommitMiB = [int](($mine | Measure-Object PrivateBytes -Sum).Sum / 1MB)
	}
	$s
}

function Open-Page {
	$flags = @("--user-data-dir=`"$dir`"", '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1200,800')
	if ($Headless) { $flags += '--headless=new' }
	$port = Join-Path $dir 'DevToolsActivePort'
	Remove-Item $port -ErrorAction SilentlyContinue
	$page = @{ ws = [Net.WebSockets.ClientWebSocket]::new(); id = 0; buffer = [byte[]]::new(262144); process = Start-Process $browser ($flags + 'about:blank') -PassThru }
	try {
		$tab = $null
		for ($end = (Get-Seconds) + 300; -not $tab; Start-Sleep -Milliseconds 250) {
			if ((Get-Seconds) -gt $end) { throw 'the browser did not open an empty tab' }
			$tab = Get-Safe {
				$n = @(Get-Content $port)[0]
				Invoke-RestMethod "http://127.0.0.1:$n/json/list" -TimeoutSec 5 | ForEach-Object { $_ } | Where-Object { $_.type -eq 'page' -and $_.url -eq 'about:blank' } | Select-Object -First 1
			}
		}
		$null = $page.ws.ConnectAsync([Uri]$tab.webSocketDebuggerUrl, [Threading.CancellationToken]::None).Wait(60000)
		$null = Send-Command $page 'Page.enable'
		$null = Send-Command $page 'Page.bringToFront'
		$null = Send-Command $page 'Page.addScriptToEvaluateOnNewDocument' @{ source = 'globalThis.wasHidden = document.hidden; document.addEventListener("visibilitychange", () => { wasHidden ||= document.hidden; });' }
	} catch { Close-Page $page; throw }
	Start-Sleep -Seconds 3
	$page
}

# Only the process that this script started, never another Edge.
function Close-Page($page) {
	if ($page.ws.State -eq 'Open') { $null = Get-Safe { Send-Command $page 'Browser.close' @{} 20 } }
	$page.ws.Dispose()
	if (-not $page.process.WaitForExit(120000)) { $page.process.Kill() }
	Start-Sleep -Seconds 3
}

$atPrompt = "document.body.dataset.view === 'machine' && /[`$#] ?`$/.test($screen)"
$atStart = "document.body.dataset.view === 'front' && document.querySelector('#start').getClientRects().length > 0"
$jobs = [ordered]@{
	'shell loop' = @('i=0; while [ $i -lt 100000 ]; do i=$((i+1)); done; echo $i', '100000')
	'python3' = @('python3 -c "import json; print(json.dumps(sum(x * x for x in range(200000))))"', '2666646666700000')
	'write 20 MB' = @('dd if=/dev/zero of=big bs=1M count=20 conv=fsync 2>/dev/null && stat -c %s big; rm -f big', '20971520')
}

function Invoke-Visit([string]$name) {
	$v = [ordered]@{ ended = $false }
	$result[$name] = $v # a visit that fails later keeps its numbers
	$page = Open-Page
	try {
		$v.before = Get-State $page.process.Id
		$from = Get-Seconds
		$null = Send-Command $page 'Page.navigate' @{ url = $Url }
		$at = Wait-Until $page "($atStart) || ($atPrompt)" 'the page' 1800
		if (Get-Value $page "Boolean($atStart)") {
			$v.pageToButton = [Math]::Round($at - $from, 2)
			$from = Get-Seconds
			$null = Get-Value $page 'document.querySelector("#start").click()'
			$v.clicked = $true
		}
		Write-Host '  wait for Linux ...'
		$v.toPrompt = [Math]::Round((Wait-Until $page $atPrompt 'the prompt' 9000) - $from, 2)
		$answer = Invoke-Guest $page 'uname -s'
		$v.toAnswer = [Math]::Round($answer.at - $from, 2)
		if ($answer.output -ne 'Linux') { throw 'the first answer is false' }
		$v.atPrompt = Get-State $page.process.Id
		$v.jobs = [ordered]@{}
		foreach ($job in $jobs.Keys) {
			Write-Host "  $job ..."
			$r = Invoke-Guest $page $jobs[$job][0]
			$v.jobs[$job] = [ordered]@{ seconds = $r.seconds; good = $r.output -eq $jobs[$job][1] }
		}
		$v.atEnd = Get-State $page.process.Id
		$v.wasHidden = Get-Value $page 'Boolean(globalThis.wasHidden)'
		$v.loopMs = [int](Get-Value $page $loop)
		if ($name -eq 'first') { Write-Host '  wait 45 seconds ...'; Start-Sleep -Seconds 45 }
		$v.ended = $true
	} finally { Close-Page $page }
}

# Ask Windows to stay awake until this program ends.
$null = Get-Safe {
	Add-Type -Namespace Bunix -Name Power -MemberDefinition '[System.Runtime.InteropServices.DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint flags);'
	[Bunix.Power]::SetThreadExecutionState([uint32]2147483651)
}
try {
	$browser = Find-Browser
	$stage = 'the look at the PC'
	$cpu = Get-Safe { Get-CimInstance Win32_Processor | Select-Object -First 1 }
	$os = Get-Safe { Get-CimInstance Win32_OperatingSystem }
	$result.cpu = "$($cpu.Name)".Trim(); $result.cores = $cpu.NumberOfCores; $result.threads = $cpu.NumberOfLogicalProcessors
	$result.memoryMiB = Get-Safe { [int]((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1MB) }
	$result.disk = Get-Safe {
		$d = Get-Partition -DriveLetter ([IO.Path]::GetTempPath().Substring(0, 1)) | Get-Disk
		$kind = Get-Safe { (Get-PhysicalDisk | Where-Object DeviceId -EQ $d.Number).MediaType }
		"$($d.BusType) $kind"
	}
	$result.windows = "$($os.Caption) $($os.BuildNumber)"
	$result.browser = "$([IO.Path]::GetFileNameWithoutExtension($browser)) $((Get-Item $browser).VersionInfo.ProductVersion)"
	$result.loadBefore = Get-Safe { [int](1..5 | ForEach-Object { Start-Sleep -Seconds 1; (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime } | Sort-Object)[2] }
	$null = New-Item -ItemType Directory $dir
	foreach ($name in 'first', 'second') {
		$stage = "the $name visit"
		Write-Host "The $name visit. Please do not use the PC until this program ends."
		Invoke-Visit $name
	}
	$result.status = 'complete'
} catch {
	# The text of the error can have a path, so it is not in the file.
	$result.status = "failed in $stage"
	Write-Host "FAULT in ${stage}: $($_.Exception.Message)"
}
for ($i = 0; $i -lt 30 -and (Test-Path $dir); $i++) { try { Remove-Item -Recurse -Force $dir } catch { Start-Sleep -Seconds 1 } }
if (Test-Path $dir) { Write-Host "Please remove this directory: $dir" }

if ($result.loadBefore -gt 20) { $result.warnings += "other programs used $($result.loadBefore)% of the CPU before the test" }
$visits = @('first', 'second' | ForEach-Object { $result[$_] } | Where-Object { $_ })
foreach ($v in $visits) {
	if ($v.wasHidden) { $result.warnings += 'the window was hidden: its times do not count' }
	if ($v.atEnd -and $v.before.power -ne $v.atEnd.power) { $result.warnings += 'the power cable was moved during a visit' }
	if ($v.jobs) { foreach ($job in $v.jobs.Keys) { if (-not $v.jobs[$job].good) { $result.warnings += "false output of the job $job" } } }
}
if ($visits.Count -eq 2 -and $visits[1].loopMs -and [Math]::Abs($visits[1].loopMs / $visits[0].loopMs - 1) -gt 0.2) { $result.warnings += 'the speed of the CPU changed between the visits (heat, battery or another program)' }

[IO.File]::WriteAllText("$file.new", ($result | ConvertTo-Json -Depth 8), [Text.UTF8Encoding]::new($false))
Move-Item -Force "$file.new" $file
"`n$($result.cpu), $($result.memoryMiB) MiB, disk $($result.disk), $($result.windows), $($result.browser)"
foreach ($name in 'first', 'second') {
	$v = $result[$name]
	if (-not $v) { continue }
	$times = if ($v.jobs) { ($v.jobs.Keys | ForEach-Object { "$_ $($v.jobs[$_].seconds) s" }) -join ', ' }
	"$name visit: $($v.toAnswer) s to the first answer; $times; browser $($v.atEnd.browserRamMiB) MiB in RAM and $($v.atEnd.browserCommitMiB) MiB promised; free memory $($v.before.freeMiB) -> $($v.atEnd.freeMiB) MiB"
}
$result.warnings | ForEach-Object { "WARNING: $_" }
"`nThe test is $($result.status). The numbers are in bunix-laptop.json beside this program. Nothing was sent."
