# Starts Simployees: builds the web app if needed, starts the server, waits until it answers, opens the browser.
# SIMPLOYEES_PORT and SIMPLOYEES_DATA_DIR (if set) are passed to the server. Close this window or press Ctrl+C to stop.
param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
try { $Host.UI.RawUI.WindowTitle = 'Simployees' } catch { }  # the console window's title; harmless where it cannot be set
Set-Location (Join-Path $PSScriptRoot '..')

$port = if ($env:SIMPLOYEES_PORT) { $env:SIMPLOYEES_PORT } else { '4317' }
$url = "http://127.0.0.1:$port"

function Test-Health {
  try { return (Invoke-RestMethod -Uri "$url/api/health" -TimeoutSec 2).ok -eq $true } catch { return $false }
}

if (Test-Health) {
  Write-Host "Simployees is already running at $url"
  if (-not $NoBrowser) { Start-Process $url }
  exit 0
}

if (-not (Test-Path 'node_modules\tsx')) {
  Write-Host 'Packages are not installed. Run: npm run setup' -ForegroundColor Red
  exit 1
}
$dist = 'apps\web\dist\index.html'
$stale = -not (Test-Path $dist)
if (-not $stale) {
  # after an update the old build would show the old app: rebuild when any web or shared source is newer
  $built = (Get-Item $dist).LastWriteTime
  $newer = Get-ChildItem 'apps\web\src', 'apps\web\public', 'apps\web\index.html', 'packages\shared\src' -Recurse -File |
    Where-Object { $_.LastWriteTime -gt $built } | Select-Object -First 1
  $stale = $null -ne $newer
}
if ($stale) {
  Write-Host 'Building the web app (it is missing or older than the code)...'
  npm run build
  if ($LASTEXITCODE -ne 0) { Write-Host 'The build failed.' -ForegroundColor Red; exit 1 }
}

Write-Host "Starting Simployees on $url ..."
$server = Start-Process -FilePath 'node' -ArgumentList 'node_modules\tsx\dist\cli.mjs', 'apps\server\src\main.ts' -NoNewWindow -PassThru
$null = $server.Handle # keeps ExitCode readable on Windows PowerShell 5.1
try {
  $ready = $false
  for ($i = 0; $i -lt 60 -and -not $server.HasExited; $i++) {
    if (Test-Health) { $ready = $true; break }
    Start-Sleep -Milliseconds 500
  }
  if (-not $ready) {
    Write-Host 'The server did not start. Run: npm run doctor' -ForegroundColor Red
    exit 1
  }
  Write-Host "Simployees is ready at $url   (close this window or press Ctrl+C to stop)"
  if (-not $NoBrowser) { Start-Process $url }
  $server.WaitForExit()
  exit $server.ExitCode
} finally {
  if (-not $server.HasExited) { taskkill /T /F /PID $server.Id | Out-Null }
}
