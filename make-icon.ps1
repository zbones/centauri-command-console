# Draws centauri.ico from the placeholder mark (a double star in an orbit ring). Run it again after changing the colors below,
# or replace centauri.ico with your own icon file. Not needed to run Centauri.
Add-Type -AssemblyName System.Drawing
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$s = 256
$bmp = New-Object System.Drawing.Bitmap $s, $s
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.Clear([System.Drawing.Color]::Transparent)
$amber = [System.Drawing.Color]::FromArgb(255, 255, 176, 0)

# rounded dark tile
$r = 80
$tile = New-Object System.Drawing.Drawing2D.GraphicsPath
$tile.AddArc(0, 0, $r, $r, 180, 90); $tile.AddArc($s - $r, 0, $r, $r, 270, 90)
$tile.AddArc($s - $r, $s - $r, $r, $r, 0, 90); $tile.AddArc(0, $s - $r, $r, $r, 90, 90); $tile.CloseFigure()
$g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 5, 4, 15))), $tile)

# orbit ring + two stars
$pen = New-Object System.Drawing.Pen $amber, 12
$g.DrawEllipse($pen, 32, 32, 192, 192)
$brush = New-Object System.Drawing.SolidBrush $amber
$g.FillEllipse($brush, 70, 98, 80, 80)
$g.FillEllipse($brush, 151, 77, 38, 38)

# write a one-image .ico (PNG inside)
$ms = New-Object System.IO.MemoryStream
$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
$png = $ms.ToArray()
$fs = [System.IO.File]::Create((Join-Path $dir 'centauri.ico'))
$bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([UInt16]0); $bw.Write([UInt16]1); $bw.Write([UInt16]1)
$bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([byte]0); $bw.Write([byte]0)
$bw.Write([UInt16]1); $bw.Write([UInt16]32); $bw.Write([UInt32]$png.Length); $bw.Write([UInt32]22)
$bw.Write($png); $bw.Close(); $fs.Close()
$g.Dispose(); $bmp.Dispose()
Write-Output 'centauri.ico written'
