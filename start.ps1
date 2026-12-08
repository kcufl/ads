param(
  [switch]$Fake,
  [switch]$NoBuild,
  [switch]$NoBrowser,
  [int]$Port = 4170
)

$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

if (-not $NoBuild) {
  if (-not (Test-Path "apps\web\dist\index.html") -or -not (Test-Path "apps\bridge\dist\index.js")) {
    Write-Host "[ADS] Building workspace..." -ForegroundColor Cyan
    pnpm build
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
  }
}

$env:ADS_PORT = "$Port"
if ($Fake) {
  $env:ADS_USE_FAKE_ADAPTERS = "1"
  Write-Host "[ADS] Starting Bridge in FAKE ADAPTER mode on http://127.0.0.1:$Port" -ForegroundColor Yellow
} else {
  $env:ADS_USE_FAKE_ADAPTERS = "0"
  Write-Host "[ADS] Starting Bridge in REAL CLI mode on http://127.0.0.1:$Port" -ForegroundColor Green
}

$opened = $false
node apps\bridge\dist\index.js | ForEach-Object {
  $line = $_
  Write-Host $line
  if (-not $NoBrowser -and -not $opened -and $line -match "(http://127\.0\.0\.1:$Port/#token=[a-f0-9]+)") {
    $url = $Matches[1]
    $opened = $true
    Write-Host "[ADS] Opening browser: $url" -ForegroundColor Cyan
    Start-Process $url
  }
}
