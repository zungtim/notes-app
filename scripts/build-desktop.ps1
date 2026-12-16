param(
  [string]$PackagePath,
  [switch]$Install
)

# Windows PowerShell 5.1 reads unmarked scripts in the system code page.
# Keep this script ASCII and supply /codepage:65001 for the C# source.
$ErrorActionPreference = 'Stop'
$appName = [string][char]0x7B14 + [char]0x8BB0
$exeName = $appName + '.exe'
$version = '1.0.3537.50'
$expectedHash = '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA'
$core = 'Microsoft.Web.WebView2.Core.dll'
$forms = 'Microsoft.Web.WebView2.WinForms.dll'
$entries = [ordered]@{
  'Microsoft.Web.WebView2.Core.dll' = 'lib/net462/Microsoft.Web.WebView2.Core.dll'
  'Microsoft.Web.WebView2.WinForms.dll' = 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
  'WebView2Loader.dll' = 'runtimes/win-x64/native/WebView2Loader.dll'
  'LICENSE.txt' = 'LICENSE.txt'
  'NOTICE.txt' = 'NOTICE.txt'
}

function New-IconFrame([int]$Size) {
  # Render the actual glyph outline, rather than centering the font's line box.
  # Small frames use a slightly larger glyph to stay legible in Explorer.
  $bitmap = [Drawing.Bitmap]::new($Size, $Size, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [Drawing.Graphics]::FromImage($bitmap)
  $tile = [Drawing.Drawing2D.GraphicsPath]::new()
  $ink = [Drawing.Drawing2D.GraphicsPath]::new()
  $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(52,58,64))
  # CI Windows Server images do not always include Chinese typefaces.
  $font = $null
  try { $font = [Drawing.FontFamily]::new('Microsoft YaHei UI') } catch { }
  $format = [Drawing.StringFormat]::GenericTypographic
  $stream = [IO.MemoryStream]::new()
  try {
    $g.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.PixelOffsetMode = [Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $diameter = [single]($Size * 0.435)
    $far = [single]($Size - $diameter)
    $tile.AddArc([single]0, [single]0, $diameter, $diameter, 180, 90)
    $tile.AddArc($far, [single]0, $diameter, $diameter, 270, 90)
    $tile.AddArc($far, $far, $diameter, $diameter, 0, 90)
    $tile.AddArc([single]0, $far, $diameter, $diameter, 90, 90)
    $tile.CloseFigure()
    $g.FillPath($brush, $tile)
    if ($font) {
      $ink.AddString([string][char]0x8BB0, $font, [int][Drawing.FontStyle]::Bold, 1024, [Drawing.PointF]::Empty, $format)
    } else {
      $ink.AddString('N', [Drawing.FontFamily]::GenericSansSerif, [int][Drawing.FontStyle]::Bold, 1024, [Drawing.PointF]::Empty, $format)
    }
    $bounds = $ink.GetBounds()
    $fill = if ($Size -le 24) { 0.70 } else { 0.635 }
    $scale = $Size * $fill / [Math]::Max($bounds.Width, $bounds.Height)
    $x = $Size / 2 - ($bounds.X + $bounds.Width / 2) * $scale
    $y = $Size / 2 - ($bounds.Y + $bounds.Height / 2) * $scale
    $matrix = [Drawing.Drawing2D.Matrix]::new($scale, 0, 0, $scale, $x, $y)
    try { $ink.Transform($matrix) } finally { $matrix.Dispose() }
    $g.FillPath([Drawing.Brushes]::White, $ink)
    $bitmap.Save($stream, [Drawing.Imaging.ImageFormat]::Png)
    return ,$stream.ToArray()
  } finally {
    $stream.Dispose(); $format.Dispose(); if ($font) { $font.Dispose() }; $brush.Dispose()
    $ink.Dispose(); $tile.Dispose(); $g.Dispose(); $bitmap.Dispose()
  }
}

function New-DesktopIcon([string]$IconPath, [string]$PreviewPath) {
  $sizes = @(16,20,24,32,40,48,64,96,128,256)
  $frames = @{}
  foreach ($size in $sizes) { $frames[$size] = New-IconFrame $size }
  [IO.File]::WriteAllBytes($PreviewPath, $frames[256])
  $writer = [IO.BinaryWriter]::new([IO.File]::Open($IconPath, 'CreateNew'))
  try {
    $writer.Write([uint16]0); $writer.Write([uint16]1); $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    foreach ($size in $sizes) {
      $dim = [byte]($size % 256)
      $writer.Write($dim); $writer.Write($dim); $writer.Write([uint16]0)
      $writer.Write([uint16]1); $writer.Write([uint16]32)
      $writer.Write([uint32]$frames[$size].Length); $writer.Write([uint32]$offset)
      $offset += $frames[$size].Length
    }
    foreach ($size in $sizes) { $writer.Write([byte[]]$frames[$size]) }
  } finally { $writer.Dispose() }
}

function Assert-DesktopTarget([string]$Path, [bool]$Directory) {
  # Check the directory entry itself, including dangling symbolic links.
  try { $flags = [IO.File]::GetAttributes($Path) }
  catch [IO.FileNotFoundException], [IO.DirectoryNotFoundException] { return }
  if (($flags -band [IO.FileAttributes]::ReparsePoint) -or
      ([bool]($flags -band [IO.FileAttributes]::Directory) -ne $Directory)) {
    throw "Refusing linked or invalid destination: $Path"
  }
}

function Install-DesktopFiles([string]$AppRoot, [string]$Build) {
  $runDir = Join-Path $AppRoot 'runtime'
  $Root = Join-Path $runDir 'desktop'
  Assert-DesktopTarget $AppRoot $true
  Assert-DesktopTarget $runDir $true
  $destination = Join-Path $Root 'desktop-runtime'
  $targetExe = Join-Path $Root $exeName
  Assert-DesktopTarget $Root $true
  Assert-DesktopTarget $destination $true
  Assert-DesktopTarget $targetExe $false
  foreach ($process in [Diagnostics.Process]::GetProcessesByName($appName)) {
    try {
      if (!$process.HasExited -and $process.MainModule.FileName -eq $targetExe) {
        throw "Close the running desktop application before installing: $targetExe"
      }
    } finally { $process.Dispose() }
  }
  # The two managed SDK assemblies are now inside the executable. Only the
  # native loader and distribution notices need to be installed beside it.
  $paths = @('desktop-runtime\WebView2Loader.dll','desktop-runtime\LICENSE.txt','desktop-runtime\NOTICE.txt',$exeName)
  $hashes = @{}
  foreach ($relative in $paths) {
    $from = Join-Path $Build $relative
    $to = Join-Path $Root $relative
    Assert-DesktopTarget $to $false
    $hashes[$relative] = (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash
    if ([IO.File]::Exists($to)) {
      $probe = [IO.File]::Open($to, 'Open', 'ReadWrite', 'None')
      $probe.Dispose()
    }
  }
  [IO.Directory]::CreateDirectory($destination) | Out-Null
  foreach ($relative in $paths) {
    $from = Join-Path $Build $relative
    $to = Join-Path $Root $relative
    Assert-DesktopTarget $destination $true
    Assert-DesktopTarget $to $false
    [IO.File]::Copy($from, $to, $true)
    if ((Get-FileHash -LiteralPath $to -Algorithm SHA256).Hash -ne $hashes[$relative]) {
      throw "Installed file did not match its build: $to"
    }
    Write-Host "Verified: $from -> $to"
  }
  # Validate the installed path, not just a temporary copy. No personal library is opened.
  $info = [Diagnostics.ProcessStartInfo]::new($targetExe, '--check-webview')
  $info.WorkingDirectory = $AppRoot
  $info.UseShellExecute = $false
  $check = [Diagnostics.Process]::Start($info)
  try {
    if (!$check.WaitForExit(20000) -or $check.ExitCode -ne 0) {
      throw "Installed WebView2 self-test failed: $targetExe"
    }
  } finally { $check.Dispose() }
  return $targetExe
}

# Resolve a caller-relative package before Start-Task changes directory.
if ($PackagePath) { $PackagePath = (Get-Item -LiteralPath $PackagePath -Force).FullName }
Push-Location -LiteralPath $PSScriptRoot
try {
  . (Join-Path $PSScriptRoot 'Start-Task.ps1') -TaskName 'desktop-build' | Out-Null
  $source = Join-Path $taskAppRoot 'src\desktop\Notes.cs'
  $compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
  foreach ($file in @($source, $compiler)) {
    if (![IO.File]::Exists($file)) { throw "Required desktop build input missing: $file" }
  }
  $output = Assert-NotesWorkspacePath (Join-Path $env:NOTES_TEST_ARTIFACTS 'desktop')
  $runtime = Assert-NotesWorkspacePath (Join-Path $output 'desktop-runtime')
  $exe = Join-Path $output $exeName
  $icon = Join-Path $env:NOTES_TEST_ARTIFACTS 'Notes.ico'
  $preview = Join-Path $env:NOTES_TEST_ARTIFACTS 'Notes.png'
  if (!$PackagePath) {
    $PackagePath = Join-Path $taskDirectory "microsoft.web.webview2.$version.nupkg"
    $url = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
    Invoke-WebRequest -UseBasicParsing -Uri $url -OutFile $PackagePath -TimeoutSec 120
  }
  Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem, System.Drawing
  $fileStream = [IO.File]::Open($PackagePath, 'Open', 'Read', 'Read')
  try {
    $digest = (Get-FileHash -InputStream $fileStream -Algorithm SHA256).Hash
    if ($digest -ne $expectedHash) { throw "Unexpected SHA256 for WebView2 $version ($digest): $PackagePath" }
    $fileStream.Position = 0
    [IO.Directory]::CreateDirectory($runtime) | Out-Null
    $archive = [IO.Compression.ZipArchive]::new($fileStream, [IO.Compression.ZipArchiveMode]::Read)
    try {
      foreach ($key in $entries.Keys) {
        $entry = $archive.GetEntry($entries[$key])
        if (!$entry) { throw "Missing SDK file: $($entries[$key])" }
        $target = Join-Path $runtime $key
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $target)
        if ([IO.FileInfo]::new($target).Length -ne $entry.Length) { throw "Incomplete extraction: $target" }
        Write-Verbose "Extracted: $($entry.FullName) -> $target"
      }
    } finally { $archive.Dispose() }
  } finally { $fileStream.Dispose() }
  New-DesktopIcon $icon $preview
  $arguments = @('/nologo','/target:winexe','/platform:x64','/codepage:65001','/optimize+',
    "/out:$exe", "/win32icon:$icon", '/reference:System.dll','/reference:System.Core.dll',
    '/reference:System.Drawing.dll','/reference:System.Windows.Forms.dll','/reference:System.Web.Extensions.dll',
    "/reference:$(Join-Path $runtime $core)", "/reference:$(Join-Path $runtime $forms)",
    "/resource:$(Join-Path $runtime $core),$core", "/resource:$(Join-Path $runtime $forms),$forms", $source)
  & $compiler @arguments | Out-Host
  if ($LASTEXITCODE -ne 0 -or ![IO.File]::Exists($exe)) { throw "Desktop compilation failed: $source" }
  $installed = if ($Install) { Install-DesktopFiles $taskAppRoot $output }
  [pscustomobject]@{
    TaskDirectory = $taskDirectory; OutputDirectory = $output; Executable = $exe
    RuntimeDirectory = $runtime; Icon = $icon; Preview = $preview
    InstalledExecutable = $installed; Package = $PackagePath
  }
} finally { Pop-Location }
