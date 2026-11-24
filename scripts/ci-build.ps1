# Build MSI and NSIS. Sign only when the matching GitHub secret is present.
# Never print certificate bytes, passwords, or the updater private key.
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root

function Test-Present([string]$Value) {
  return -not [string]::IsNullOrWhiteSpace($Value)
}

$signUpdater = Test-Present $env:TAURI_SIGNING_PRIVATE_KEY
if (-not $signUpdater) {
  Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
  Write-Host "Updater signature: skipped (TAURI_SIGNING_PRIVATE_KEY not set). No .sig files."
} else {
  if (-not (Test-Present $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD)) {
    Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
  }
  Write-Host "Updater signature: enabled."
}

$thumb = $null
$pfx = $null
try {
  if (Test-Present $env:WINDOWS_CERTIFICATE) {
    if (-not (Test-Present $env:WINDOWS_CERTIFICATE_PASSWORD)) {
      throw "WINDOWS_CERTIFICATE is set but WINDOWS_CERTIFICATE_PASSWORD is empty."
    }
    $pfx = Join-Path $env:RUNNER_TEMP "agent-desk-codesign.pfx"
    $raw = $env:WINDOWS_CERTIFICATE.Trim()
    if ($raw -match "BEGIN") {
      $pem = Join-Path $env:RUNNER_TEMP "agent-desk-codesign.pem.txt"
      Set-Content -Path $pem -Value $raw -Encoding ascii
      & certutil -decode $pem $pfx | Out-Null
      Remove-Item $pem -Force
    } else {
      $bytes = [Convert]::FromBase64String($raw)
      [System.IO.File]::WriteAllBytes($pfx, $bytes)
    }
    $secure = ConvertTo-SecureString -String $env:WINDOWS_CERTIFICATE_PASSWORD -Force -AsPlainText
    $imported = Import-PfxCertificate -FilePath $pfx -CertStoreLocation Cert:\CurrentUser\My -Password $secure
    $thumb = $imported.Thumbprint
    Write-Host "Authenticode: enabled."
  } else {
    Write-Host "Authenticode: skipped (WINDOWS_CERTIFICATE not set). Installers stay unsigned."
  }

  $bundle = @{ createUpdaterArtifacts = [bool]$signUpdater }
  if ($thumb) {
    $bundle.windows = @{
      certificateThumbprint = $thumb
      digestAlgorithm = "sha256"
      timestampUrl = "http://timestamp.digicert.com"
    }
  }
  $overlayPath = Join-Path $env:RUNNER_TEMP "agent-desk-tauri-overlay.json"
  @{ bundle = $bundle } | ConvertTo-Json -Depth 6 | Set-Content -Path $overlayPath -Encoding utf8
  Write-Host "Building MSI and NSIS."
  & npm exec tauri -- build --bundles msi,nsis --config $overlayPath
  if ($LASTEXITCODE -ne 0) { throw "tauri build failed with exit $LASTEXITCODE" }

  Get-ChildItem -Path "src-tauri\target\release\bundle" -Recurse -Include *.msi, *.exe, *.sig | ForEach-Object {
    "{0}`t{1}" -f $_.Length, $_.Name
  }
}
finally {
  if ($pfx -and (Test-Path $pfx)) { Remove-Item $pfx -Force }
}
