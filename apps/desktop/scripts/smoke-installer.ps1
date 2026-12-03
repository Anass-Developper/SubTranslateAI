# Intended for a clean, disposable Windows runner. Do not use on a daily PC.
param([switch]$IncludeTranslation)

$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows') {
  throw 'This smoke test installs the app and must run on a disposable Windows CI runner.'
}

$version = (Get-Content 'apps/desktop/package.json' -Raw | ConvertFrom-Json).version
$directory = 'release/desktop'
$name = "SubTranslateAI-Setup-$version.exe"
$installer = Get-Item (Join-Path $directory $name)
$hash = (Get-FileHash $installer.FullName -Algorithm SHA256).Hash.ToLowerInvariant()

$base = Join-Path $env:RUNNER_TEMP ([Guid]::NewGuid().ToString())
$install = Join-Path $base 'installed'
$profileDirectory = Join-Path $base 'profile'
New-Item -ItemType Directory -Path $profileDirectory | Out-Null
$ports = @(47831)
if ($IncludeTranslation) {
  $ports += @(11434, 47832)
  if (Test-Path (Join-Path $env:LOCALAPPDATA 'Programs/Ollama/ollama.exe')) {
    throw 'The end-to-end check needs a runner without a preinstalled Ollama.'
  }
  $env:SUBTRANSLATE_SMOKE_PORT = '47832'
  $env:OLLAMA_HOST = '127.0.0.1:11434'
  $env:OLLAMA_MODELS = Join-Path $base 'models'
}
if (Get-NetTCPConnection -LocalPort $ports -State Listen -ErrorAction SilentlyContinue) {
  throw 'Another process is already listening on a port needed for this smoke test.'
}
$setup = Start-Process -FilePath $installer.FullName -ArgumentList "/S /D=$install" -PassThru
if (-not $setup.WaitForExit(90000)) {
  Stop-Process -Id $setup.Id -Force -ErrorAction SilentlyContinue
  throw 'Windows setup did not exit within 90 seconds.'
}
if ($setup.ExitCode -ne 0) { throw "Windows setup failed with exit code $($setup.ExitCode)." }

$exe = Join-Path $install 'SubTranslateAI.exe'
if (-not (Test-Path $exe -PathType Leaf)) { throw 'Installed SubTranslateAI.exe is missing.' }

$env:SUBTRANSLATE_SMOKE_DATA_DIR = $profileDirectory
$app = Start-Process -FilePath $exe -ArgumentList '--smoke-test' -PassThru
try {
  $health = $null
  $deadline = (Get-Date).AddSeconds(30)
  do {
    if ($app.HasExited) { throw "SubTranslateAI exited with code $($app.ExitCode)." }
    try {
      $health = Invoke-RestMethod -Uri 'http://127.0.0.1:47831/health' -TimeoutSec 2
    } catch {
      Start-Sleep -Milliseconds 500
    }
  } until ($null -ne $health -or (Get-Date) -ge $deadline)

  if ($health.status -ne 'ok' -or $health.database -ne 'ok' -or $health.provider -ne 'ollama') {
    throw 'The packaged local service did not start with SQLite and the Ollama provider.'
  }
  $windowDeadline = (Get-Date).AddSeconds(12)
  do {
    $app.Refresh()
    if ($app.HasExited) { throw "SubTranslateAI exited with code $($app.ExitCode)." }
    if ($app.MainWindowHandle -ne 0) { break }
    Start-Sleep -Milliseconds 300
  } while ((Get-Date) -lt $windowDeadline)
  if ($app.MainWindowHandle -eq 0) { throw 'No application window was visible after startup.' }
  $manifest = Get-Content (Join-Path $profileDirectory 'extension/manifest.json') -Raw | ConvertFrom-Json
  if ($manifest.manifest_version -ne 3) { throw 'The bundled browser extension was not copied correctly.' }
  Write-Output 'Verified: installer, desktop window, loopback API, SQLite and bundled browser extension.'
  if ($IncludeTranslation) {
    node apps/desktop/scripts/smoke-translation.mjs $base
    if ($LASTEXITCODE -ne 0) { throw 'Installed app translation smoke test failed.' }
  }
  Set-Content -Path (Join-Path $directory 'SHA256SUMS.txt') -Value "$hash  $name" -Encoding ascii
} finally {
  if (-not $app.HasExited) {
    $null = $app.CloseMainWindow()
    if (-not $app.WaitForExit(5000)) { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue }
  }
}
