# Complemento nativo: Chrome lo ejecuta y habla con él por stdin/stdout
# (mensajes JSON precedidos de su longitud en 4 bytes). Usa yt-dlp para descargar.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
$utf8 = New-Object System.Text.UTF8Encoding $false

function Read-Exactly($n) {
  $buf = New-Object byte[] $n
  $off = 0
  while ($off -lt $n) {
    $r = $stdin.Read($buf, $off, $n - $off)
    if ($r -le 0) { return $null }
    $off += $r
  }
  return , $buf
}

function Read-Msg {
  $len = Read-Exactly 4
  if (-not $len) { return $null }
  $body = Read-Exactly ([BitConverter]::ToInt32($len, 0))
  return $utf8.GetString($body) | ConvertFrom-Json
}

function Send-Msg($obj) {
  $bytes = $utf8.GetBytes(($obj | ConvertTo-Json -Compress -Depth 6))
  $stdout.Write([BitConverter]::GetBytes($bytes.Length), 0, 4)
  $stdout.Write($bytes, 0, $bytes.Length)
  $stdout.Flush()
}

# Busca un ejecutable en el PATH, junto a este script o en las carpetas de winget.
function Find-Tool($name) {
  $local = Join-Path $PSScriptRoot "$name.exe"
  if (Test-Path $local) { return $local }
  $cmd = Get-Command $name -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($cmd) { return $cmd.Source }
  $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WinGet'
  foreach ($dir in @("$winget\Links", "$winget\Packages")) {
    if (Test-Path $dir) {
      $found = Get-ChildItem $dir -Recurse -Filter "$name.exe" -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($found) { return $found.FullName }
    }
  }
  return $null
}

