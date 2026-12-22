# ================================================================
#  Strategy Optimizer — Setup Script
#  Run this once to install everything.
#  Right-click → "Run with PowerShell"
# ================================================================

$ErrorActionPreference = "Stop"
$ScriptDir = if ($PSCommandPath)               { Split-Path -Parent $PSCommandPath } `
             elseif ($PSScriptRoot)             { $PSScriptRoot } `
             elseif ($MyInvocation.MyCommand.Path) { Split-Path -Parent $MyInvocation.MyCommand.Path } `
             else                               { $PWD.Path }

function Write-Banner($msg, $color) {
  $line = "=" * 52
  Write-Host ""
  Write-Host "  $line" -ForegroundColor $color
  Write-Host "  $msg" -ForegroundColor $color
  Write-Host "  $line" -ForegroundColor $color
  Write-Host ""
}
function Write-Step($n, $msg) {
  Write-Host "  [$n] $msg" -ForegroundColor Cyan
}
function Write-OK($msg)   { Write-Host "  [OK]  $msg" -ForegroundColor Green }
function Write-FAIL($msg) { Write-Host "  [ERR] $msg" -ForegroundColor Red }
function Write-Info($msg) { Write-Host "        $msg" -ForegroundColor Gray }
function Wait-ForExit {
  Write-Host ""
  Write-Host "  (Window closes automatically in 15 seconds, or press any key)" -ForegroundColor DarkGray
  $timer = [System.Diagnostics.Stopwatch]::StartNew()
  while ($timer.Elapsed.TotalSeconds -lt 15) {
    try {
      if ([Console]::KeyAvailable) { $null = [Console]::ReadKey($true); break }
    } catch { break }
    Start-Sleep -Milliseconds 200
  }
}

Clear-Host
Write-Banner "  STRATEGY OPTIMIZER - SETUP" "Blue"

# ── PRE-CHECK: Execution policy ──────────────────────────────────
$policy = Get-ExecutionPolicy -Scope CurrentUser
if ($policy -notin @("RemoteSigned", "Unrestricted", "Bypass")) {
  Write-Info "Setting PowerShell execution policy for your account..."
  try {
    Set-ExecutionPolicy RemoteSigned -Scope CurrentUser -Force -ErrorAction SilentlyContinue
  } catch { }
  # Re-check — if effective policy is still restrictive, warn the user
  $effective = Get-ExecutionPolicy
  if ($effective -in @("Restricted", "AllSigned")) {
    Write-FAIL "Scripts are blocked on this machine."
    Write-Info "Open PowerShell as Administrator and run:"
    Write-Info "  Set-ExecutionPolicy RemoteSigned -Scope CurrentUser"
    Wait-ForExit
    exit 1
  }
  Write-OK "Execution policy OK ($effective)"
}

# ── STEP 1: Find Node.js ─────────────────────────────────────────
Write-Step "1/3" "Checking for Node.js..."

$candidates = @(
  "C:\Program Files\nodejs",
  "C:\Program Files (x86)\nodejs",
  "$env:LOCALAPPDATA\Programs\nodejs",
  "$env:LOCALAPPDATA\Programs\node",
  "$env:APPDATA\nvm"
)
foreach ($p in $candidates) {
  if (Test-Path "$p\node.exe") {
    $env:Path = "$p;$env:Path"
    break
  }
}

# nvm-for-windows: active version lives inside %APPDATA%\nvm\{version}\
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  $nvmRoot = "$env:APPDATA\nvm"
  if (Test-Path $nvmRoot) {
    $nvmNode = Get-ChildItem "$nvmRoot\*\node.exe" -ErrorAction SilentlyContinue |
               Sort-Object FullName -Descending | Select-Object -First 1
    if ($nvmNode) { $env:Path = "$($nvmNode.DirectoryName);$env:Path" }
  }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-FAIL "Node.js not found on this computer."
  Write-Info ""
  Write-Info "  Install it from: https://nodejs.org/"
  Write-Info "  Choose the LTS version, run the installer,"
  Write-Info "  then run this script again."
  Wait-ForExit
  exit 1
}

Write-OK "Node.js $(node -v)"
Write-OK "npm     $(npm -v)"

# ── STEP 2: Install npm packages ─────────────────────────────────
Write-Step "2/3" "Installing packages (npm install)..."
Write-Info "Project folder: $ScriptDir"
Set-Location $ScriptDir

& npm install --prefix "$ScriptDir"

if (-not (Test-Path "$ScriptDir\node_modules\playwright")) {
  Write-FAIL "npm install failed. Try running: npm install"
  Wait-ForExit
  exit 1
}
Write-OK "Packages installed"

# ── STEP 3: Install Chromium browser ─────────────────────────────
Write-Step "3/3" "Installing Chromium (downloading ~170 MB, please wait)..."
Write-Info "This is the browser used for automation. It takes 1-3 minutes."
Write-Info "Do NOT close this window - the progress bar below shows it working."
Write-Host ""

# Point Playwright at the standard per-user install location.
# Setting PLAYWRIGHT_BROWSERS_PATH to "" causes EINVAL on Windows; use the explicit path.
$env:PLAYWRIGHT_BROWSERS_PATH = "$env:LOCALAPPDATA\ms-playwright"
Remove-Item Env:\PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD -ErrorAction SilentlyContinue

# Use the local CLI directly — more reliable than npx in all environments
& node "$ScriptDir\node_modules\playwright\cli.js" install chromium

if ($LASTEXITCODE -ne 0) {
  Write-FAIL "Chromium install failed."
  Write-Info "Try running manually: node node_modules\playwright\cli.js install chromium"
  Wait-ForExit
  exit 1
}

# Verify the browser actually landed on disk
$chromiumDir = "$env:LOCALAPPDATA\ms-playwright"
$chromiumOk  = (Test-Path $chromiumDir) -and ((Get-ChildItem $chromiumDir -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue).Count -gt 0)
if (-not $chromiumOk) {
  Write-FAIL "Chromium downloaded but browser files not found."
  Write-Info "Try running manually: node node_modules\playwright\cli.js install chromium"
  Wait-ForExit
  exit 1
}
Write-OK "Chromium installed"

# ── DONE ─────────────────────────────────────────────────────────
Write-Banner "  SETUP COMPLETE!" "Green"

Write-Host "  What to do next:" -ForegroundColor White
Write-Host ""
Write-Host "    1. Double-click  START-OPTIMIZER.bat  to open the app"
Write-Host "    2. In the app, click  Setup  in the left menu"
Write-Host "    3. Click  'Open Login Window'  and log in to TradingView"
Write-Host "    4. Click  'Extract Parameters'  to scan your strategy"
Write-Host "    5. Go to  Parameters, enable what you want to test"
Write-Host "    6. Click  '> Start Run'  and let it run!"
Write-Host ""

Write-Host "  Launch the app now? Press Y to launch, any other key or wait 10s to skip." -ForegroundColor White
$launchTimer = [System.Diagnostics.Stopwatch]::StartNew()
$launch = $false
while ($launchTimer.Elapsed.TotalSeconds -lt 10) {
  try {
    if ([Console]::KeyAvailable) {
      $key = [Console]::ReadKey($true)
      if ($key.KeyChar -match "^[Yy]$") { $launch = $true }
      break
    }
  } catch { break }
  Start-Sleep -Milliseconds 200
}
if ($launch) {
  Start-Process "$ScriptDir\node_modules\.bin\electron.cmd" -ArgumentList "." -WorkingDirectory $ScriptDir
}
Wait-ForExit
