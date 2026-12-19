# Rebuild the install icons from the same scan-frame geometry as the wordmark.
Add-Type -AssemblyName System.Drawing
foreach ($size in 192, 512) {
    $image = [System.Drawing.Bitmap]::new($size, $size)
    $g = [System.Drawing.Graphics]::FromImage($image)
    $g.SmoothingMode = "AntiAlias"
    $g.Clear([System.Drawing.ColorTranslator]::FromHtml("#214fe4"))
    $g.ScaleTransform($size / 32, $size / 32)
    $pen = [System.Drawing.Pen]::new([System.Drawing.Color]::White, 2.5)
    $pen.StartCap = $pen.EndCap = "Round"
    $g.DrawLine($pen, 7, 16, 25, 16)
    for ($turn = 0; $turn -lt 4; $turn++) {
        $g.DrawLine($pen, 6, 11, 6, 8)
        $g.DrawArc($pen, 6, 6, 4, 4, 180, 90)
        $g.DrawLine($pen, 8, 6, 11, 6)
        $g.TranslateTransform(32, 0)
        $g.RotateTransform(90)
    }
    $image.Save("$PSScriptRoot\..\app\public\checker-$size.png", [System.Drawing.Imaging.ImageFormat]::Png)
    $pen.Dispose()
    $g.Dispose()
    $image.Dispose()
}
