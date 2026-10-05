param(
  [ValidateSet('manual','langchain')][string]$Engine = 'manual',
  [string]$Hdc = 'D:\Harmony\IDE\DevEco Studio\sdk\default\openharmony\toolchains\hdc.exe',
  [string]$UiRoot = 'D:\Harmony\Project\StudyAgent'
)
$ErrorActionPreference = 'Stop'
$streamRepo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$streamDirectory = Join-Path $env:TEMP ('studyagent-stream-device-' + $Engine + '-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $streamDirectory | Out-Null
$streamServer = $null
$streamTest = $null
$streamRestarted = $false
$streamForwardCreated = $false
$streamLog = Join-Path $streamDirectory 'device.log'
function Start-StreamServer([bool]$InjectFailure) {
  $streamArguments = @('dist/scripts/acceptance/streaming/server.js', '--dir', $streamDirectory.Replace('\','/'), '--engine', $Engine)
  if ($InjectFailure) { $streamArguments += '--fail-summary' }
  $streamSuffix = if ($InjectFailure) { 'first' } else { 'restart' }
  return Start-Process -FilePath (Get-Command node).Source -ArgumentList $streamArguments -WorkingDirectory $streamRepo -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $streamDirectory ($streamSuffix + '.out')) -RedirectStandardError (Join-Path $streamDirectory ($streamSuffix + '.err'))
}
function Stop-StreamServer($Owned) {
  if ($null -eq $Owned -or $Owned.HasExited) { return }
  $streamIdentity = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $Owned.Id)
  if ($streamIdentity.CommandLine -notlike '*acceptance/streaming/server.js*' -or $streamIdentity.CommandLine -notlike ('*' + $streamDirectory.Replace('\','/') + '*')) { throw 'Owned acceptance server identity mismatch' }
  Stop-Process -Id $Owned.Id -Force
  $Owned.WaitForExit()
}
try {
  if (Get-NetTCPConnection -State Listen -LocalPort 3000 -ErrorAction SilentlyContinue) { throw 'Port 3000 is already in use; stop the prior acceptance server first' }
  $streamServer = Start-StreamServer $true
  $streamReady = $false
  for ($streamAttempt=0; $streamAttempt -lt 100; $streamAttempt++) {
    try { $null = Invoke-RestMethod http://127.0.0.1:3000/api/v1/chat; $streamReady=$true; break } catch {}
    Start-Sleep -Milliseconds 100
  }
  if (-not $streamReady) { throw 'Acceptance server failed to start' }
  if ((& $Hdc fport ls) -notmatch 'tcp:3000 tcp:3000') {
    & $Hdc rport tcp:3000 tcp:3000
    $streamForwardCreated = $true
  }
  & $Hdc install -r (Join-Path $UiRoot 'entry\build\default\outputs\ohosTest\entry-ohosTest-unsigned.hap')
  if ($LASTEXITCODE -ne 0) { throw 'Cannot install acceptance test HAP' }
  $streamTest = Start-Process -FilePath $Hdc -ArgumentList @('shell','aa','test','-b','com.example.studyagent','-m','entry_test','-s','unittest','OpenHarmonyTestRunner','-s','class','StreamingReal','-s','streamingReal','true','-s','streamingRestart','true','-s','timeout','120000','-w','180') -WindowStyle Hidden -PassThru -RedirectStandardOutput $streamLog -RedirectStandardError (Join-Path $streamDirectory 'device.err')
  $streamDeadline = [DateTime]::UtcNow.AddSeconds(180)
  while (-not $streamTest.HasExited -and [DateTime]::UtcNow -lt $streamDeadline) {
    if (-not $streamRestarted) {
      try {
        $streamSnapshot = Invoke-RestMethod http://127.0.0.1:3000/api/v1/chat
        $streamTask = $streamSnapshot.data.activeTask
        if ($streamTask -and $streamTask.previews.Count -gt 0 -and ($streamTask.savedMessages | Where-Object { $_.role -eq 'user' -and $_.content -eq '追问：服务重启检查 Runtime' })) {
          Stop-StreamServer $streamServer
          $streamServer = Start-StreamServer $false
          $streamRestarted = $true
        }
      } catch { if ($streamRestarted) { throw } }
    }
    Start-Sleep -Milliseconds 150
  }
  if (-not $streamTest.HasExited) { Stop-Process -Id $streamTest.Id -Force; throw 'Device harness exceeded 180 seconds' }
  $streamResult = Get-Content $streamLog -Raw
  Write-Output $streamResult
  Write-Output ('ARTIFACT_DIRECTORY=' + $streamDirectory)
  if (-not $streamRestarted -or $streamResult -notmatch 'Tests run: 2, Failure: 0, Error: 0, Pass: 2') { throw 'Device acceptance failed; inspect device.log' }
} finally {
  Stop-StreamServer $streamServer
  if ($streamForwardCreated) { & $Hdc fport rm tcp:3000 tcp:3000 }
}
