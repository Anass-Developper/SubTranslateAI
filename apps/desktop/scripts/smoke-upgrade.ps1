# Manual installer upgrade only. Never run on a daily PC.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_OS -ne 'Windows' -or -not $env:RUNNER_TEMP) {
  throw 'This installer upgrade check requires a disposable Windows Actions runner.'
}

$version = (Get-Content 'apps/desktop/package.json' -Raw | ConvertFrom-Json).version
if ([version]$version -le [version]'1.1.13') {
  throw 'The preview must be newer than the stable fixture.'
}
$candidate = (Get-Item "release/desktop/SubTranslateAI-Setup-$version.exe").FullName
$base = Join-Path $env:RUNNER_TEMP ([Guid]::NewGuid().ToString())
$install = Join-Path $base 'installed'
$profileDirectory = Join-Path $base 'profile'
$stable = Join-Path $base 'SubTranslateAI-Setup-1.1.13.exe'
$exe = Join-Path $install 'SubTranslateAI.exe'
$api = 'http://127.0.0.1:47831'
$preferences = Join-Path $profileDirectory 'preferences.json'
$database = Join-Path $profileDirectory 'subtitles.db'
$extension = Join-Path $profileDirectory 'extension/manifest.json'

function Assert-PortFree {
  if (Get-NetTCPConnection -LocalPort 47831 -State Listen -ErrorAction SilentlyContinue) {
    throw 'The application port is already in use.'
  }
}

function Install-Version([string]$InstallerPath, [string]$ExpectedVersion) {
  Assert-PortFree
  $setup = Start-Process -FilePath $InstallerPath -ArgumentList "/S /D=$install" -PassThru
  try {
    if (-not $setup.WaitForExit(90000)) { throw 'The setup timed out.' }
    if ($setup.ExitCode -ne 0) { throw "Setup failed with exit code $($setup.ExitCode)." }
  } finally {
    if (-not $setup.HasExited) { Stop-Process -Id $setup.Id -Force -ErrorAction SilentlyContinue }
    $setup.Dispose()
  }
  $actual = [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion
  # Windows PE resources commonly append a zero revision to the package version.
  if ($actual -ne $ExpectedVersion -and $actual -ne "$ExpectedVersion.0") {
    throw "Expected installed version $ExpectedVersion; found $actual."
  }
}

function Test-InstalledApplication([scriptblock]$Assertions) {
  Assert-PortFree
  $app = Start-Process -FilePath $exe -ArgumentList '--smoke-test' -PassThru
  try {
    $health = $null
    $deadline = (Get-Date).AddSeconds(50)
    do {
      $app.Refresh()
      if ($app.HasExited) { throw "Application exited early with code $($app.ExitCode)." }
      try {
        $health = Invoke-RestMethod -Uri "$api/health" -TimeoutSec 2
      } catch {
        $health = $null
      }
      if ($health.status -eq 'ok' -and $app.MainWindowHandle -ne 0) { break }
      Start-Sleep -Milliseconds 400
    } while ((Get-Date) -lt $deadline)
    if ($health.status -ne 'ok' -or $health.database -ne 'ok' -or
        $health.provider -ne 'ollama' -or $app.MainWindowHandle -eq 0) {
      throw 'The application window, local API or SQLite is not ready.'
    }
    if (-not (Test-Path $database -PathType Leaf)) { throw 'The profile database is missing.' }
    $manifest = Get-Content -LiteralPath $extension -Raw | ConvertFrom-Json
    $bundled = Join-Path $install 'resources/extension/manifest.json'
    if ($manifest.manifest_version -ne 3 -or
        (Get-FileHash $extension).Hash -ne (Get-FileHash $bundled).Hash) {
      throw 'The installed extension was not copied into the existing profile.'
    }
    & $Assertions
  } finally {
    if (-not $app.HasExited) {
      $null = $app.CloseMainWindow()
      if (-not $app.WaitForExit(5000)) { Stop-Process -Id $app.Id -Force -ErrorAction SilentlyContinue }
    }
    $app.Dispose()
  }
}

New-Item -ItemType Directory -Path $profileDirectory | Out-Null
$env:SUBTRANSLATE_SMOKE_DATA_DIR = $profileDirectory
Remove-Item Env:SUBTRANSLATE_SMOKE_PORT -ErrorAction SilentlyContinue
try {
  Assert-PortFree
  # The SHA-256 is pinned from the official GitHub release asset digest.
  # Fail closed: never execute a changed or unverified download.
  $sha256 = '89d0b01061d8df178989e28c80b17da165d79d3fd6696b503208c023d42ba3c3'
  Invoke-WebRequest -Uri 'https://github.com/Anass-Developper/SubTranslateAI-releases/releases/download/v1.1.13/SubTranslateAI-Setup-1.1.13.exe' -OutFile $stable -TimeoutSec 180
  if ((Get-FileHash -LiteralPath $stable -Algorithm SHA256).Hash.ToLowerInvariant() -ne $sha256) {
    throw 'The official v1.1.13 installer does not match the pinned SHA-256.'
  }
  Write-Output 'Verified: official v1.1.13 installer matches its pinned release digest.'

  # The profile is synthetic and both runs share it. No updater is contacted.
  Set-Content -LiteralPath $preferences -Value '{"automaticUpdates":false,"launchAtLogin":false,"interfaceLanguage":"en"}' -Encoding utf8NoBOM
  Install-Version $stable '1.1.13'
  Test-InstalledApplication {
    $body = '{"memoryCacheEntries":731}'
    $saved = Invoke-RestMethod -Uri "$api/settings" -Method Put -ContentType 'application/json' -Body $body -TimeoutSec 5
    if ($saved.memoryCacheEntries -ne 731) { throw 'Stable did not persist the fixture setting.' }
  }
  Write-Output 'Verified: installed v1.1.13 started and saved a synthetic setting through its SQLite API.'

  Install-Version $candidate $version
  Test-InstalledApplication {
    $prefs = Get-Content -LiteralPath $preferences -Raw | ConvertFrom-Json
    $settings = Invoke-RestMethod -Uri "$api/settings" -TimeoutSec 5
    if ($prefs.interfaceLanguage -ne 'en' -or $prefs.automaticUpdates -ne $false -or
        $settings.memoryCacheEntries -ne 731) {
      throw 'The upgraded application did not retain the old preferences and SQLite setting.'
    }
  }
  Write-Output "Verified: in-place installer upgrade v1.1.13 -> $version retained desktop preferences, a SQLite setting, and the bundled extension."
} finally {
  Remove-Item Env:SUBTRANSLATE_SMOKE_DATA_DIR -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $base -Recurse -Force -ErrorAction SilentlyContinue
}
