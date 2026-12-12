# One-time setup of the gateway on a new PC.
# Run from this folder:  powershell -ExecutionPolicy Bypass -File setup.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

Write-Host "== Server room gateway: setup ==" -ForegroundColor Cyan

# 1. Node.js
$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node) {
    Write-Host "Node.js is not installed." -ForegroundColor Red
    Write-Host "Install Node.js LTS from https://nodejs.org (or: winget install OpenJS.NodeJS.LTS), reopen PowerShell and run setup.ps1 again."
    exit 1
}
Write-Host ("Node.js " + (node -v))

# 2. Path length warning (node_modules has deep folders)
if ($PSScriptRoot.Length -gt 80) {
    Write-Host "WARNING: the folder path is long ($($PSScriptRoot.Length) chars). If npm fails, move the folder to e.g. C:\iot\gateway" -ForegroundColor Yellow
}

# 3. Packages (exact versions from package-lock.json)
Write-Host "Installing packages (npm ci)..."
npm ci --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { Write-Host "npm ci failed" -ForegroundColor Red; exit 1 }

# 4. Local config
if (-not (Test-Path config.json)) {
    Copy-Item config.example.json config.json
    # random MQTT password for this PC
    $pw = -join ((48..57) + (97..122) | Get-Random -Count 16 | ForEach-Object { [char]$_ })
    (Get-Content config.json -Raw).Replace('"change-me"', '"' + $pw + '"') | Set-Content config.json -Encoding ascii
    Write-Host "Created config.json (random MQTT password generated)."
}

# 5. Show COM ports so the user can put the right one into config.json
Write-Host ""
Write-Host "Serial ports on this PC:" -ForegroundColor Cyan
$ports = Get-CimInstance Win32_PnPEntity | Where-Object { $_.Name -match '\(COM\d+\)' } | Select-Object -ExpandProperty Name
if ($ports) { $ports | ForEach-Object { "  $_" } } else { "  (none found - connect the Arduino / pair HC-06)" }
Write-Host ""
Write-Host "Next: open config.json, set SERIAL_PORT (e.g. COM5), then run start.bat" -ForegroundColor Green
