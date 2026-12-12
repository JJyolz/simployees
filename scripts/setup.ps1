# One-time setup: checks the computer, installs the project's packages, builds the web app,
# and offers to pull the local model. No global installs, no admin rights, no PATH or registry changes.
param([switch]$SkipModelPull)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$model = 'qwen2.5:7b'

Write-Host '== 1. Checking this computer =='
# --before-install: missing packages are not a failure yet, because step 2 installs them
node scripts\doctor.mjs --before-install
if ($LASTEXITCODE -ne 0) { Write-Host 'Fix the FAIL items above, then run setup again.' -ForegroundColor Red; exit 1 }

Write-Host "`n== 2. Installing packages (npm ci) =="
npm ci
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "`n== 3. Building the web app =="
npm run build
if ($LASTEXITCODE -ne 0) { exit 1 }

Write-Host "`n== 4. Local model =="
$have = $false
if (Get-Command ollama -ErrorAction SilentlyContinue) {
  # PS 5.1 turns a native command's stderr into a terminating error under 'Stop'; Ollama not running must just mean "not pulled"
  $ErrorActionPreference = 'Continue'
  $listed = @(ollama list 2>$null | ForEach-Object { ($_ -split '\s+')[0] })
  $ErrorActionPreference = 'Stop'
  $have = $listed -contains $model
  if ($have) {
    Write-Host "$model is already pulled."
  } else {
    $answer = if ($SkipModelPull) { 'n' } else { Read-Host "Download $model now with 'ollama pull $model'? It is several GB. [y/N]" }
    if ($answer -match '^(y|yes)$') { ollama pull $model } else { Write-Host "Skipped. Later, run: ollama pull $model" }
  }
} else {
  Write-Host "Ollama is not installed. It is only needed for local employees. Get it at https://ollama.com, then run: ollama pull $model"
}

Write-Host "`nSetup done. Start Simployees with: scripts\start.cmd   (or: npm start)"
