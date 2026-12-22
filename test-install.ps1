# ================================================================
#  Strategy Optimizer - Installation Test
#  Simulates a fresh-user install to verify everything works.
#  Run this before distributing to catch problems early.
#  Right-click -> "Run with PowerShell"
# ================================================================

$ErrorActionPreference = "Continue"
$ScriptDir  = Split-Path -Parent $MyInvocation.MyCommand.Path
$PassCount  = 0
$FailCount  = 0
$WarnCount  = 0
$Results    = @()

# ---- Helpers ----------------------------------------------------
function Write-Banner($msg, $color) {
  $line = "=" * 58
  Write-Host ""
  Write-Host "  $line" -ForegroundColor $color
  Write-Host "  $msg"  -ForegroundColor $color
  Write-Host "  $line" -ForegroundColor $color
  Write-Host ""
}
function Pass($label) {
  Write-Host "  [PASS]  $label" -ForegroundColor Green
  $script:PassCount++
  $script:Results += [PSCustomObject]@{ Status = "PASS"; Check = $label }
}
function Fail($label, $hint) {
  Write-Host "  [FAIL]  $label" -ForegroundColor Red
  if ($hint) { Write-Host "          Fix: $hint" -ForegroundColor Yellow }
  $script:FailCount++
  $script:Results += [PSCustomObject]@{ Status = "FAIL"; Check = ($label + " -- " + $hint) }
}
function Warn($label, $hint) {
  Write-Host "  [WARN]  $label" -ForegroundColor Yellow
  if ($hint) { Write-Host "          Note: $hint" -ForegroundColor Gray }
  $script:WarnCount++
  $script:Results += [PSCustomObject]@{ Status = "WARN"; Check = ($label + " -- " + $hint) }
}
function Section($title) {
  Write-Host ""
  Write-Host "  --- $title" -ForegroundColor Cyan
}

Clear-Host
Write-Banner "  STRATEGY OPTIMIZER - INSTALL TEST" "Blue"
Write-Host "  Simulating a clean first-time installation." -ForegroundColor Gray
Write-Host "  Each check mirrors what a new user's machine must satisfy." -ForegroundColor Gray

# ================================================================
# SECTION 1 - Operating System
# ================================================================
Section "1. Operating System"

$os = [System.Environment]::OSVersion
if ($os.Platform -eq "Win32NT") {
  $build = $os.Version.Build
  if ($build -ge 19041) {
    Pass "Windows 10 / 11 detected (build $build)"
  } else {
    Fail "Windows version too old (build $build)" "Upgrade to Windows 10 v2004 or later"
  }
} else {
  Fail "Non-Windows OS ($($os.Platform))" "This tool requires Windows 10 or 11"
}

# PowerShell execution policy
$policy = Get-ExecutionPolicy -Scope CurrentUser
if ($policy -in @("RemoteSigned", "Unrestricted", "Bypass")) {
  Pass "PowerShell execution policy allows scripts ($policy)"
} else {
  Fail "Scripts are blocked (policy: $policy)" "Run: Set-ExecutionPolicy RemoteSigned -Scope CurrentUser"
}

# ================================================================
# SECTION 2 - Node.js / npm
# ================================================================
Section "2. Node.js and npm"

# Augment PATH the same way install.ps1 does
$candidates = @(
  "C:\Program Files\nodejs",
  "C:\Program Files (x86)\nodejs",
  "$env:LOCALAPPDATA\Programs\nodejs",
  "$env:APPDATA\Local\Programs\nodejs"
)
foreach ($p in $candidates) {
  if (Test-Path "$p\node.exe") {
    $env:Path = "$p;$env:Path"
    break
  }
}

$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if ($nodeCmd) {
  $nodeVer = (node -v) -replace "v", ""
  $major   = [int]($nodeVer -split "\.")[0]
  if ($major -ge 18) {
    Pass "Node.js v$nodeVer found (meets v18+ requirement)"
  } elseif ($major -ge 16) {
    Warn "Node.js v$nodeVer found (v18+ recommended)" "Download LTS from https://nodejs.org/"
  } else {
    Fail "Node.js v$nodeVer is too old (need v18+)" "Download LTS from https://nodejs.org/"
  }
} else {
  Fail "Node.js not found" "Install from https://nodejs.org/ - choose the LTS version, check 'Add to PATH'"
}

$npmCmd = Get-Command npm -ErrorAction SilentlyContinue
if ($npmCmd) {
  $npmVer = (npm -v)
  Pass "npm v$npmVer found"
} else {
  Fail "npm not found" "npm should ship with Node.js - reinstall Node.js"
}

# ================================================================
# SECTION 3 - Required project files
# ================================================================
Section "3. Project files"

$requiredFiles = @(
  "package.json",
  "package-lock.json",
  "config.json",
  "params_template.csv",
  "runner.js",
  "extract-params.js",
  "save-session.js",
  "install.ps1",
  "START-OPTIMIZER.bat",
  "electron\main.js",
  "electron\preload.js",
  "electron\renderer.js",
  "electron\index.html",
  "electron\styles.css"
)

foreach ($f in $requiredFiles) {
  $full = Join-Path $ScriptDir $f
  if (Test-Path $full) {
    Pass "Found $f"
  } else {
    Fail "Missing $f" "Re-download the ZIP and extract all files"
  }
}

# package.json is parseable JSON
try {
  $pkg = Get-Content "$ScriptDir\package.json" -Raw | ConvertFrom-Json
  Pass "package.json is valid JSON (v$($pkg.version))"
} catch {
  Fail "package.json is not valid JSON" "File may be corrupted - re-download the ZIP"
}

