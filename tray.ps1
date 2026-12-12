# DiscordBot Launcher - system tray app (Windows)
# Starts the launcher server in the background (no console window) and puts an icon in the
# notification area. Left-click opens the dashboard; right-click shows the menu.
# Run it through start-tray.vbs. Pass -Background to start without opening the browser.
param([switch]$Background)

Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[System.Windows.Forms.Application]::EnableVisualStyles()

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$port = if ($env:PORT) { [int]$env:PORT } else { 3939 }
$url = "http://localhost:$port"
$api = "http://127.0.0.1:$port"   # .NET tries IPv6 first for "localhost" and times out; the server listens on IPv4
$startupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'DiscordBot Launcher.lnk'

function Open-Dashboard { Start-Process $url }

# Only one tray icon: launching again just opens the dashboard
$created = $false
$mutex = New-Object System.Threading.Mutex($true, 'Local\DiscordBotLauncherTray', [ref]$created)
if (-not $created) { Open-Dashboard; exit }

function Test-Server {
  try { Invoke-WebRequest -UseBasicParsing -Uri "$api/api/bots" -TimeoutSec 2 | Out-Null; $true } catch { $false }
}
function Get-Bots {
  try { @(Invoke-RestMethod -Uri "$api/api/bots" -TimeoutSec 3) } catch { $null }
}
function Invoke-Action($path) {
  try { Invoke-RestMethod -Method Post -Uri "$api$path" -ContentType 'application/json' -Body '{}' -TimeoutSec 15 | Out-Null } catch { }
}

# ---------- Start the server (unless one is already running) ----------
function Start-Server {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) {
    [System.Windows.Forms.MessageBox]::Show("Node.js was not found.`nInstall it from https://nodejs.org and try again.", 'DiscordBot Launcher', 'OK', 'Error') | Out-Null
    exit 1
  }
  $proc = Start-Process -FilePath $node -ArgumentList 'server.js', '--no-open' -WorkingDirectory $root -WindowStyle Hidden -PassThru
  for ($i = 0; $i -lt 40 -and -not (Test-Server); $i++) { Start-Sleep -Milliseconds 250 }
  $proc
}
$server = $null
if (-not (Test-Server)) { $server = Start-Server }

# ---------- Tray icon ----------
$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = New-Object System.Drawing.Icon((Join-Path $root 'assets\icon.ico'), [System.Windows.Forms.SystemInformation]::SmallIconSize)
$tray.Text = 'DiscordBot Launcher'
$tray.Visible = $true

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 3000

function Exit-Tray {
  $timer.Stop()
  $tray.Visible = $false
  $tray.Dispose()
  [System.Windows.Forms.Application]::Exit()
}
function Quit-Launcher {
  Invoke-Action '/api/shutdown'
  if ($server) { $server.WaitForExit(10000) | Out-Null }
  Exit-Tray
}

# Restart the launcher (e.g. after an update) and start the bots that were running again
function Restart-Launcher {
  $state.restarting = $true
  try {
    $tray.Text = 'DiscordBot Launcher - restarting...'
    $resume = @(Get-Bots | Where-Object { $_.status -eq 'running' -and -not $_.external } | ForEach-Object { $_.id })
    Invoke-Action '/api/shutdown'
    if ($script:server) { $script:server.WaitForExit(15000) | Out-Null }
    for ($i = 0; $i -lt 60 -and (Test-Server); $i++) { Start-Sleep -Milliseconds 250 }
    $script:server = Start-Server
    foreach ($id in $resume) { Invoke-Action ('/api/bots/{0}/start' -f [uri]::EscapeDataString($id)) }
    $msg = if ($resume.Count) { "Restarted. Started $($resume.Count) bot(s) again." } else { 'Restarted.' }
    $tray.ShowBalloonTip(3000, 'DiscordBot Launcher', $msg, [System.Windows.Forms.ToolTipIcon]::Info)
  } finally {
    $state.fails = 0
    $state.restarting = $false
  }
}

# ---------- Menu (rebuilt each time it opens so the bot list is current) ----------
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$botClick = { param($sender, $e) Invoke-Action $sender.Tag }

