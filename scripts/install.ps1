$ErrorActionPreference = "Stop"

$Repo = if ($env:BUNNY_EDGE_SCRIPTS_REPO) { $env:BUNNY_EDGE_SCRIPTS_REPO } else { "zimme/bunny-edge-scripts" }
$Version = if ($env:BUNNY_EDGE_SCRIPTS_VERSION) { $env:BUNNY_EDGE_SCRIPTS_VERSION } else { "latest" }
$InstallDir = if ($env:BUNNY_EDGE_SCRIPTS_INSTALL_DIR) { $env:BUNNY_EDGE_SCRIPTS_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA "Programs\bunny-edge-scripts" }
$Asset = "bunny-edge-scripts-x86_64-pc-windows-msvc.exe"

$BaseUrl = if ($Version -eq "latest") {
  "https://github.com/$Repo/releases/latest/download"
} else {
  "https://github.com/$Repo/releases/download/$Version"
}

$Tmp = New-Item -ItemType Directory -Path (Join-Path ([System.IO.Path]::GetTempPath()) ([System.Guid]::NewGuid().ToString()))
try {
  $BinPath = Join-Path $Tmp.FullName $Asset
  $SumsPath = Join-Path $Tmp.FullName "SHA256SUMS"
  Invoke-WebRequest -Uri "$BaseUrl/$Asset" -OutFile $BinPath
  Invoke-WebRequest -Uri "$BaseUrl/SHA256SUMS" -OutFile $SumsPath

  $Line = Get-Content $SumsPath | Where-Object { $_ -match "\s+$([regex]::Escape($Asset))$" } | Select-Object -First 1
  if (-not $Line) { throw "SHA256SUMS missing entry for $Asset" }
  $Expected = ($Line -split "\s+")[0].ToLowerInvariant()
  $Actual = (Get-FileHash -Path $BinPath -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($Actual -ne $Expected) { throw "Checksum mismatch for $Asset" }

  if ($env:BUNNY_EDGE_SCRIPTS_VERIFY_ATTESTATION -eq "1") {
    gh attestation verify $BinPath --repo $Repo
    if ($LASTEXITCODE -ne 0) { throw "Attestation verification failed" }
  }

  New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
  Copy-Item -Path $BinPath -Destination (Join-Path $InstallDir "bunny-edge-scripts.exe") -Force
  Write-Host "Installed bunny-edge-scripts.exe to $InstallDir"
} finally {
  Remove-Item -Path $Tmp.FullName -Recurse -Force -ErrorAction SilentlyContinue
}
