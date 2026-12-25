# SPDX-License-Identifier: 0BSD
# Log in to a bunix from a Windows PC. `bunix-share ssh` in bunix prints the
# code. This installs nothing: it needs the ssh of Windows and PowerShell, which
# are there already, and it leaves no file behind.
#
#   irm https://bunix.ajam.dev/ssh.ps1 | iex
#   $env:BUNIX_RUN = 'COMMAND'; irm https://bunix.ajam.dev/ssh.ps1 | iex      one command in bunix
#
# $env:BUNIX_CODE gives the code to a script. The code holds the key of the login
# and the key of the server, so ssh asks nothing, and the relay in between sees
# only the bytes of ssh.

& {
    $ErrorActionPreference = 'Stop'
    Set-StrictMode -Off

    # The road to bunix: one WebSocket to the relay (podcrates, docs/wire.md, section 4),
    # joined to one connection of ssh on the loopback address. It is no
    # ProxyCommand: the ssh of Windows gives that one pipe for both ways, and a
    # read of it that waits stops each write.
    $road = {
        param($Socket, $Listener, $Bridge)
        $ErrorActionPreference = 'Stop'
        $none = [Threading.CancellationToken]::None
        $client = $Listener.AcceptTcpClient(); $Listener.Stop(); $client.NoDelay = $true
        $net = $client.GetStream()
        $net.WriteTimeout = 300000
        $down = New-Object byte[] 65536; $up = New-Object byte[] 32768
        $segment = New-Object ArraySegment[byte] -ArgumentList (, $down)
        try {
            # It never waits for a send alone: the relay ends a session that has 1 MiB waiting for us, and does not wait itself.
            $receive = $Socket.ReceiveAsync($segment, $none); $read = $net.ReadAsync($up, 0, $up.Length); $send = $null; $ended = $false
            while ($true) {
                # A read and a send never wait together: the next read starts when the send is over.
                $tasks = @($receive)
                if ($null -ne $read) { $tasks += $read }
                elseif ($null -ne $send) { $tasks += $send }
                if ([Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]$tasks, 300000) -lt 0) { throw 'The connection stopped making progress.' }
                if ($null -ne $send -and $send.IsCompleted) {
                    $null = $send.GetAwaiter().GetResult(); $send = $null
                    if (-not $ended) { $read = $net.ReadAsync($up, 0, $up.Length) }
                }
                if ($receive.IsCompleted) {
                    $r = $receive.GetAwaiter().GetResult()
                    if ($r.MessageType -eq 'Close') {
                        if ([int]$r.CloseStatus -ne 1000) { throw 'The relay ended the connection with an error.' }
                        break
                    }
                    if ($r.MessageType -eq 'Binary') { $net.Write($down, 0, $r.Count) }
                    $receive = $Socket.ReceiveAsync($segment, $none)
                }
                if ($null -ne $read -and $read.IsCompleted) {
                    $n = $read.GetAwaiter().GetResult(); $read = $null
                    if ($n -gt 0) { $send = $Socket.SendAsync((New-Object ArraySegment[byte] -ArgumentList $up, 0, $n), 'Binary', $true, $none) }
                    else { $ended = $true; $send = $Socket.CloseOutputAsync('NormalClosure', '', $none) }
                }
            }
        } catch {
            $Bridge.Failed = $true
            $Socket.Abort()
            $client.Client.LingerState = New-Object Net.Sockets.LingerOption $true, 0
        } finally { $client.Close() }
    }

    function Join-Bytes([object[]]$Parts) { $all = New-Object IO.MemoryStream; foreach ($p in $Parts) { $b = [byte[]]$p; $all.Write($b, 0, $b.Length) }; , $all.ToArray() }
    function Get-Number([int]$N) { , [byte[]]@((($N -shr 24) -band 255), (($N -shr 16) -band 255), (($N -shr 8) -band 255), ($N -band 255)) }
    # A string of the key format of ssh: its length, then its bytes.
    function Get-Field($Value) { $b = if ($Value -is [string]) { [Text.Encoding]::ASCII.GetBytes($Value) } else { [byte[]]$Value }; , (Join-Bytes @((Get-Number $b.Length), $b)) }
    function Get-Hex([byte[]]$Bytes) { -join ($Bytes | ForEach-Object { $_.ToString('x2') }) }

    function Test-RelayReady($Socket) {
        $word = New-Object byte[] 4096
        $used = 0
        $limit = New-Object Threading.CancellationTokenSource
        try {
            $limit.CancelAfter(20000)
            do {
                if ($used -ge $word.Length) { return $false }
                $part = New-Object ArraySegment[byte] -ArgumentList $word, $used, ($word.Length - $used)
                $r = $Socket.ReceiveAsync($part, $limit.Token).GetAwaiter().GetResult()
                if ($r.MessageType -ne 'Text') { return $false }
                $used += $r.Count
            } until ($r.EndOfMessage)
            $hello = ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($word, 0, $used)) -ErrorAction Stop
            return ($hello -is [PSCustomObject] -and $hello.type -is [string] -and $hello.type -ceq 'ready')
        } finally { $limit.Dispose() }
    }

    $sftp = $env:BUNIX_SFTP -eq '1'
    $tool = if ($sftp) { 'sftp.exe' } else { 'ssh.exe' }
    $program = Join-Path $env:SystemRoot "System32\OpenSSH\$tool"
    if (-not (Test-Path $program)) { $program = (Get-Command $tool -ErrorAction SilentlyContinue).Source }
    if (-not $program) { Write-Host "This PC needs $tool. Open Settings, search for 'Optional features', and add 'OpenSSH Client'."; $global:LASTEXITCODE = 65; return }
    $code = $env:BUNIX_CODE
    if (-not $code) {
        $typed = Read-Host 'Paste the code from bunix, then Enter' -AsSecureString
        $code = (New-Object Net.NetworkCredential '', $typed).Password
    }
    $word = ($code -replace '\s', '').Replace('-', '+').Replace('_', '/')
    $b = $null
    try { $b = [Convert]::FromBase64String($word + '=' * ((4 - $word.Length % 4) % 4)) } catch { }
    $sha = [Security.Cryptography.SHA256]::Create()
    if (-not $b -or $b.Length -lt 120 -or (Get-Hex $sha.ComputeHash($b, 0, $b.Length - 4)[0..3]) -ne (Get-Hex $b[($b.Length - 4)..($b.Length - 1)])) {
        Write-Host 'This is not a complete code. Copy all of it: it is one long word.'; $global:LASTEXITCODE = 65; return
    }
    if ($b[0] -ne 1) { Write-Host 'This code is of a newer bunix. Load the line again from the site.'; $global:LASTEXITCODE = 65; return }
    $server = $b[17..48]; $secret = $b[49..80]; $public = $b[81..112]
    # Token, relay and user. Each goes into a command line or into the head of a request.
    $at = 113; $end = $b.Length - 4
    $texts = foreach ($n in 1..3) { if ($at -lt $end -and $at + $b[$at] -lt $end) { [Text.Encoding]::ASCII.GetString($b, $at + 1, $b[$at]); $at += 1 + $b[$at] } }
    $token, $relay, $user = $texts
    if ($at -ne $end -or $token -notmatch '\A[A-Za-z0-9._~+/=-]{8,}\z' -or $relay -notmatch '\A[A-Za-z0-9][A-Za-z0-9.-]*(:\d+)?\z' -or $user -notmatch '\A[A-Za-z_][A-Za-z0-9_-]*\z') { Write-Host 'This code has wrong names.'; $global:LASTEXITCODE = 65; return }

    # The road first, so that a problem has plain words and no error of ssh.
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $none = [Threading.CancellationToken]::None
    $ws = New-Object Net.WebSockets.ClientWebSocket
    $ws.Options.SetRequestHeader('X-Relay-Token', $token)
    $ws.Options.KeepAliveInterval = [TimeSpan]::Zero
    $problem = 'The relay does not answer. Is there a network?'
    try {
        if (-not $ws.ConnectAsync([Uri]"wss://$relay/v1/connect/p-$(Get-Hex $b[1..16])", $none).Wait(20000)) { throw 'late' }
        $problem = 'bunix is not reachable now. Is its tab open?'
        if (Test-RelayReady $ws) { $problem = '' }
    } catch { if ($_.Exception.ToString() -match '403') { $problem = 'This code has ended. Make a new one in bunix: bunix-share ssh' } }
    if ($problem) { $ws.Dispose(); Write-Host $problem; $global:LASTEXITCODE = 69; return }

    $dir = Join-Path ([IO.Path]::GetTempPath()) "bunix-$([Guid]::NewGuid().ToString('N'))"
    $null = New-Item -ItemType Directory $dir -WhatIf:$false -Confirm:$false
    $listener = $null; $pump = $null
    try {
        # For this user alone, whatever the directory above says, and before a key is in it.
        $null = & (Join-Path $env:SystemRoot 'System32\icacls.exe') $dir /inheritance:r /grant:r "*$([Security.Principal.WindowsIdentity]::GetCurrent().User.Value):(OI)(CI)F"
        if ($LASTEXITCODE) { throw 'The temporary directory cannot be made private.' }
        $type = 'ssh-ed25519'; $kind = 'OPENSSH PRIVATE KEY'
        $blob = Join-Bytes @((Get-Field $type), (Get-Field $public))
        $inner = Join-Bytes @([Text.Encoding]::ASCII.GetBytes('bunxbunx'), $blob, (Get-Field (Join-Bytes @($secret, $public))), (Get-Field 'bunix'))
        $pad = (8 - $inner.Length % 8) % 8
        if ($pad) { $inner = Join-Bytes @($inner, [byte[]](1..$pad)) }
        $key = Join-Bytes @([Text.Encoding]::ASCII.GetBytes("openssh-key-v1`0"), (Get-Field 'none'), (Get-Field 'none'), (Get-Number 0), (Get-Number 1), (Get-Field $blob), (Get-Field $inner))
        $lines = [Convert]::ToBase64String($key) -replace '(.{70})', "`$1`n"
        [IO.File]::WriteAllText("$dir\key", "-----BEGIN $kind-----`n$($lines.TrimEnd())`n-----END $kind-----`n")
        [IO.File]::WriteAllText("$dir\known", "bunix $type $([Convert]::ToBase64String((Join-Bytes @((Get-Field $type), (Get-Field $server)))))`n")
        $listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Loopback), 0
        $listener.Start(1)
        $port = $listener.LocalEndpoint.Port
        $pump = [PowerShell]::Create()
        $bridge = [hashtable]::Synchronized(@{ Failed = $false })
        $null = $pump.AddScript($road.ToString()).AddArgument($ws).AddArgument($listener).AddArgument($bridge)
        $null = $pump.BeginInvoke()
        # The end of a link shows after 5 minutes; a silent one stays (the relay ends it after 3).
        $options = @('-F', 'none', '-o', "Port=$port", '-i', "$dir\key", '-o', 'IdentitiesOnly=yes', '-o', 'IdentityAgent=none',
            '-o', "UserKnownHostsFile=`"$dir\known`"", '-o', 'GlobalKnownHostsFile=none', '-o', 'HostKeyAlias=bunix', '-o', 'StrictHostKeyChecking=yes',
            '-o', 'BatchMode=yes', '-o', 'PreferredAuthentications=publickey', '-o', 'ConnectTimeout=30', '-o', 'LogLevel=ERROR', '-o', 'ServerAliveInterval=150', '-o', 'ServerAliveCountMax=2', "$user@127.0.0.1")
        if ($sftp) {
            # Keep at most four 32 KiB file requests outstanding in this session.
            $options = @('-R', '4', '-B', '32768') + $options
            if ($env:BUNIX_SFTP_BATCH) { $options = @('-b', $env:BUNIX_SFTP_BATCH) + $options }
        } elseif ($env:BUNIX_RUN) { $options += $env:BUNIX_RUN }
        # As a process of its own it has the console and the raw bytes: PowerShell would read its output as text.
        $start = New-Object Diagnostics.ProcessStartInfo $program, (($options | ForEach-Object { '"' + ("$_" -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' }) -join ' ')
        $start.UseShellExecute = $false
        $start.EnvironmentVariables.Remove('BUNIX_CODE')
        $run = [Diagnostics.Process]::Start($start)
        $run.WaitForExit()
        $global:LASTEXITCODE = $run.ExitCode
        if ($bridge.Failed -and $global:LASTEXITCODE -eq 0) { $global:LASTEXITCODE = 69 }
        $run.Dispose()
    } finally {
        $ws.Abort()
        if ($listener) { $listener.Stop() }
        if ($pump) { $pump.Stop(); $pump.Dispose() }
        $ws.Dispose()
        Remove-Item -Recurse -Force -LiteralPath $dir -WhatIf:$false -Confirm:$false
    }
}
