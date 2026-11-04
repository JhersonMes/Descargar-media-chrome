# Registra el complemento yt-dlp en Chrome y Edge (solo para tu usuario, sin admin).
# Uso: .\install.ps1            -> instalar
#      .\install.ps1 -Uninstall -> quitar
param([switch]$Uninstall)

$name = 'com.mediagrabber.ytdlp'
$extensionId = 'mhkijggafmdakenchgfocllbonpgbcac'
$manifestPath = Join-Path $PSScriptRoot "$name.json"
$keys = @(
  "HKCU:\Software\Google\Chrome\NativeMessagingHosts\$name",
  "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name"
)

if ($Uninstall) {
  $keys | ForEach-Object { Remove-Item $_ -Force -ErrorAction SilentlyContinue }
  Remove-Item $manifestPath -Force -ErrorAction SilentlyContinue
  Write-Host 'Complemento eliminado.'
  return
}

@{
  name = $name
  description = 'Media Grabber - descargas con yt-dlp'
  path = 'host.bat'
  type = 'stdio'
  allowed_origins = @("chrome-extension://$extensionId/")
} | ConvertTo-Json | Set-Content -Path $manifestPath -Encoding ASCII

foreach ($k in $keys) {
  New-Item -Path $k -Force | Out-Null
  Set-ItemProperty -Path $k -Name '(default)' -Value $manifestPath
}
Write-Host "Complemento registrado: $manifestPath" -ForegroundColor Green

$missing = @()
if (-not (Get-Command yt-dlp -ErrorAction SilentlyContinue) -and -not (Test-Path "$PSScriptRoot\yt-dlp.exe")) { $missing += 'yt-dlp.yt-dlp' }
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue) -and -not (Test-Path "$PSScriptRoot\ffmpeg.exe")) { $missing += 'Gyan.FFmpeg' }

if ($missing) {
  Write-Host "`nFalta: $($missing -join ', ')" -ForegroundColor Yellow
  $answer = Read-Host 'Instalar ahora con winget? (s/n)'
  if ($answer -match '^[sSyY]') {
    foreach ($id in $missing) { winget install --id $id -e --accept-source-agreements --accept-package-agreements }
  } else {
    Write-Host 'Instálalos luego con:'
    $missing | ForEach-Object { Write-Host "  winget install $_" }
  }
} else {
  Write-Host 'yt-dlp y ffmpeg encontrados.' -ForegroundColor Green
}
Write-Host "`nReinicia Chrome para que detecte el complemento."
