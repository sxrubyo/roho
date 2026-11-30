$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function Await-Result($op, $type) {
  $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op))
  $task.GetAwaiter().GetResult()
}
$bytes = [Convert]::FromBase64String([Console]::In.ReadToEnd())
$stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
$out = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($stream)
$out.Write($bytes,0,$bytes.Length)
$out.Flush()
$stream.Seek(0)
$decoder = Await-Result ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await-Result ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap,Windows.Graphics.Imaging,ContentType=WindowsRuntime])
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
$result = Await-Result ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult,Windows.Foundation,ContentType=WindowsRuntime])
$raster = [Drawing.Bitmap]::new([IO.MemoryStream]::new($bytes))
$rows = foreach($line in $result.Lines) {
  $rect = @($line.Words.BoundingRect)[0]
  $x = [int]$rect.X
  $y = [int]($rect.Y + $rect.Height/2)
  $pixel = $raster.GetPixel([Math]::Max(0,$x-4),$y)
  [pscustomobject]@{text=$line.Text; x=$x/$raster.Width; y=$y/$raster.Height; lit=([Math]::Min($pixel.R,[Math]::Min($pixel.G,$pixel.B)) -gt 145)}
}
ConvertTo-Json -InputObject @($rows) -Compress
