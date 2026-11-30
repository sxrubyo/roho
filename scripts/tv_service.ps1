param(
  [Parameter(Position = 0)][string]$Action = 'status',
  [Alias('quiet')][switch]$q
)

$ErrorActionPreference = 'Stop'
$Port = 3210
$RootDir = Split-Path -Parent $PSScriptRoot
$EntryScript = Join-Path $RootDir 'src\remote_server.js'
$Url = "http://localhost:$Port"

$DataDir = if ($env:REMOTE_DATA_DIR) { $env:REMOTE_DATA_DIR } elseif ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'ControlTV' } else { Join-Path $HOME '.control-tv' }
$LogDir = Join-Path $DataDir 'logs'
$OutLog = Join-Path $LogDir 'roho.out.log'
$ErrLog = Join-Path $LogDir 'roho.err.log'

function Get-ListenerPids {
  $conns = Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue
  if (-not $conns) { return @() }
  return @($conns | Select-Object -ExpandProperty OwningProcess -Unique | Where-Object { $_ -gt 0 })
}

function Get-NodeExe {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) { return $cmd.Source }
  $fallback = Join-Path $env:ProgramFiles 'nodejs\node.exe'
  if (Test-Path $fallback) { return $fallback }
  throw 'No se encontro Node.js en el sistema.'
}

function Stop-RohoService {
  $stoppedAny = $false
  $pids = @(Get-ListenerPids)

  $strays = Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -match 'remote_server\.js' } |
    Select-Object -ExpandProperty ProcessId
  if ($strays) {
    $pids = @($pids + $strays | Select-Object -Unique)
  }

  foreach ($procId in $pids) {
    if ($procId -and $procId -gt 0) {
      & taskkill /PID $procId /T /F 2>$null | Out-Null
      $stoppedAny = $true
    }
  }

  if ($stoppedAny) {
    for ($i = 0; $i -lt 30; $i++) {
      if ((Get-ListenerPids).Count -eq 0) { break }
      Start-Sleep -Milliseconds 100
    }
    Write-Host 'Roho detenido.'
  } else {
    Write-Host 'Roho ya estaba detenido.'
  }
}

function Start-RohoService {
  param([bool]$Quiet = $false)

  $existing = @(Get-ListenerPids)
  if ($existing.Count -gt 0) {
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($existing[0])" -ErrorAction SilentlyContinue
    if ($proc -and $proc.CommandLine -and $proc.CommandLine -notlike "*$RootDir*" -and $proc.CommandLine -like '*bridge\webos*') {
      Stop-RohoService
    } else {
      Write-Host "Roho ya esta iniciado -> $Url (PID $($existing[0]))"
      if (-not $Quiet) { Start-Process $Url }
      return
    }
  }

  if (-not (Test-Path $EntryScript)) {
    Write-Host "No se encontro $EntryScript" -ForegroundColor Red
    exit 1
  }

  New-Item -ItemType Directory -Force -Path $LogDir | Out-Null
  $node = Get-NodeExe
  $cmdLine = "cmd.exe /c `"`"$node`" src/remote_server.js 1>`"$OutLog`" 2>`"$ErrLog`"`""
  $launched = $false
  try {
    $startup = New-CimInstance -ClassName Win32_ProcessStartup -Property @{ ShowWindow = [uint16]0 } -ClientOnly
    $res = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{
      CommandLine = $cmdLine
      CurrentDirectory = $RootDir
      ProcessStartupInformation = $startup
    }
    if ($res.ReturnValue -eq 0) { $launched = $true }
  } catch {}
  if (-not $launched) {
    Start-Process -FilePath $node -ArgumentList 'src/remote_server.js' -WorkingDirectory $RootDir -WindowStyle Hidden -RedirectStandardOutput $OutLog -RedirectStandardError $ErrLog | Out-Null
  }

  $ok = $false
  for ($i = 0; $i -lt 50; $i++) {
    Start-Sleep -Milliseconds 150
    if ((Get-ListenerPids).Count -gt 0) { $ok = $true; break }
  }

  if (-not $ok) {
    Write-Host 'No se pudo iniciar el servidor de Roho.' -ForegroundColor Red
    if (Test-Path $ErrLog) {
      Get-Content $ErrLog -Tail 15 | ForEach-Object { Write-Host $_ -ForegroundColor DarkRed }
    }
    exit 1
  }

  $newPids = @(Get-ListenerPids)
  Write-Host "Roho iniciado -> $Url (PID $($newPids[0]))"
  if (-not $Quiet) { Start-Process $Url }
}

switch ($Action.ToLower()) {
  'on'      { Start-RohoService -Quiet:$q.IsPresent }
  'start'   { Start-RohoService -Quiet:$q.IsPresent }
  'off'     { Stop-RohoService }
  'stop'    { Stop-RohoService }
  'restart' { Stop-RohoService; Start-RohoService -Quiet:$q.IsPresent }
  default {
    $pids = @(Get-ListenerPids)
    if ($pids.Count -gt 0) {
      Write-Host "Roho: iniciado -> $Url (PID $($pids[0]))"
    } else {
      Write-Host 'Roho: detenido'
    }
  }
}
