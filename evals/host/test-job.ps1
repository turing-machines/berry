param([Parameter(Mandatory=$true)][string]$Job,[Parameter(Mandatory=$true)][string]$Policy,[Parameter(Mandatory=$true)][string]$Output)
$ErrorActionPreference='Stop'
$root=Join-Path $env:TEMP ('berry-sensor-job-test-'+[Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($root)|Out-Null
$utf8=New-Object Text.UTF8Encoding($false)
$results=@();$active=$null
function Quote($text){return "'"+$text.Replace("'","''")+"'"}
function Receipt($dir,$stamp,$gpu=60) {
 $target=Join-Path $dir 'guard.txt'
 [IO.File]::WriteAllText($target+'.new',([string]$stamp+' 60 '+$gpu+' test-session'),$utf8)
 if(Test-Path $target){[IO.File]::Replace($target+'.new',$target,$target+'.bak')}else{[IO.File]::Move($target+'.new',$target)}
}
try {
 foreach($name in @('short-gap','permanent-loss','stale-admission','cancel','deadline','gpu')) {
  $dir=Join-Path $root $name;[IO.Directory]::CreateDirectory($dir)|Out-Null
  $started=Join-Path $dir 'started';$release=Join-Path $dir 'release'
  $body='[IO.File]::AppendAllText('+(Quote $started)+',[string]$PID+"`n");while(-not [IO.File]::Exists('+(Quote $release)+')){Start-Sleep -Milliseconds 100}'
  $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($body))
  $command='"'+$PSHOME+'\powershell.exe" -NoProfile -NonInteractive -EncodedCommand '+$encoded
  $timeout=if($name -eq 'deadline'){2500}else{45000}
  $argsText=@([string]$timeout,$dir,$command,$dir,'test-session')|ForEach-Object {Quote $_}
  $entry='[Reflection.Assembly]::LoadFrom('+(Quote $Job)+')|Out-Null;[HostPolicy]::SourcePath='+(Quote $Policy)+';exit [EvaluationJob]::Main([string[]]@('+($argsText -join ',')+'))'
  $info=New-Object Diagnostics.ProcessStartInfo
  $info.FileName=Join-Path $PSHOME 'powershell.exe'
  $info.Arguments='-NoProfile -NonInteractive -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($entry))
  $info.UseShellExecute=$false;$info.CreateNoWindow=$true
  $info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
  $stamp=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  Receipt $dir ($stamp-$(if($name -eq 'stale-admission'){7000}else{0}))
  $active=[Diagnostics.Process]::Start($info)
  $stdout=$active.StandardOutput.ReadToEndAsync();$stderr=$active.StandardError.ReadToEndAsync()
  $clock=[Diagnostics.Stopwatch]::StartNew();$phase='starting';$gapAt=$null;$freshAt=$null;$pidBefore=$null;$recovered=$false
  while(-not $active.HasExited) {
   $now=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
   if($name -eq 'stale-admission') {} elseif($phase -eq 'starting') {
    Receipt $dir $now
    if(Test-Path $started){
     $pidBefore=[int](Get-Content -Raw $started).Trim();$phase='running';$gapAt=$clock.Elapsed.TotalSeconds
     if($name -eq 'cancel'){$active.StandardInput.Close()}
    }
   } elseif($name -eq 'short-gap' -and $phase -eq 'running') {
    if($clock.Elapsed.TotalSeconds-$gapAt -ge 8) {
     Receipt $dir $now
     if(-not $freshAt){$freshAt=$clock.Elapsed.TotalSeconds}
     if($clock.Elapsed.TotalSeconds-$freshAt -ge 1) {
      if(-not (Get-Process -Id $pidBefore -ErrorAction SilentlyContinue)){throw 'Original child did not survive telemetry recovery'}
      $recovered=$true;[IO.File]::WriteAllText($release,'done');$phase='released'
     }
    }
   } elseif($name -eq 'gpu') {Receipt $dir $now 78}
   elseif($name -notin @('permanent-loss','cancel')) {Receipt $dir $now}
   if($clock.Elapsed.TotalSeconds -gt 48){throw ('Bounded test exceeded deadline: '+$name)}
   Start-Sleep -Milliseconds 100
  }
  $active.WaitForExit();$code=$active.ExitCode;$errorText=$stderr.Result
  $expected=switch($name){'short-gap'{0};'cancel'{125};'deadline'{124};default{126}}
  if($code -ne $expected){throw ($name+' returned '+$code+': '+$errorText+' '+$stdout.Result)}
  if($name -eq 'stale-admission') {
   if(Test-Path $started){throw 'Stale admission dispatched a child'}
  } else {
   if(-not $pidBefore -or @(Get-Content $started).Count -ne 1){throw ('Original operation replayed or did not start: '+$name)}
   if(Get-Process -Id $pidBefore -ErrorAction SilentlyContinue){throw ('Original child escaped lifetime owner: '+$name)}
  }
  if($name -eq 'short-gap' -and (-not $recovered -or $errorText -notlike '*sensor-recovering*' -or $errorText -notlike '*observation-recovered*')){throw ('Recovery was not observed: '+$errorText)}
  if($name -eq 'permanent-loss' -and ($clock.Elapsed.TotalSeconds-$gapAt -lt 29 -or $errorText -notlike '*temperature-unavailable*')){throw ('Permanent loss was not bounded correctly: '+$errorText)}
  $results+=@{name=$name;code=$code;seconds=$clock.Elapsed.TotalSeconds;originalPid=$pidBefore;stderr=$errorText;passed=$true}
  $active.Dispose();$active=$null
 }
 @{cases=$results;jobSha256=(Get-FileHash $Job -Algorithm SHA256).Hash.ToLowerInvariant();policySha256=(Get-FileHash $Policy -Algorithm SHA256).Hash.ToLowerInvariant()}|ConvertTo-Json -Depth 6|Set-Content -LiteralPath $Output -Encoding UTF8
} finally {
 if($active -and -not $active.HasExited){$active.StandardInput.Close();$null=$active.WaitForExit(5000)}
 if($active){$active.Dispose()}
 Remove-Item -LiteralPath $root -Recurse -Force
}
