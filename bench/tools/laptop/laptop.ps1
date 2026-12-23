# SPDX-License-Identifier: 0BSD
# What a person with a real, weak Windows laptop sees: the start of the live
# page, a second visit, three commands, and the memory. README.md in this
# directory has the steps for the person.
#
#   powershell -ExecutionPolicy Bypass -File laptop.ps1 [-Url URL] [-Rounds 1] [-Headless]
#
# It starts the installed Edge (or Chrome) with an empty profile in a new
# directory, and removes that directory at the end. It installs nothing, needs
# no administrator, and sends nothing: the numbers go to bunix-laptop.json
# beside this script. The file has the type of the PC and the times. It has no
# names, paths, addresses or serial numbers.
param([string]$Url = 'https://bunix.ajam.dev/', [int]$Rounds = 1, [switch]$Headless)
$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
$dir = Join-Path ([IO.Path]::GetTempPath()) ('bunix-laptop-' + $PID)
$none = [Threading.CancellationToken]::None

function Find-Browser {
	foreach ($p in 'Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe') {
		foreach ($root in ${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA) {
			if ($root -and (Test-Path (Join-Path $root $p))) { return Join-Path $root $p }
		}
	}
	throw 'This PC has no Edge and no Chrome.'
}

# One command of the DevTools protocol; events are not used.
function Send-Command($page, [string]$method, $params = @{}, [int]$seconds = 60) {
	$page.id++
	$text = @{ id = $page.id; method = $method; params = $params } | ConvertTo-Json -Depth 6 -Compress
	$bytes = [Text.Encoding]::UTF8.GetBytes($text)
	$page.ws.SendAsync([ArraySegment[byte]]::new($bytes), 'Text', $true, $none).Wait()
	$end = $clock.Elapsed.TotalSeconds + $seconds
	while ($clock.Elapsed.TotalSeconds -lt $end) {
		$all = New-Object IO.MemoryStream
		do {
			$part = [ArraySegment[byte]]::new($page.buffer)
			$got = $page.ws.ReceiveAsync($part, $none)
			while (-not $got.Wait(1000)) { if ($clock.Elapsed.TotalSeconds -gt $end) { throw "$method gave no answer in $seconds s" } }
			$all.Write($page.buffer, 0, $got.Result.Count)
		} until ($got.Result.EndOfMessage)
		$answer = [Text.Encoding]::UTF8.GetString($all.ToArray()) | ConvertFrom-Json
		if ($answer.id -eq $page.id) {
			if ($answer.error) { throw "${method}: $($answer.error.message)" }
			return $answer.result
		}
	}
	throw "$method gave no answer in $seconds s"
}

function Get-Value($page, [string]$code, [int]$seconds = 60) {
	$r = Send-Command $page 'Runtime.evaluate' @{ expression = $code; awaitPromise = $true; returnByValue = $true } $seconds
	if ($r.exceptionDetails) { throw "the page: $($r.exceptionDetails.exception.description)" }
	$r.result.value
}

# Wait, frame by frame, until the expression is true. The result is the time in seconds.
function Wait-Until($page, [string]$code, [string]$what, [int]$seconds) {
	$end = $clock.Elapsed.TotalSeconds + $seconds
	while ($clock.Elapsed.TotalSeconds -lt $end) {
		try {
			if (Get-Value $page "new Promise((done) => { const t = performance.now(); const f = () => { let v = false; try { v = Boolean($code); } catch {} if (v) done(true); else if (performance.now() - t > 5000) done(false); else requestAnimationFrame(f); }; f(); })" 60) { return $clock.Elapsed.TotalSeconds }
		} catch { if ("$_" -notmatch 'context|navigat|Inspected') { throw } ; Start-Sleep -Milliseconds 50 }
	}
	throw "$what did not come in $seconds s"
}

$screen = '(document.querySelector("#term .xterm-rows")?.innerText ?? "").replace(/\u00a0/g, " ").trimEnd()'
$script:marker = 1000
# Type one command and wait for its answer: seconds, and the last line before the mark.
function Invoke-Guest($page, [string]$command, [int]$seconds = 300) {
	$script:marker++
	$mark = "Z$($script:marker * 7)Z"
	$from = $clock.Elapsed.TotalSeconds
	foreach ($c in "echo; $command; echo Z`$(($($script:marker)*7))Z".ToCharArray()) {
		$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyDown'; key = "$c"; text = "$c" }
		$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyUp'; key = "$c" }
	}
	$typed = $clock.Elapsed.TotalSeconds
	$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyDown'; key = 'Enter'; code = 'Enter'; windowsVirtualKeyCode = 13; text = "`r" }
	$null = Send-Command $page 'Input.dispatchKeyEvent' @{ type = 'keyUp'; key = 'Enter'; code = 'Enter'; windowsVirtualKeyCode = 13 }
	$at = Wait-Until $page "$screen.includes('$mark')" $command $seconds
	$before = (Get-Value $page $screen) -split "`n" | ForEach-Object { $_.TrimEnd() } | Where-Object { $_ }
	$i = [array]::LastIndexOf([string[]]$before, $mark)
	@{ seconds = [Math]::Round($at - $typed, 2); typing = [Math]::Round($typed - $from, 2); output = $(if ($i -gt 0) { $before[$i - 1] } else { '' }) }
}

# A fixed loop in the browser: is the PC as fast at the end as at the start?
$loop = '(() => { const all = []; for (let k = 0; k < 5; k++) { const t = performance.now(); let x = 1; for (let i = 0; i < 1e8; i++) x = (x * 31 + i) | 0; all.push(performance.now() - t + x * 0); } return all.sort((a, b) => a - b)[2]; })()'

function Get-State($root) {
	$os = Get-CimInstance Win32_OperatingSystem
	$s = @{ freeMiB = [int]($os.FreePhysicalMemory / 1024); commitMiB = [int](($os.TotalVirtualMemorySize - $os.FreeVirtualMemory) / 1024); commitLimitMiB = [int]($os.TotalVirtualMemorySize / 1024) }
	$m = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory
	$s.pagesReadPerSecond = [int]$m.PagesInputPersec
	$b = Get-CimInstance Win32_Battery | Select-Object -First 1
	if ($b) { $s.battery = [int]$b.EstimatedChargeRemaining; $s.onMains = $b.BatteryStatus -ne 1 }
	if ($root) {
		$all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId
		$ids = @([uint32]$root)
		do { $n = $ids.Count; $ids += @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId) } until ($ids.Count -eq $n)
		$mine = @(Get-CimInstance Win32_PerfRawData_PerfProc_Process | Where-Object { $ids -contains $_.IDProcess })
		$s.browserMiB = [int](($mine | Measure-Object WorkingSetPrivate -Sum).Sum / 1MB)
		$s.browserCommitMiB = [int](($mine | Measure-Object PrivateBytes -Sum).Sum / 1MB)
	}
	$s
}

