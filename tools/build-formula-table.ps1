param([string]$ListPath, [string]$OutPath, [int]$Limit = 0)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($t, $rt) { $m = $asTaskGeneric.MakeGenericMethod($rt); $n = $m.Invoke($null, @($t)); $n.Wait(-1) | Out-Null; $n.Result }
[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder,Windows.Storage,ContentType=WindowsRuntime] | Out-Null
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
Write-Host ("OCR lang: " + $engine.RecognizerLanguage.LanguageTag)

$FW_DOT = [char]0xFF0E
$FW_COMMA = [char]0xFF0C
$FW_MINUS = [char]0xFF0D
$EM_DASH = [char]0x2014
$PERMILLE = [char]0x2030
$FW_PERCENT = [char]0xFF05
$tmp = Join-Path $env:TEMP "umi_formula_tmp.png"
$big = Join-Path $env:TEMP "umi_formula_big.png"

$urls = (Get-Content -Raw $ListPath | ConvertFrom-Json)
if ($Limit -gt 0) { $urls = @($urls | Select-Object -First $Limit) }
Write-Host ("TODO: " + $urls.Count)

function Fix-OcrText([string]$raw) {
  $t = $raw.Trim()
  $t = $t -replace "[!|``'\[\]{}]", ''
  $t = $t.Replace($FW_DOT, '.').Replace($FW_COMMA, ',').Replace($FW_MINUS, '-').Replace($EM_DASH, '-')
  $t = $t.Replace($PERMILLE, '%').Replace($FW_PERCENT, '%')
  $t = $t -replace '\s+', ''
  $t = $t -replace '(?<=\d)[oO](?=\d)', '0'
  $t = $t -replace '^[.:;]', ''
  return $t
}

$results = New-Object System.Collections.Generic.List[object]
$i = 0
foreach ($u in $urls) {
  $i++
  try {
    Invoke-WebRequest -Uri $u -OutFile $tmp -UseBasicParsing -TimeoutSec 20
    $img = [System.Drawing.Image]::FromFile($tmp)
    $scale = 8
    $w = [Math]::Max(64, $img.Width * $scale)
    $h = [Math]::Max(24, $img.Height * $scale)
    $bmp = New-Object System.Drawing.Bitmap($w, $h)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.Clear([System.Drawing.Color]::White)
    $g.DrawImage($img, 0, 0, $w, $h)
    $g.Dispose(); $img.Dispose()
    $bmp.Save($big, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
    $f = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($big)) ([Windows.Storage.StorageFile])
    $s = Await ($f.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $d = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($s)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $b = Await ($d.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $r = Await ($engine.RecognizeAsync($b)) ([Windows.Media.Ocr.OcrResult])
    $text = Fix-OcrText $r.Text
    $results.Add([pscustomobject]@{ url = $u; text = $text })
  } catch {
    $results.Add([pscustomobject]@{ url = $u; text = ""; err = $_.Exception.Message })
  }
  if ($i % 50 -eq 0) { Write-Host ("  progress " + $i + "/" + $urls.Count) }
}
$results | ConvertTo-Json -Depth 3 | Set-Content -Path $OutPath -Encoding UTF8
Write-Host ("done: " + $results.Count)