# config.json is parseable JSON
try {
  $null = Get-Content "$ScriptDir\config.json" -Raw | ConvertFrom-Json
  Pass "config.json is valid JSON"
} catch {
  Fail "config.json is not valid JSON" "File may be corrupted - re-download the ZIP"
}

# ================================================================
# SECTION 4 - npm install (node_modules)
# ================================================================
Section "4. npm install (dependencies)"

$nm = "$ScriptDir\node_modules"

if (-not (Test-Path $nm)) {
  Write-Host "  [....] node_modules not found - running npm install now..." -ForegroundColor Yellow
  Set-Location $ScriptDir
  & npm install 2>&1 | ForEach-Object { Write-Host "          $_" -ForegroundColor Gray }
}

$requiredModules = @("playwright", "csv-parser", "csv-writer")
foreach ($mod in $requiredModules) {
  if (Test-Path "$nm\$mod") {
    Pass "npm module '$mod' installed"
  } else {
    Fail "npm module '$mod' missing" "Run: npm install"
  }
}

# electron is a dev dep and may be absent under NODE_ENV=production
if (Test-Path "$nm\electron") {
  Pass "npm module 'electron' installed"
} else {
  Warn "npm module 'electron' not in node_modules" "Run: npm install (without NODE_ENV=production)"
}

# ================================================================
# SECTION 5 - Playwright / Chromium
# ================================================================
Section "5. Playwright Chromium browser"

# Clear any env override so Playwright installs to (and checks) its standard location
$env:PLAYWRIGHT_BROWSERS_PATH = ""
$env:PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = ""

$playwrightDir = "$env:LOCALAPPDATA\ms-playwright"
$chromiumFound = $false
if (Test-Path $playwrightDir) {
  $chromiumDirs = Get-ChildItem $playwrightDir -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue
  if ($chromiumDirs.Count -gt 0) {
    $chromiumFound = $true
    Pass "Chromium browser installed ($($chromiumDirs[-1].Name))"
  }
}

if (-not $chromiumFound) {
  Write-Host "  [....] Chromium not found - running playwright install chromium..." -ForegroundColor Yellow
  Set-Location $ScriptDir
  & node "$ScriptDir\node_modules\playwright\cli.js" install chromium 2>&1 | ForEach-Object { Write-Host "          $_" -ForegroundColor Gray }

  $chromiumDirs = Get-ChildItem $playwrightDir -Directory -Filter "chromium-*" -ErrorAction SilentlyContinue
  if ($chromiumDirs -and $chromiumDirs.Count -gt 0) {
    Pass "Chromium browser installed after fresh install"
  } else {
    Fail "Chromium install failed" "Run manually: node node_modules\playwright\cli.js install chromium"
  }
}

# ================================================================
# SECTION 6 - Launcher scripts
# ================================================================
Section "6. Launcher scripts"

$batPath = "$ScriptDir\START-OPTIMIZER.bat"
if (Test-Path $batPath) {
  $batContent = Get-Content $batPath -Raw
  if ($batContent -match "electron") {
    Pass "START-OPTIMIZER.bat references electron launcher"
  } else {
    Warn "START-OPTIMIZER.bat may be misconfigured" "Check it calls electron correctly"
  }
} else {
  Fail "START-OPTIMIZER.bat not found" "Re-download the ZIP"
}

$electronBin = "$nm\.bin\electron.cmd"
if (Test-Path $electronBin) {
  Pass "Electron binary found at node_modules\.bin\electron.cmd"
} else {
  Warn "Electron binary not at expected path" "Run: npm install (without NODE_ENV=production)"
}

# ================================================================
# SECTION 7 - Node.js syntax check (no browser needed)
# ================================================================
Section "7. Node.js syntax check"

$jsFiles = @(
  "runner.js",
  "extract-params.js",
  "save-session.js",
  "electron\main.js",
  "electron\preload.js",
  "electron\renderer.js"
)

foreach ($f in $jsFiles) {
  $output = & node --check "$ScriptDir\$f" 2>&1
  if ($LASTEXITCODE -eq 0) {
    Pass "$f passes syntax check"
  } else {
    Fail "$f has syntax errors: $output" "File may be corrupted - re-download the ZIP"
  }
}

# ================================================================
# SUMMARY
# ================================================================
Write-Host ""
$line = "=" * 58
Write-Host "  $line"

$total = $PassCount + $FailCount + $WarnCount
if ($FailCount -eq 0 -and $WarnCount -eq 0) {
  Write-Host "  ALL $total CHECKS PASSED - ready to distribute!" -ForegroundColor Green
} elseif ($FailCount -eq 0) {
  Write-Host "  $PassCount/$total passed, $WarnCount warning(s) - nearly ready." -ForegroundColor Yellow
} else {
  Write-Host "  $PassCount passed  |  $FailCount FAILED  |  $WarnCount warnings" -ForegroundColor Red
  Write-Host ""
  Write-Host "  Failed checks:" -ForegroundColor Red
  $Results | Where-Object { $_.Status -eq "FAIL" } | ForEach-Object {
    Write-Host "    * $($_.Check)" -ForegroundColor Red
  }
}

Write-Host "  $line"
Write-Host ""

if ($WarnCount -gt 0) {
  Write-Host "  Warnings:" -ForegroundColor Yellow
  $Results | Where-Object { $_.Status -eq "WARN" } | ForEach-Object {
    Write-Host "    * $($_.Check)" -ForegroundColor Yellow
  }
  Write-Host ""
}

Read-Host "  Press Enter to close"