function Open-Page {
	$flags = @("--user-data-dir=`"$dir`"", '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check', '--disable-sync', '--window-size=1200,800')
	if ($Headless) { $flags += '--headless=new' }
	$port = Join-Path $dir 'DevToolsActivePort'
	Remove-Item $port -ErrorAction SilentlyContinue
	$process = Start-Process $browser ($flags + 'about:blank') -PassThru
	for ($i = 0; -not (Test-Path $port) -or @(Get-Content $port).Count -lt 2; $i++) { if ($i -gt 600) { throw 'the browser did not start' } ; Start-Sleep -Milliseconds 100 }
	$n = @(Get-Content $port)[0]
	$target = (Invoke-RestMethod "http://127.0.0.1:$n/json/list") | Where-Object type -EQ 'page' | Select-Object -First 1
	$ws = New-Object Net.WebSockets.ClientWebSocket
	$ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl, $none).Wait()
	$page = @{ ws = $ws; id = 0; buffer = New-Object byte[] 262144; process = $process }
	Start-Sleep -Seconds 3
	$page
}

function Close-Page($page) {
	try { $null = Send-Command $page 'Browser.close' } catch { }
	if (-not $page.process.WaitForExit(30000)) { $page.process.Kill() }
	Start-Sleep -Seconds 2
}

$ready = "document.body.dataset.view === 'machine' && /[`$#] ?`$/.test($screen)"
function Invoke-Visit([bool]$first) {
	$page = Open-Page
	try {
		$v = @{ loopMs = [int](Get-Value $page $loop); before = Get-State $page.process.Id }
		$from = $clock.Elapsed.TotalSeconds
		$null = Send-Command $page 'Page.navigate' @{ url = $Url }
		if ($first) {
			$at = Wait-Until $page "document.body.dataset.view === 'front' && document.querySelector('#start').getClientRects().length" 'the start button' 180
			$v.button = [Math]::Round($at - $from, 2)
			$from = $clock.Elapsed.TotalSeconds
			$null = Get-Value $page "document.querySelector('#start').click()"
		}
		Write-Host '  wait for Linux ...'
		$v.prompt = [Math]::Round((Wait-Until $page $ready 'the prompt' 900) - $from, 2)
		$answer = Invoke-Guest $page 'uname -srm'
		$v.answer = [Math]::Round($clock.Elapsed.TotalSeconds - $from - $answer.typing, 2)
		if ($answer.output -notmatch 'Linux') { throw "a false answer: $($answer.output)" }
		$v.atPrompt = Get-State $page.process.Id
		$v.jobs = @{}
		$jobs = [ordered]@{
			'shell loop' = 'i=0; while [ $i -lt 100000 ]; do i=$((i+1)); done; echo $i'
			'python3' = 'python3 -c "import json; print(json.dumps(sum(x * x for x in range(200000))))"'
			'write 20 MB' = 'dd if=/dev/zero of=big bs=1M count=20 conv=fsync 2>/dev/null; stat -c %s big; rm big'
		}
		$right = @{ 'shell loop' = '100000'; 'python3' = '2666646666700000'; 'write 20 MB' = '20971520' }
		foreach ($name in $jobs.Keys) {
			Write-Host "  $name ..."
			$r = Invoke-Guest $page $jobs[$name] 600
			$v.jobs[$name] = @{ seconds = $r.seconds; good = $r.output -eq $right[$name] }
		}
		$v.atEnd = Get-State $page.process.Id
		$v.visible = Get-Value $page 'document.visibilityState'
		$v.loopMsAtEnd = [int](Get-Value $page $loop)
		if ($first) { Start-Sleep -Seconds 45 }
		$v
	} finally { Close-Page $page }
}

$browser = Find-Browser
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$pc = Get-CimInstance Win32_ComputerSystem
$os = Get-CimInstance Win32_OperatingSystem
$disk = try { Get-PhysicalDisk | Select-Object -First 1 } catch { $null }
$result = [ordered]@{
	schema = 1; url = $Url; started = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd HH:mm'); headless = [bool]$Headless
	cpu = $cpu.Name.Trim(); cores = $cpu.NumberOfCores; threads = $cpu.NumberOfLogicalProcessors; memoryMiB = [int]($pc.TotalPhysicalMemory / 1MB)
	disk = "$($disk.MediaType) $($disk.BusType)"; windows = "$($os.Caption) $($os.BuildNumber)"; browser = "$([IO.Path]::GetFileNameWithoutExtension($browser)) $((Get-Item $browser).VersionInfo.ProductVersion)"
	loadBefore = [int](1..5 | ForEach-Object { Start-Sleep -Seconds 1; (Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime } | Sort-Object)[2]
	rounds = @(); warnings = @()
}
try {
	for ($i = 1; $i -le $Rounds; $i++) {
		$null = New-Item -ItemType Directory -Force $dir
		Write-Host "Round $i, first visit. Please do not use the PC until this program ends."
		$round = @{ first = Invoke-Visit $true }
		Write-Host "Round $i, second visit."
		$round.second = Invoke-Visit $false
		$result.rounds += $round
		Remove-Item -Recurse -Force $dir
	}
} catch { $result.error = "$_".Split("`n")[0]; Write-Host "FAULT: $($result.error)" }
finally { if (Test-Path $dir) { Start-Sleep -Seconds 2; Remove-Item -Recurse -Force $dir -ErrorAction SilentlyContinue } }

$visits = @($result.rounds | ForEach-Object { $_.first; $_.second })
if ($result.loadBefore -gt 20) { $result.warnings += "other programs used $($result.loadBefore)% of the CPU before the test" }
foreach ($v in $visits) {
	if ($v.loopMsAtEnd -gt 1.2 * $v.loopMs) { $result.warnings += "the PC became slower during a visit: $($v.loopMs) to $($v.loopMsAtEnd) ms (heat, battery or another program)" }
	if ($v.visible -ne 'visible') { $result.warnings += 'the window was hidden' }
	if ($v.before.onMains -ne $v.atEnd.onMains) { $result.warnings += 'the power cable was moved during a visit' }
	foreach ($name in $v.jobs.Keys) { if (-not $v.jobs[$name].good) { $result.warnings += "false output of the job $name" } }
}
$file = Join-Path $PSScriptRoot 'bunix-laptop.json'
$result | ConvertTo-Json -Depth 8 | Set-Content -Encoding UTF8 $file
"`n$($result.cpu), $($result.memoryMiB) MiB, disk $($result.disk), $($result.windows), $($result.browser)"
foreach ($r in $result.rounds) {
	foreach ($k in 'first', 'second') {
		$v = $r[$k]
		"$k visit: $($v.answer) s to the first answer; $(($v.jobs.Keys | Sort-Object | ForEach-Object { "$_ $($v.jobs[$_].seconds) s" }) -join ', '); browser $($v.atEnd.browserMiB) MiB, free memory $($v.before.freeMiB) -> $($v.atEnd.freeMiB) MiB"
	}
}
$result.warnings | ForEach-Object { "WARNING: $_" }
"`nThe numbers are in the file bunix-laptop.json beside this program. Nothing was sent."
