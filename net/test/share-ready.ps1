# SPDX-License-Identifier: 0BSD
# Run with Windows PowerShell 5.1 or PowerShell 7 from any directory.
$ErrorActionPreference = 'Stop'
$src = Join-Path $PSScriptRoot '..\share\ssh.ps1'
$errors = $null
$tokens = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($src, [ref]$tokens, [ref]$errors)
if ($errors) { throw $errors[0] }
$fn = $ast.Find({ param($n)
	$n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-RelayReady'
}, $true)
if (-not $fn) { throw 'Missing bounded relay greeting reader.' }
. ([ScriptBlock]::Create($fn.Extent.Text))

function New-Reply([string[]]$Parts) {
	$q = New-Object 'Collections.Generic.Queue[string]'
	foreach ($part in $Parts) { $q.Enqueue($part) }
	$s = [PSCustomObject]@{ Parts = $q }
	$s | Add-Member ScriptMethod ReceiveAsync {
		param($segment, $cancel)
		$cancel.ThrowIfCancellationRequested()
		$bytes = [Text.Encoding]::UTF8.GetBytes($this.Parts.Dequeue())
		if ($bytes.Length -gt $segment.Count) { throw 'Test fragment exceeds supplied buffer.' }
		[Array]::Copy($bytes, 0, $segment.Array, $segment.Offset, $bytes.Length)
		$r = [PSCustomObject]@{ Count = $bytes.Length; EndOfMessage = $this.Parts.Count -eq 0; MessageType = 'Text' }
		$promise = New-Object 'Threading.Tasks.TaskCompletionSource[object]'
		$promise.SetResult($r)
		return ,$promise.Task
	}
	return $s
}
if (-not (Test-RelayReady (New-Reply @('{"type":', '"ready"}')))) { throw 'A split ready message was refused.' }
if (Test-RelayReady (New-Reply @('{"type":"note","details":{"type":"ready"}}'))) { throw 'A nested ready value opened the session.' }
if (Test-RelayReady (New-Reply @((' ' * 4096), '{"type":"ready"}'))) { throw 'An oversized greeting opened the session.' }
'Three relay greeting cases passed.'
