# SPDX-License-Identifier: 0BSD
# Serve the site beside this file on this PC. Windows has all that it needs:
#
#   powershell -ExecutionPolicy Bypass -File serve.ps1 [PORT]
#
# Then open http://localhost:8080/ in Chrome or Edge. Only this PC can reach
# it, and it needs no administrator.
param([int]$Port = 8080)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot 'site'
if (-not (Test-Path (Join-Path $root 'site.json'))) { throw "serve: $root has no site.json" }

$handler = {
    param($c, $root)
    $types = @{ '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json'
        '.webmanifest' = 'application/manifest+json'; '.wasm' = 'application/wasm'; '.svg' = 'image/svg+xml'; '.png' = 'image/png' }
    $q = $c.Request; $a = $c.Response; $f = $null
    try {
        $path = $q.Url.AbsolutePath
        if ($path.EndsWith('/')) { $path += 'index.html' }
        $file = $root
        foreach ($p in $path.Split('/')) {
            if ($p -eq '') { continue }
            if ($p -notmatch '^[A-Za-z0-9_][A-Za-z0-9._-]*$') { $file = $null; break }
            $file = [IO.Path]::Combine($file, $p)
        }
        if (-not $file -or -not [IO.File]::Exists($file)) { $a.StatusCode = 404; return }
        $f = New-Object IO.FileStream($file, 'Open', 'Read', 'Read')
        $size = $f.Length; $first = [long]0; $last = $size - 1
        if ($q.Headers['Range'] -match '^bytes=(\d+)-(\d*)$' -and [long]$Matches[1] -lt $size) {
            $first = [long]$Matches[1]
            if ($Matches[2]) { $last = [Math]::Min([long]$Matches[2], $last) }
            $a.StatusCode = 206
            $a.Headers['Content-Range'] = "bytes $first-$last/$size"
        }
        $type = $types[[IO.Path]::GetExtension($file)]
        $a.ContentType = if ($type) { $type } else { 'application/octet-stream' }
        $a.Headers['Accept-Ranges'] = 'bytes'
        $a.Headers['Cache-Control'] = if ($path -match '^/[a-z]/[0-9a-f]+/') { 'public, max-age=31536000, immutable' } else { 'no-cache' }
        $a.Headers['Cross-Origin-Opener-Policy'] = 'same-origin'
        $a.Headers['Cross-Origin-Embedder-Policy'] = 'require-corp'
        $a.Headers['Cross-Origin-Resource-Policy'] = 'same-origin'
        $left = $last - $first + 1
        $a.ContentLength64 = $left
        if ($q.HttpMethod -eq 'HEAD') { return }
        [void]$f.Seek($first, 'Begin')
        $b = New-Object byte[] 262144
        while ($left -gt 0) {
            $n = $f.Read($b, 0, [int][Math]::Min($left, $b.Length))
            if ($n -le 0) { break }
            $a.OutputStream.Write($b, 0, $n)
            $left -= $n
        }
    } catch {
        # The browser closed the connection: nothing to do.
    } finally {
        if ($f) { $f.Dispose() }
        try { $a.Close() } catch { }
    }
}

$server = New-Object Net.HttpListener
$server.Prefixes.Add("http://localhost:$Port/")
$server.Start()
$pool = [RunspaceFactory]::CreateRunspacePool(1, 12)
$pool.Open()
Write-Host "Open http://localhost:$Port/ in Chrome or Edge. Ctrl-C stops the server."
try {
    while ($server.IsListening) {
        # A wait in short steps, so that Ctrl-C works.
        $next = $server.GetContextAsync()
        while (-not $next.AsyncWaitHandle.WaitOne(300)) { }
        $w = [PowerShell]::Create()
        $w.RunspacePool = $pool
        [void]$w.AddScript($handler).AddArgument($next.Result).AddArgument($root).BeginInvoke()
    }
} finally {
    $server.Stop()
    $pool.Close()
}
