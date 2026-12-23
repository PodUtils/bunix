# SPDX-License-Identifier: 0BSD
# status: when Windows started, and the programs that work now or belong to the
# harness. stop: end the programs of the harness, and no other program. A
# program that a remote shell started can live on when the shell ends.
param([ValidateSet('status', 'stop')][string]$Do = 'status')
$bench = [regex]::Escape((Resolve-Path "$PSScriptRoot\..").Path)
$work = if ($env:BENCH_WORK) { [regex]::Escape(($env:BENCH_WORK -replace '/', '\')) } else { 'no-work-directory' }
function Get-Ours {
	$all = @(Get-CimInstance Win32_Process)
	# A node program can have a relative name, and other people have a run.mjs
	# too. So these are ours: the parent of a winjob.exe of this work directory,
	# a program with the path of this directory, and series.mjs.
	$jobs = @($all | Where-Object { $_.Name -eq 'winjob.exe' -and $_.CommandLine -match $work })
	# PowerShell gives -and and -or the same rank, so each part has brackets.
	$all | Where-Object {
		($jobs.ProcessId -contains $_.ProcessId) -or
		(($_.Name -eq 'node.exe') -and (($jobs.ParentProcessId -contains $_.ProcessId) -or ($_.CommandLine -match "$bench|\sseries\.mjs\s"))) -or
		(($_.Name -eq 'msedge.exe') -and ($_.CommandLine -match $work))
	}
}
$ours = @(Get-Ours)
if ($Do -eq 'stop') {
	# First the programs that start others.
	foreach ($name in 'node.exe', 'winjob.exe', 'msedge.exe') { $ours | Where-Object Name -EQ $name | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -Confirm:$false -ErrorAction SilentlyContinue } }
	Start-Sleep -Seconds 2
	"stopped $($ours.Count); left: $(@(Get-Ours).Count)"
	return
}
"Windows started $((Get-CimInstance Win32_OperatingSystem).LastBootUpTime.ToUniversalTime().ToString('yyyy-MM-dd HH:mm:ss')) UTC"
"programs of the harness: $($ours.Count), of them browsers: $(@($ours | Where-Object Name -EQ 'msedge.exe').Count)"
$before = @{}
Get-CimInstance Win32_Process | ForEach-Object { $before[$_.ProcessId] = $_.KernelModeTime + $_.UserModeTime }
Start-Sleep -Seconds 3
Get-CimInstance Win32_Process | ForEach-Object {
	$cpu = if ($before.ContainsKey($_.ProcessId)) { ($_.KernelModeTime + $_.UserModeTime - $before[$_.ProcessId]) / 3e7 } else { 0 }
	$mine = $ours.ProcessId -contains $_.ProcessId
	if ($_.ProcessId -gt 4 -and $_.ProcessId -ne $PID -and ($cpu -gt 0.05 -or ($mine -and $_.Name -ne 'msedge.exe'))) {
		$line = "$($_.CommandLine)"
		"$(if ($mine) { 'ours ' } else { 'other' }) $($_.ProcessId) $($_.Name) CPU $([Math]::Round($cpu, 2)) since $($_.CreationDate.ToUniversalTime().ToString('HH:mm')) $($line.Substring([Math]::Max(0, $line.Length - 110)))"
	}
}