function Quote($a) {
  $a = [string]$a
  '"' + (($a -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}

function Start-Tool($exe, $argList) {
  $psi = New-Object System.Diagnostics.ProcessStartInfo $exe
  $psi.Arguments = ($argList | ForEach-Object { Quote $_ }) -join ' '
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.StandardOutputEncoding = $utf8
  $psi.StandardErrorEncoding = $utf8
  return [System.Diagnostics.Process]::Start($psi)
}

function Get-ErrorText($stderr) {
  $lines = $stderr -split "`r?`n" | Where-Object { $_ -match 'ERROR' }
  if ($lines) { return ($lines | Select-Object -Last 1) -replace '^ERROR:\s*', '' }
  $last = ($stderr.Trim() -split "`r?`n" | Select-Object -Last 1)
  if ($last) { return $last } else { return 'yt-dlp terminó con error' }
}

function Get-DownloadsDir($subfolder) {
  $dir = $null
  try { $dir = (New-Object -ComObject Shell.Application).NameSpace('shell:Downloads').Self.Path } catch {}
  if (-not $dir) { $dir = Join-Path $env:USERPROFILE 'Downloads' }
  if ($subfolder) { $dir = Join-Path $dir $subfolder }
  return $dir
}

$ytdlp = Find-Tool 'yt-dlp'
$ffmpeg = Find-Tool 'ffmpeg'
$base = @('--no-playlist', '--no-warnings', '--encoding', 'utf-8')
if ($ffmpeg) { $base += @('--ffmpeg-location', $ffmpeg) }

$msg = Read-Msg
if (-not $msg) { exit 0 }

try {
  if ($msg.cmd -eq 'remux') {
    # Cambia el contenedor .ts -> .mp4/.m4a sin recodificar y borra el original.
    if (-not $ffmpeg) { throw 'ffmpeg no está instalado. Ejecuta: winget install Gyan.FFmpeg' }
    $src = [string]$msg.path
    $dir = Split-Path $src
    $name = [IO.Path]::GetFileNameWithoutExtension($src)
    $out = Join-Path $dir "$name.$($msg.ext)"
    $i = 1
    while (Test-Path -LiteralPath $out) { $out = Join-Path $dir "$name ($i).$($msg.ext)"; $i++ }
    $p = Start-Tool $ffmpeg @('-hide_banner', '-loglevel', 'error', '-i', $src, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', $out)
    $errTask = $p.StandardError.ReadToEndAsync()
    $p.StandardOutput.ReadToEnd() | Out-Null
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) {
      Remove-Item -LiteralPath $out -Force -ErrorAction SilentlyContinue
      throw (Get-ErrorText $errTask.Result)
    }
    Remove-Item -LiteralPath $src -Force
    Send-Msg @{ ok = $true; file = $out }
    exit 0
  }

  if (-not $ytdlp) { throw 'yt-dlp no está instalado. Ejecuta: winget install yt-dlp.yt-dlp' }

  switch ($msg.cmd) {
    'ping' {
      $p = Start-Tool $ytdlp @('--version')
      $version = $p.StandardOutput.ReadToEnd().Trim()
      $p.WaitForExit()
      Send-Msg @{ ok = $true; version = $version; ffmpeg = [bool]$ffmpeg }
    }

    'info' {
      $p = Start-Tool $ytdlp ($base + @('-J', $msg.url))
      $errTask = $p.StandardError.ReadToEndAsync()
      $json = $p.StandardOutput.ReadToEnd()
      $p.WaitForExit()
      if ($p.ExitCode -ne 0) { throw (Get-ErrorText $errTask.Result) }
      $info = $json | ConvertFrom-Json
      if (-not $info.formats) { throw 'No hay un video en esta página. Abre un video concreto.' }
      $heights = @($info.formats | Where-Object { $_.vcodec -ne 'none' -and $_.height } |
        ForEach-Object { [int]$_.height } | Sort-Object -Unique -Descending)
      Send-Msg @{
        ok = $true; title = $info.title; duration = $info.duration; thumbnail = $info.thumbnail
        site = $info.extractor_key; heights = $heights; ffmpeg = [bool]$ffmpeg
      }
    }

    'download' {
      $q = [string]$msg.quality
      $fmt = [string]$msg.format
      $ytArgs = $base + @(
        '--newline', '--progress',
        '--progress-template', 'download:PROG %(progress._percent_str)s|%(progress._speed_str)s',
        '--print', 'after_move:FILE %(filepath)s',
        '-P', (Get-DownloadsDir $msg.subfolder),
        '-o', '%(title).150B.%(ext)s'
      )
      if ($q -eq 'audio') {
        if ($ffmpeg) { $ytArgs += @('-f', 'ba/b', '-x', '--audio-format', $fmt) }
        else { $ytArgs += @('-f', 'ba[ext=m4a]/ba/b') }
      } else {
        $sort = if ($q -eq 'lowest') { '+res' } elseif ($q -match '^\d+$') { "res:$q" } else { 'res' }
        if ($ffmpeg) {
          if ($fmt -eq 'mp4') { $sort += ',ext:mp4:m4a' } elseif ($fmt -eq 'webm') { $sort += ',ext:webm:webm' }
          $ytArgs += @('-f', 'bv*+ba/b', '-S', $sort, '--merge-output-format', $fmt)
        } else {
          # Sin ffmpeg no se pueden unir video y audio: solo formatos que ya traen ambos.
          $ytArgs += @('-f', 'b', '-S', $sort)
        }
      }
      $ytArgs += $msg.url

      $p = Start-Tool $ytdlp $ytArgs
      $errTask = $p.StandardError.ReadToEndAsync()
      $file = $null
      $last = [DateTime]::MinValue
      while ($null -ne ($line = $p.StandardOutput.ReadLine())) {
        if ($line -match '^PROG\s*([\d.]+)%\|\s*(.*)$') {
          $now = [DateTime]::Now
          $pct = [double]$Matches[1]
          if (($now - $last).TotalMilliseconds -ge 300 -or $pct -ge 100) {
            $last = $now
            Send-Msg @{ type = 'progress'; percent = [math]::Floor($pct); speed = $Matches[2].Trim() }
            if ($pct -ge 100) { Send-Msg @{ type = 'processing' } }
          }
        } elseif ($line -match '^FILE (.+)$') {
          $file = $Matches[1]
        }
      }
      $p.WaitForExit()
      if ($p.ExitCode -ne 0) { throw (Get-ErrorText $errTask.Result) }
      Send-Msg @{ type = 'done'; ok = $true; file = $file }
    }

    default { throw "Comando desconocido: $($msg.cmd)" }
  }
} catch {
  Send-Msg @{ type = 'error'; ok = $false; error = $_.Exception.Message }
}
