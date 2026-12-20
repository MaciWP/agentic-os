# The Agentic OS worker on Windows, behind its shortcuts.
#   start    runs the server under scripts/supervise.ts with no window, makes sure the hub can
#            reach it (scripts/remote-setup.ts ensure: the Tailscale Serve route), and opens it.
#            A server or supervisor left without the other is stopped first: nothing would bring
#            it back after a restart or an update.
#   stop     ends the supervisor and the server; the PTY host stays, so terminals survive.
#   logs     sends the logs to the hub by Taildrop, for when the server is down. With it up, the
#            hub reads them at /api/machines/<id>/system/logs. A failed start sends them too.
#   install  -Hub <the Mac's Tailscale name>: shortcuts on the desktop and in the Start menu, and
#            `start -NoBrowser` in the Startup folder, so the hub finds the PC after a reboot
#            (ensure waits for Tailscale to connect). No admin rights needed.
#   autostart  turns that start at sign-in off, or back on. Start and stop work the same either way.
# Light on purpose: this PC also games. A click is one health call and one process query, and
# nothing but the worker is left running.
param(
  [ValidateSet("start", "stop", "logs", "install", "autostart")][string]$Action = "start",
  [string]$Hub,
  # At logon the worker starts without opening a browser window.
  [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"
$App = Split-Path $PSScriptRoot -Parent
if (-not $env:AGENTIC_OS_DATA) { $env:AGENTIC_OS_DATA = "C:\agentic-os\data" }
$Data = $env:AGENTIC_OS_DATA
# 127.0.0.1, never localhost: the server listens on IPv4 only, and Windows tries ::1 first and
# takes about 2 s to give up on it.
$Url = "http://127.0.0.1:4317"
$PidFile = Join-Path $Data "supervisor.pid"
$LauncherLog = Join-Path $Data "launcher.log"
$ServerLog = Join-Path $Data "server.log"
$LogMax = 10MB

function Log([string]$Line) {
  Add-Content $LauncherLog "$(Get-Date -Format 'yyyy-MM-ddTHH:mm:ss') [$Action] $Line" -Encoding UTF8
}

# A shortcut has no window to print to.
function Say([string]$Text, [int]$Icon = 64, [int]$Seconds = 0) {
  (New-Object -ComObject WScript.Shell).Popup($Text, $Seconds, "Agentic OS", $Icon) | Out-Null
}

function Find-Exe([string]$Name, [string]$Fallback) {
  $found = (Get-Command $Name -ErrorAction SilentlyContinue).Source
  if ($found) { $found } else { $Fallback }
}
$Bun = Find-Exe "bun" (Join-Path $env:USERPROFILE ".bun\bin\bun.exe")

# A native program's output, stderr included, and its exit code. Windows PowerShell turns
# stderr into errors, which $ErrorActionPreference = "Stop" would make fatal.
function Run-Native([string]$Exe, [string[]]$Arguments) {
  $ErrorActionPreference = "Continue"
  $out = & $Exe @Arguments 2>&1 | ForEach-Object { "$_" }
  [pscustomobject]@{ Code = $LASTEXITCODE; Out = ($out -join "`n") }
}

function Log-Size {
  if (Test-Path $ServerLog) { (Get-Item $ServerLog).Length } else { 0 }
}

# The server's own reason for not starting, from what it wrote after $From: the launcher only
# sees that nothing answers (a missing shell kept the PC down for weeks behind "not responding").
function Server-Error([long]$From) {
  try {
    $stream = [IO.File]::Open($ServerLog, "Open", "Read", "ReadWrite")
    try {
      # The server rotates its log by copy and truncate.
      if ($stream.Length -lt $From) { $From = 0 }
      $null = $stream.Seek($From, "Begin")
      $text = (New-Object IO.StreamReader($stream)).ReadToEnd()
    } finally { $stream.Dispose() }
  } catch { return "" }
  $line = $text -split "`r?`n" | Where-Object { $_ -match " ERROR " } | Select-Object -Last 1
  if (-not $line) { return "" }
  # server/log.ts writes a field with spaces or quotes as a JSON string.
  $err = [regex]::Match($line, 'err=("(?:[^"\\]|\\.)*")')
  # An escape it cannot read keeps the raw line, and never hides the launcher's own message.
  if ($err.Success) { try { $line = $err.Groups[1].Value | ConvertFrom-Json } catch {} }
  "`n`nThe server says: $line"
}

function Healthy {
  try { $null -ne (Invoke-RestMethod "$Url/api/health" -TimeoutSec 3).pid } catch { $false }
}

# This app's Bun processes by what they run, from one process query.
function Worker-Processes {
  $app = $App.Replace("\", "/").ToLower()
  $all = Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" |
    Where-Object { $_.CommandLine } |
    ForEach-Object { [pscustomobject]@{ Id = [int]$_.ProcessId; Cmd = $_.CommandLine.Replace("\", "/").ToLower() } }
  [pscustomobject]@{
    Supervisors = @($all | Where-Object { $_.Cmd -like "*scripts/supervise.ts*" } | ForEach-Object Id)
    Servers = @($all | Where-Object { $_.Cmd -like "*$app/server/index.ts*" -or $_.Cmd -like "* server/index.ts*" } | ForEach-Object Id)
    Hosts = @($all | Where-Object { $_.Cmd -like "*server/host/main.ts*" } | ForEach-Object Id)
  }
}

function Stop-Ids([int[]]$Ids) {
  foreach ($id in $Ids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  foreach ($id in $Ids) { Wait-Process -Id $id -Timeout 10 -ErrorAction SilentlyContinue }
}

# Only one start or stop at a time: a double click must not start two supervisors.
function With-Lock([scriptblock]$Body) {
  $mutex = New-Object System.Threading.Mutex($false, "Local\AgenticOSWorkerLauncher")
  if (-not $mutex.WaitOne(0)) { Log "another launcher is running; nothing to do"; return }
  try { & $Body } finally { $mutex.ReleaseMutex(); $mutex.Dispose() }
}

function Send-Logs {
  $hub = [Environment]::GetEnvironmentVariable("AGENTIC_OS_HUB", "User")
  if (-not $hub) { return "the Mac's name is missing: run install with -Hub" }
  $file = Join-Path $env:TEMP "agentic-os-pc-$(Get-Date -Format 'yyyyMMdd-HHmmss').log"
  $hostLog = Join-Path $Data "pty-host.log"
  $parts = foreach ($log in $LauncherLog, $ServerLog, $hostLog) {
    "===== $(Split-Path $log -Leaf)"
    Get-Content $log -Tail 200 -ErrorAction SilentlyContinue
  }
  $parts | Set-Content $file -Encoding UTF8
  $tailscale = Find-Exe "tailscale" (Join-Path $env:ProgramFiles "Tailscale\tailscale.exe")
  $r = Run-Native $tailscale @("file", "cp", $file, "${hub}:")
  Remove-Item $file -ErrorAction SilentlyContinue
  if ($r.Code -ne 0) { return "tailscale file cp failed: $($r.Out)" }
  Log "logs sent to $hub"
  $null
}

function Start-Worker {
  $p = Worker-Processes
  Log "bun=$Bun supervisors=$($p.Supervisors -join ',') servers=$($p.Servers -join ',') hosts=$($p.Hosts -join ',')"
  $supervised = $p.Supervisors.Count -eq 1 -and (Healthy)
  if (-not $supervised) {
    # Whatever runs now cannot be trusted to come back: start over, keeping the PTY host.
    if ($p.Supervisors.Count -or $p.Servers.Count) {
      Log "stopping $(($p.Supervisors + $p.Servers) -join ',')"
      Stop-Ids ($p.Supervisors + $p.Servers)
      Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
    }
    # Kept small here, while no process has it open.
    if ((Test-Path $ServerLog) -and (Get-Item $ServerLog).Length -gt $LogMax) {
      Move-Item $ServerLog "$ServerLog.1" -Force
    }
    # cmd appends, so the server's own rotation (copy, then truncate) keeps working.
    $line = "`"`"$Bun`" scripts\supervise.ts >> `"$ServerLog`" 2>&1`""
    $from = Log-Size
    $cmd = Start-Process cmd.exe -ArgumentList "/d /s /c $line" -WorkingDirectory $App -WindowStyle Hidden -PassThru
    Log "started the supervisor (cmd $($cmd.Id))"
    $deadline = (Get-Date).AddSeconds(60)
    while (-not (Healthy)) {
      if ($cmd.HasExited) { throw "the supervisor exited right after starting (code $($cmd.ExitCode))$(Server-Error $from)" }
      if ((Get-Date) -gt $deadline) { throw "the worker is not responding at $Url after 60 s$(Server-Error $from)" }
      Start-Sleep -Milliseconds 500
    }
    Log "the server answers"
  }
  # The hub reaches this PC through Tailscale Serve; a reinstall or a logout drops the route.
  $r = Run-Native $Bun @((Join-Path $App "scripts\remote-setup.ts"), "ensure")
  Log "remote-setup ensure ($($r.Code)): $($r.Out)"
  if (-not $NoBrowser) { Start-Process "http://localhost:4317" }
  if ($r.Code -ne 0) { Say "The worker runs, but the Mac will not be able to reach it:`n$($r.Out)" 48 }
}

function Stop-Worker {
  $p = Worker-Processes
  # The supervisor first, or it would start the server again; Windows does not stop its child.
  Stop-Ids $p.Supervisors
  Stop-Ids $p.Servers
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  Log "stopped supervisors=$($p.Supervisors -join ',') servers=$($p.Servers -join ',')"
  if ($p.Supervisors.Count -or $p.Servers.Count) { Say "Worker stopped. Terminals keep running." 64 3 }
  else { Say "The worker was not running." 64 3 }
}

function New-Shortcut([string]$Dir, [string]$Name, [string]$Run) {
  $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $Dir "$Name.lnk"))
  $lnk.TargetPath = Join-Path $env:SystemRoot "System32\WindowsPowerShell\v1.0\powershell.exe"
  $lnk.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$PSCommandPath`" $Run"
  $lnk.WorkingDirectory = $App
  $lnk.IconLocation = "$(Join-Path $App 'bin\agentic-os.ico'),0"
  # Minimized: the moment PowerShell needs to hide itself shows nothing.
  $lnk.WindowStyle = 7
  $lnk.Save()
}

# The start at sign-in is this one shortcut in the Startup folder.
$Startup = [Environment]::GetFolderPath("Startup")
function Enable-Autostart { New-Shortcut $Startup "Agentic OS" "start -NoBrowser" }

function Switch-Autostart {
  $lnk = Join-Path $Startup "Agentic OS.lnk"
  if (Test-Path $lnk) {
    Remove-Item $lnk -Force
    Say "Agentic OS no longer starts at sign-in. Start it with the `"Agentic OS`" shortcut when you want it." 64 5
  } else {
    Enable-Autostart
    Say "Agentic OS starts at sign-in again." 64 5
  }
  Log "autostart $(if (Test-Path $lnk) { 'on' } else { 'off' })"
}

function Install-Shortcuts {
  if ($Hub) { [Environment]::SetEnvironmentVariable("AGENTIC_OS_HUB", $Hub, "User") }
  [Environment]::SetEnvironmentVariable("AGENTIC_OS_DATA", $Data, "User")
  $desktop = [Environment]::GetFolderPath("Desktop")
  # Only a first install turns the start at sign-in on: a later one keeps what was chosen.
  $first = -not (Test-Path (Join-Path $desktop "Agentic OS.lnk"))
  Remove-Item (Join-Path $desktop "Agentic OS worker.lnk") -ErrorAction SilentlyContinue
  $shortcuts = @(
    @{ Name = "Agentic OS"; Run = "start" },
    @{ Name = "Stop Agentic OS"; Run = "stop" },
    @{ Name = "Send Agentic OS logs"; Run = "logs" },
    @{ Name = "Agentic OS at sign-in (on-off)"; Run = "autostart" }
  )
  foreach ($dir in $desktop, [Environment]::GetFolderPath("Programs")) {
    foreach ($s in $shortcuts) { New-Shortcut $dir $s.Name $s.Run }
  }
  if ($first) { Enable-Autostart }
  $atSignIn = if (Test-Path (Join-Path $Startup "Agentic OS.lnk")) { "starts" } else { "does not start" }
  "Shortcuts created on the desktop and in the Start menu; the worker $atSignIn by itself at sign-in (`"Agentic OS at sign-in (on-off)`" switches it). Logs by Taildrop to: $([Environment]::GetEnvironmentVariable('AGENTIC_OS_HUB', 'User'))"
}

try {
  switch ($Action) {
    "start" { With-Lock { Start-Worker } }
    "stop" { With-Lock { Stop-Worker } }
    "logs" {
      $why = Send-Logs
      if ($why) { Say "Could not send the logs: $why" 16 } else { Say "Logs sent to the Mac." 64 3 }
    }
    "install" { Install-Shortcuts }
    "autostart" { Switch-Autostart }
  }
} catch {
  Log "failed: $($_.Exception.Message) $($_.InvocationInfo.PositionMessage)"
  if ($Action -eq "install") { throw }
  $why = Send-Logs
  $sent = if ($why) { "Could not send the logs: $why" } else { "Logs sent to the Mac." }
  Say "Agentic OS failed: $($_.Exception.Message)`n`n$sent`nOn the PC: $LauncherLog" 16
}
