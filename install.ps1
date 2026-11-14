# Navyix one-click installer for Windows 10/11. Works when Node.js is NOT installed yet.
#
#   install.cmd                 (double-click, or run from a terminal)   detect, show the plan, ask, install, set up, start
#   install.cmd --dry-run       print the plan and change nothing
#   install.cmd --yes           unattended: no questions
#   install.cmd --no-start      install and set up, do not start the services
#   install.cmd --user-local    use the official nodejs.org zip in .navyix\runtime (no winget, no admin)
#
# What it can change: it installs Node.js (winget package OpenJS.NodeJS.LTS from the winget community source, or an official
# nodejs.org zip verified against its published SHA-256 into .navyix\runtime\node inside this checkout), then runs
# `node scripts\navyix.mjs setup` and `start`. pnpm is provisioned by corepack inside setup. Docker is only reported.
# It never installs anything globally with npm, never touches other projects' containers or ports, never writes secrets
# or default credentials, and never edits your PATH permanently except through winget's own installer.
#
# Exit codes: 0 ok / nothing to do, 1 a step failed, 2 bad usage, 3 unsupported OS or architecture, 4 consent needed
# (non-interactive without --yes), 5 checksum mismatch (nothing installed), 6 a required tool is missing.
#
# Test hooks (only read when NAVYIX_INSTALL_TEST=1; used by scripts/test/install-plan.test.mjs with --dry-run):
# NAVYIX_FAKE_ARCH, NAVYIX_FAKE_HAVE, NAVYIX_FAKE_ADMIN, NAVYIX_FAKE_NODE_VERSION.

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root
$Yes = $false; $Dry = $false; $NoStart = $false; $UserLocal = $false
foreach ($raw in $args) {
  switch (([string]$raw).TrimStart('-').ToLower()) {
    { $_ -in 'yes', 'y' } { $Yes = $true }
    { $_ -in 'dryrun', 'dry-run' } { $Dry = $true }
    { $_ -in 'nostart', 'no-start' } { $NoStart = $true }
    { $_ -in 'userlocal', 'user-local' } { $UserLocal = $true }
    { $_ -in 'h', 'help', '?' } { Get-Content $MyInvocation.MyCommand.Path | Select-Object -Skip 1 -First 18 | ForEach-Object { $_ -replace '^# ?', '' }; exit 0 }
    default { [Console]::Error.WriteLine("Unknown option: $raw"); exit 2 }
  }
}
$Test = ($env:NAVYIX_INSTALL_TEST -eq '1')
function Say($m = '') { Write-Host $m }
function Step($m) { Write-Host ""; Write-Host "==> $m" }
function Die($code, $m) { [Console]::Error.WriteLine("[FAIL] $m"); exit $code }
function Have($name) {
  if ($Test -and $null -ne $env:NAVYIX_FAKE_HAVE) { return (' ' + $env:NAVYIX_FAKE_HAVE + ' ').Contains(" $name ") }
  return [bool](Get-Command $name -ErrorAction SilentlyContinue)
}
function VersionGe($a, $b) {
  $x = ($a -split '\.') + 0, 0, 0; $y = ($b -split '\.') + 0, 0, 0
  for ($i = 0; $i -lt 3; $i++) { $p = [int]$x[$i]; $q = [int]$y[$i]; if ($p -gt $q) { return $true }; if ($p -lt $q) { return $false } }
  return $true
}