function Add-Item($text, $onClick) {
  $item = New-Object System.Windows.Forms.ToolStripMenuItem($text)
  if ($onClick) { $item.add_Click($onClick) }
  [void]$menu.Items.Add($item)
  $item
}
function Add-Separator { [void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator)) }

function Build-Menu {
  $menu.Items.Clear()
  $open = Add-Item 'Open dashboard' { Open-Dashboard }
  $open.Font = New-Object System.Drawing.Font($open.Font, [System.Drawing.FontStyle]::Bold)
  Add-Separator

  $bots = Get-Bots
  if ($bots -and $bots.Count -gt 0) {
    foreach ($b in $bots) {
      $live = $b.status -eq 'running' -or $b.status -eq 'stopping'
      $label = '{0}   ({1})' -f $b.name, $b.status
      $item = Add-Item $label $botClick
      $item.Checked = $live
      $item.ToolTipText = if ($live) { 'Click to stop' } else { 'Click to start' }
      $item.Tag = '/api/bots/{0}/{1}' -f [uri]::EscapeDataString($b.id), $(if ($live) { 'stop' } else { 'start' })
    }
    Add-Separator
    [void](Add-Item 'Start all bots' { Invoke-Action '/api/start-all' })
    [void](Add-Item 'Stop all bots' { Invoke-Action '/api/stop-all' })
    Add-Separator
  }

  $auto = Add-Item 'Start with Windows' {
    if (Test-Path $startupLink) {
      Remove-Item $startupLink -Force
    } else {
      $ws = New-Object -ComObject WScript.Shell
      $lnk = $ws.CreateShortcut($startupLink)
      $lnk.TargetPath = 'wscript.exe'
      $lnk.Arguments = '"{0}" /background' -f (Join-Path $root 'start-tray.vbs')
      $lnk.WorkingDirectory = $root
      $lnk.IconLocation = Join-Path $root 'assets\icon.ico'
      $lnk.Description = 'DiscordBot Launcher'
      $lnk.Save()
    }
  }
  $auto.Checked = Test-Path $startupLink
  Add-Separator
  [void](Add-Item 'Restart launcher' { Restart-Launcher })
  [void](Add-Item 'Quit (stops all bots)' { Quit-Launcher })
}

$menu.add_Opening({ param($sender, $e) Build-Menu; $e.Cancel = $false })
Build-Menu
$tray.ContextMenuStrip = $menu
$tray.add_MouseClick({ param($sender, $e) if ($e.Button -eq [System.Windows.Forms.MouseButtons]::Left) { Open-Dashboard } })

# ---------- Keep the tooltip current, warn about crashes, exit when the launcher stops ----------
$state = @{ prev = @{}; fails = 0; restarting = $false }
$timer.add_Tick({
  if ($state.restarting) { return }
  if ($script:server -and $script:server.HasExited) { Exit-Tray; return }   # e.g. Quit was pressed in the web page
  $bots = Get-Bots
  if ($null -eq $bots) {
    $state.fails++
    if ($state.fails -ge 3) { Exit-Tray }                       # a server we didn't start has gone away
    return
  }
  $state.fails = 0
  $online = @($bots | Where-Object { $_.status -eq 'running' }).Count
  $text = "DiscordBot Launcher - $online/$($bots.Count) online"
  $tray.Text = $text.Substring(0, [Math]::Min(63, $text.Length))
  foreach ($b in $bots) {
    if ($b.status -eq 'crashed' -and $state.prev[$b.id] -ne 'crashed') {
      $tray.ShowBalloonTip(5000, 'Bot crashed', "$($b.name) stopped unexpectedly (exit code $($b.exitCode)).", [System.Windows.Forms.ToolTipIcon]::Warning)
    }
    $state.prev[$b.id] = $b.status
  }
})
$timer.Start()

if ($Background) {
  $tray.ShowBalloonTip(3000, 'DiscordBot Launcher', 'Running in the tray. Click the icon to open the dashboard.', [System.Windows.Forms.ToolTipIcon]::Info)
} else {
  Open-Dashboard
}

[System.Windows.Forms.Application]::Run()
$mutex.ReleaseMutex()
