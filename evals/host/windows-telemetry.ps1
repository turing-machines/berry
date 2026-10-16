param([Parameter(Mandatory=$true)][string]$Directory)
$ErrorActionPreference = 'Stop'
$policyPath = Join-Path $PSScriptRoot 'limits.json'
$limits = Get-Content -Raw -LiteralPath $policyPath | ConvertFrom-Json
[IO.Directory]::CreateDirectory($Directory) | Out-Null
$lock = [IO.File]::Open((Join-Path $Directory 'collector.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
$utf8 = New-Object Text.UTF8Encoding($false)
$session = [Guid]::NewGuid().ToString('N')
$implementation=(Get-FileHash -LiteralPath $PSCommandPath -Algorithm SHA256).Hash.ToLowerInvariant()
$widgetHeartbeat = Join-Path (Split-Path $Directory -Parent) 'temperature-widget\heartbeat.json'
# The bytes reach the disk before a replace publishes the name: a host crash
# otherwise keeps the file's size and loses its contents.
function Write-Durable($path, $text) {
    $stream=[IO.File]::Open($path, 'Create', 'Write', 'None')
    try {$bytes=$utf8.GetBytes($text); $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true)} finally {$stream.Dispose()}
}
function FreshWidget($now) {
    try {
        $lease = Get-Content -Raw -LiteralPath $widgetHeartbeat | ConvertFrom-Json
        $age = $now.ToUnixTimeMilliseconds() - [long]$lease.unixMs
        if ($age -lt 0 -or $age -gt $limits.lifecycle.heartbeatSeconds*1000) { return $false }
        $owner = Get-Process -Id ([int]$lease.pid) -ErrorAction Stop
        $started = ([DateTimeOffset]$owner.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()
        return [Math]::Abs($started - [long]$lease.startedUnixMs) -lt 10
    } catch { return $false }
}
function WriteDiagnostics {
    param($Queue, $State, $Directory, $session, $policyPath)
    $ErrorActionPreference='Stop'
    $utf8=New-Object Text.UTF8Encoding($false)
    $stream=$null; $previous=@{}; $previousTime=$null
    $nextRetention=[DateTime]::MinValue
    $limits=Get-Content -Raw -LiteralPath $policyPath | ConvertFrom-Json
    function Retain($hostState) {
        if ([DateTime]::UtcNow -lt $script:nextRetention) { return }
        $script:nextRetention = [DateTime]::UtcNow.AddSeconds($limits.journal.retentionSeconds)
        $files = @(Get-ChildItem -LiteralPath $Directory -File | Where-Object { $_.Name -like 'windows-*.jsonl' -or $_.Name -like 'events-*.jsonl' } | Sort-Object LastWriteTimeUtc)
        $total = ($files | Measure-Object -Property Length -Sum).Sum
        foreach ($file in $files) {
            if ($script:stream -and $file.FullName -eq $script:stream.Name) { continue }
            if ($hostState -and $file.Name -like ('events-' + $hostState.session + '*.jsonl')) { continue }
            if ($total -le ($limits.journal.directoryBytes-$limits.journal.reserveBytes) -and $file.LastWriteTimeUtc -ge [DateTime]::UtcNow.AddDays(-$limits.journal.days)) { continue }
            try { Remove-Item -LiteralPath $file.FullName -ErrorAction Stop; $total -= $file.Length } catch {}
        }
    }
    function Rotate {
        if ($script:stream) { $script:stream.Dispose() }
        # Both owners retain bounded journals and protect the active files.
        $path = Join-Path $Directory ('windows-' + [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ') + '-' + $session + '.jsonl')
        $script:stream = [IO.File]::Open($path, 'CreateNew', 'Write', 'Read')
    }

    try {
        foreach($row in $Queue.GetConsumingEnumerable()) {
            try {
                try { $limits=Get-Content -Raw -LiteralPath $policyPath | ConvertFrom-Json } catch {}
                if($row.type -eq 'sample' -and $row.hostSession) {
                    $now=[DateTimeOffset]::UtcNow
                    try { $row.cpuPercent=(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -OperationTimeoutSec ([Math]::Ceiling($limits.lifecycle.sampleSeconds))).PercentProcessorTime }
                    catch { $row.errors += 'CPU load: '+$_.Exception.Message }
                    $current=@{}
                    $top=foreach($p in Get-Process) {
                        try {
                            $key=[string]$p.Id+':'+$p.StartTime.ToUniversalTime().Ticks
                            $seconds=$p.TotalProcessorTime.TotalSeconds; $current[$key]=$seconds
                            if($previousTime -and $previous.ContainsKey($key)) {
                                $delta=$seconds-$previous[$key]
                                if($delta -gt 0) { @{pid=$p.Id;name=$p.ProcessName;cpuCores=$delta/($now-$previousTime).TotalSeconds;workingSetBytes=$p.WorkingSet64} }
                            }
                        } catch {}
                    }
                    $row.topWindowsProcesses=@($top|Sort-Object -Property @{Expression={[double]$_.cpuCores}} -Descending|Select-Object -First $limits.journal.topProcesses)
                    $row.processesObservedAt=$now.ToString('o')
                    $previous=$current; $previousTime=$now
                }
                $bytes=$utf8.GetBytes(($row|ConvertTo-Json -Depth 12 -Compress)+"`n")
                if(-not $script:stream -or $script:stream.Length+$bytes.Length -gt $limits.journal.fileBytes){Rotate}
                $script:stream.Write($bytes,0,$bytes.Length); $script:stream.Flush($true)
                Retain $row.host
                $State.error=$null
            } catch { $State.error=$_.Exception.Message }
        }
    } finally { if($script:stream){$script:stream.Dispose()} }
}
function Record($value) {
    if($writing -and $writing.IsCompleted){$diagnosticState.error='Diagnostic worker stopped: '+($writer.Streams.Error|Out-String)}
    if($value.type -eq 'sample') {
        # Diagnostics are observations of a different clock, never a freshness
        # authority. Publish the original sensor timestamp before handing off.
        $value.implementation=$implementation
        $value.diagnostics=@{dropped=$diagnosticState.dropped;error=$diagnosticState.error}
        if($value.hostSession) {
            $guard=Join-Path $Directory 'guard.txt'
            $culture=[Globalization.CultureInfo]::InvariantCulture
            $cpu=if($value.cpuTemperatureValid){([double]$value.cpuC).ToString($culture)}else{'0'}
            $gpu=if($null -ne $value.gpuLenovoC){([double]$value.gpuLenovoC).ToString($culture)}else{'0'}
            Write-Durable ($guard+'.tmp') ([string]$value.unixMs+' '+$cpu+' '+$gpu+' '+$value.hostSession)
            if([IO.File]::Exists($guard)){[IO.File]::Replace($guard+'.tmp',$guard,$guard+'.bak')}else{[IO.File]::Move($guard+'.tmp',$guard)}
        }
        $latest=Join-Path $Directory 'latest.json'
        Write-Durable ($latest+'.tmp') ($value|ConvertTo-Json -Depth 12 -Compress)
        if([IO.File]::Exists($latest)){[IO.File]::Replace($latest+'.tmp',$latest,$latest+'.bak')}else{[IO.File]::Move($latest+'.tmp',$latest)}
    }
    # Bounded, non-blocking handoff. Diagnostic loss is explicit; no copied old
    # temperature is republished with a new timestamp when IO is delayed.
    if(-not $queue.TryAdd($value)) {
        $discard=$null
        if($queue.TryTake([ref]$discard)){$diagnosticState.dropped++}
        if(-not $queue.TryAdd($value)){$diagnosticState.dropped++}
    }
}
$queue=New-Object 'Collections.Concurrent.BlockingCollection[object]' ([int]$limits.journal.pendingSamples)
$diagnosticState=[hashtable]::Synchronized(@{dropped=0;error=$null})
$writer=[PowerShell]::Create()
$null=$writer.AddScript(${function:WriteDiagnostics}.ToString()).AddArgument($queue).AddArgument($diagnosticState).AddArgument($Directory).AddArgument($session).AddArgument($policyPath)
$writing=$writer.BeginInvoke()
try {
    $other = $null; $sensorError = $null
    try { $other = Get-CimInstance -Namespace root/wmi -ClassName LENOVO_OTHER_METHOD -OperationTimeoutSec ([Math]::Ceiling($limits.lifecycle.sampleSeconds)) }
    catch { $sensorError = $_.Exception.Message }
    Record @{type='start'; time=[DateTimeOffset]::UtcNow.ToString('o'); session=$session; intervalSeconds=$limits.lifecycle.sampleSeconds; retentionDays=$limits.journal.days; directoryLimitBytes=$limits.journal.directoryBytes; fileLimitBytes=$limits.journal.fileBytes; source='Lenovo LENOVO_OTHER_METHOD.GetFeatureValue'; packagePowerAvailable=$false; throttleReasonAvailable=$false}
    while ($true) {
        try { $limits = Get-Content -Raw -LiteralPath $policyPath | ConvertFrom-Json } catch { $diagnosticState.error=$_.Exception.Message }
        $clock = [Diagnostics.Stopwatch]::StartNew()
        $now = [DateTimeOffset]::UtcNow
        $hostState = $null
        try {
            $candidate = Get-Content -Raw -LiteralPath (Join-Path $Directory 'host.json') | ConvertFrom-Json
            $age = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$candidate.unixMs
            if (-not $candidate.stopped -and $age -ge 0 -and $age -le $limits.lifecycle.heartbeatSeconds*1000) { $hostState = $candidate }
        } catch {}
        $widgetOpen = FreshWidget $now
        if (-not $hostState -and -not $widgetOpen) { break }
        $row = @{type='sample';time=$now.ToString('o');unixMs=$now.ToUnixTimeMilliseconds();session=$session;hostSession=$hostState.session;host=$hostState;widgetOpen=$widgetOpen;cpuC=$null;gpuLenovoC=$null;cpuFanRpm=$null;gpuFanRpm=$null;errors=@();rawLenovo=@{}}
        if(-not $other) {
            try { $other=Get-CimInstance -Namespace root/wmi -ClassName LENOVO_OTHER_METHOD -OperationTimeoutSec ([Math]::Ceiling($limits.lifecycle.sampleSeconds)) }
            catch { $sensorError=$_.Exception.Message }
        }
        if ($other) {
            foreach ($sensor in @(@{name='cpuC';id=0x05040000},@{name='gpuLenovoC';id=0x05050000},@{name='cpuFanRpm';id=0x04030001},@{name='gpuFanRpm';id=0x04030002})) {
                try {
                    $r = Invoke-CimMethod -InputObject $other -MethodName GetFeatureValue -Arguments @{IDs=[uint32]$sensor.id} -OperationTimeoutSec ([Math]::Ceiling($limits.lifecycle.sampleSeconds))
                    $row.rawLenovo[$sensor.name] = @{value=$r.value;returnValue=$r.ReturnValue}
                    $n = [double]$r.value
                    $valid = if ($sensor.name.EndsWith('C')) { $n -ge $limits.temperature.minimumC -and $n -le $limits.temperature.maximumC } else { $n -ge 0 -and $n -le $limits.journal.maximumFanRpm }
                    if ($r.ReturnValue -and $null -ne $r.value -and $valid) { $row[$sensor.name] = $n }
                } catch { $row.errors += $sensor.name + ': ' + $_.Exception.Message }
            }
        } else { $row.errors += 'CPU sensor unavailable: ' + $sensorError }
        $row.cpuTemperatureValid = $null -ne $row.cpuC
        $row.collectionMs = $clock.ElapsedMilliseconds
        Record $row
        $remaining = $limits.lifecycle.sampleSeconds*1000 - $clock.ElapsedMilliseconds
        if ($remaining -gt 0) { Start-Sleep -Milliseconds $remaining }
    }
    Record @{type='stop';time=[DateTimeOffset]::UtcNow.ToString('o');session=$session;reason='host-and-widget-sessions-ended-or-heartbeats-lost'}
} catch {
    Record @{type='error';time=[DateTimeOffset]::UtcNow.ToString('o');session=$session;error=$_.Exception.ToString()}
    throw
} finally {
    $queue.CompleteAdding()
    if($writing.AsyncWaitHandle.WaitOne([int]($limits.lifecycle.commandSeconds*1000))) {
        $writer.EndInvoke($writing); $writer.Dispose(); $queue.Dispose()
    } else {
        # Do not hold the sensor owner alive indefinitely behind blocked IO.
        [Console]::Error.WriteLine('Diagnostic journal did not drain before collector shutdown')
        $null=$writer.BeginStop($null,$null)
    }
    $lock.Dispose()
}