# ---------- detect ----------
if (-not $Test -and [Environment]::OSVersion.Platform -ne 'Win32NT') { Die 3 "This script is for Windows. On macOS or Linux run ./install.sh." }
$archRaw = if ($Test -and $env:NAVYIX_FAKE_ARCH) { $env:NAVYIX_FAKE_ARCH } elseif ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($archRaw.ToUpper()) { 'AMD64' { $Arch = 'x64' } 'X64' { $Arch = 'x64' } 'ARM64' { $Arch = 'arm64' } default { Die 3 "Unsupported CPU architecture '$archRaw' (supported: x64, arm64)." } }
$osName = try { (Get-CimInstance Win32_OperatingSystem -ErrorAction Stop).Caption } catch { 'Windows' }
$isAdmin = if ($Test -and $null -ne $env:NAVYIX_FAKE_ADMIN) { $env:NAVYIX_FAKE_ADMIN -eq '1' } else { try { (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { $false } }
$min = '22.16.0'
try { $m = [regex]::Match((Get-Content (Join-Path $Root 'package.json') -Raw), '"node"\s*:\s*">=([0-9][0-9.]*)"'); if ($m.Success) { $min = $m.Groups[1].Value } } catch { }
$LocalNode = Join-Path $Root '.navyix\runtime\node'
$nodeV = ''
if ($Test -and $null -ne $env:NAVYIX_FAKE_NODE_VERSION) { $nodeV = $env:NAVYIX_FAKE_NODE_VERSION }
else {
  if ((Test-Path (Join-Path $LocalNode 'node.exe')) -and -not (Get-Command node -ErrorAction SilentlyContinue)) { $env:Path = "$LocalNode;$env:Path" }
  if (Get-Command node -ErrorAction SilentlyContinue) { try { $nodeV = ((& node -v) -replace '^v', '').Trim() } catch { } }
}
$nodeOk = ($nodeV -ne '') -and (VersionGe $nodeV $min)
$winget = Have 'winget'
$method = 'none'; $reason = ''
if (-not $nodeOk) {
  if ($UserLocal) { $method = 'zip'; $reason = '--user-local requested' }
  elseif ($winget) { $method = 'winget' }
  else { $method = 'zip'; $reason = 'winget is not available on this machine' }
}
$zipName = "node-v22.x-win-$Arch.zip"
$base = 'https://nodejs.org/dist/latest-v22.x'

# ---------- plan ----------
Step 'Navyix installer: what I found'
Say "  System:          $osName, $archRaw (windows/$Arch)"
Say "  Package manager: $(if ($winget) { 'winget' } else { 'none (winget not found)' })"
Say "  Privileges:      $(if ($isAdmin) { 'running as administrator' } else { 'standard user (winget may ask for permission when it installs)' })"
if ($nodeOk) { Say "  Node.js:         v$nodeV (needs >= $min): OK" }
elseif ($nodeV) { Say "  Node.js:         v$nodeV is too old (needs >= $min)" }
else { Say "  Node.js:         not found (needs >= $min)" }
Say '  pnpm:            provisioned by corepack (pinned in package.json) during setup; nothing global is installed with npm'
if (Have 'docker') { Say '  Docker:          found (optional; used only by the acceptance labs and a local database)' }
else { Say '  Docker:          not found. Optional: only the acceptance labs and a local database need it. It is NOT installed by this script.'; Say '      Install Docker Desktop: https://docs.docker.com/desktop/setup/install/windows-install/ (or: winget install Docker.DockerDesktop)' }
Step 'Plan'
$n = 0
switch ($method) {
  'none' { Say '  Node.js is already fine; nothing to install.' }
  'winget' { $n++; Say "  $n. Install Node.js LTS with winget:   winget install -e --id OpenJS.NodeJS.LTS   (from the winget community source; the installer may show a Windows permission prompt)" }
  'zip' { $n++; Say "  $n. Download Node.js $zipName from $base/ (official nodejs.org), verify it against the published SHASUMS256.txt, and unpack it into"; Say "     $LocalNode  ($reason). No admin rights needed; nothing outside this folder changes." }
}
$n++; Say "  $n. Run: node scripts\navyix.mjs setup     (corepack pnpm, dependencies, .env from .env.example, generated assets)"
if (-not $NoStart) { $n++; Say "  $n. Run: node scripts\navyix.mjs start     (web + API on free ports; one instance per checkout)" }
Say ''
Say "  Not touched: other projects' containers or ports, secrets, global npm packages."
if ($Dry) { Say ''; Say 'Dry run: nothing was changed.'; exit 0 }

if (-not $Yes) {
  if ([Environment]::UserInteractive -and -not [Console]::IsInputRedirected) {
    $answer = Read-Host "`nProceed? [y/N]"
    if ($answer -notmatch '^(y|yes)$') { Say 'Cancelled. Nothing was changed.'; exit 0 }
  } else { Die 4 'This needs your consent and no terminal is attached. Re-run with --yes to proceed, or --dry-run to only see the plan.' }
}

# ---------- act ----------
function Refresh-Path {
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine'); $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $env:Path = (@($machine, $user) | Where-Object { $_ }) -join ';'
}
function Install-Zip {
  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("navyix-node-" + [Guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Say "  downloading $base/SHASUMS256.txt"
    try { Invoke-WebRequest -UseBasicParsing -Uri "$base/SHASUMS256.txt" -OutFile (Join-Path $tmp 'SHASUMS256.txt') } catch { Die 1 'Could not download the checksum list from nodejs.org.' }
    $line = (Get-Content (Join-Path $tmp 'SHASUMS256.txt')) | Where-Object { $_ -match "\s(node-v\d+\.\d+\.\d+-win-$Arch\.zip)$" } | Select-Object -First 1
    if (-not $line) { Die 1 "nodejs.org lists no Node 22 zip for win-$Arch." }
    $want, $file = ($line -split '\s+', 2)
    Say "  downloading $base/$file"
    try { Invoke-WebRequest -UseBasicParsing -Uri "$base/$file" -OutFile (Join-Path $tmp $file) } catch { Die 1 'Download failed.' }
    $got = (Get-FileHash -Algorithm SHA256 (Join-Path $tmp $file)).Hash.ToLower()
    if ($got -ne $want.ToLower()) { Die 5 "Checksum mismatch for $file (expected $want, got $got). Nothing was installed." }
    Say "  checksum verified ($want)"
    Expand-Archive -Path (Join-Path $tmp $file) -DestinationPath $tmp -Force
    $folder = Join-Path $tmp ([IO.Path]::GetFileNameWithoutExtension($file))
    New-Item -ItemType Directory -Force -Path (Join-Path $Root '.navyix\runtime') | Out-Null
    if (Test-Path $LocalNode) { Remove-Item -Recurse -Force $LocalNode }
    Move-Item $folder $LocalNode
    $env:Path = "$LocalNode;$env:Path"
    Say "  installed Node $(& node -v) into $LocalNode (the .cmd wrappers find it automatically)"
  } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}
Step 'Installing'
switch ($method) {
  'winget' {
    & winget install -e --id OpenJS.NodeJS.LTS --silent --accept-package-agreements --accept-source-agreements
    if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) { Say "  winget exit code $LASTEXITCODE; falling back to the official zip"; Install-Zip }
    else { Refresh-Path; if (-not (Get-Command node -ErrorAction SilentlyContinue)) { $env:Path = "$env:ProgramFiles\nodejs;$env:Path" } }
  }
  'zip' { Install-Zip }
  'none' { Say '  Node.js is already fine.' }
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Die 1 'Node.js is still not on PATH. Open a new terminal and re-run install.cmd.' }
$nodeV = ((& node -v) -replace '^v', '').Trim()
if (-not (VersionGe $nodeV $min)) {
  if ($method -eq 'winget') { Say "  installed Node v$nodeV is older than $min; switching to the official zip"; Install-Zip; $nodeV = ((& node -v) -replace '^v', '').Trim() }
  else { Die 1 "Node v$nodeV is older than $min." }
}
Say "  Node.js v$nodeV ready"
Step 'Setting up Navyix'
& node scripts\navyix.mjs setup
if ($LASTEXITCODE -ne 0) { Die 1 'Setup failed. Run: node scripts\navyix.mjs doctor' }
if (-not $NoStart) {
  Step 'Starting Navyix'
  & node scripts\navyix.mjs start
  if ($LASTEXITCODE -ne 0) { Die 1 'Start failed. Run: node scripts\navyix.mjs doctor' }
}
Say ''
Say 'Done. Next time use start.cmd | stop.cmd | node scripts\navyix.mjs status | doctor'
exit 0
