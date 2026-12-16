param([string]$PackagePath)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$spec = Get-Content -LiteralPath (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
if ($spec.name -ne 'notes-app' -or $spec.version -ne '1.1.1') { throw 'Unexpected package identity' }
$build = & (Join-Path $PSScriptRoot 'build-desktop.ps1') -PackagePath $PackagePath
$desktopExe = [string][char]0x7B14 + [char]0x8BB0 + '.exe'
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($build.Executable)
if ($version.ProductVersion -ne $spec.version -or $version.ProductName -ne $spec.name) { throw 'Desktop version mismatch' }
# No directory scans. The four binaries/notices come from this fresh build, never from runtime/.
$files = [ordered]@{}
$allow = (Get-Content -LiteralPath (Join-Path $root 'config/release-files.json') -Encoding UTF8 -Raw | ConvertFrom-Json).files
$resources = @(
  'app.js','backup.js','board.js','board.css','desktop-close.js','edge-routing.js','edge-path.js',
  'favicon.svg','framework.js','graph.css','graph.js','graph-layout.js','graph-presentation.js',
  'images.js','import.js','index.html','local-state.js','markdown.js','math.js','navigation.js',
  'pane-layout.css','pane-layout.js','review.js','styles.css'
)
$runtimeSources = @('scripts/Start-Task.ps1','scripts/launch.ps1',
  'src/server.mjs','src/lib/desktop-lifetime.mjs','src/lib/images.mjs','src/lib/local-state.mjs','src/lib/store.mjs')
foreach ($filename in $resources) { $runtimeSources += 'src/public/' + $filename }
foreach ($name in $runtimeSources) {
  if ($allow -cnotcontains $name) { throw "Unexpected file: $name" }
  $files[$name] = Join-Path $root $name
}
foreach ($name in @($desktopExe,'desktop-runtime/WebView2Loader.dll','desktop-runtime/LICENSE.txt','desktop-runtime/NOTICE.txt')) {
  $files[$name] = Join-Path $build.OutputDirectory $name
}
$files['START-HERE.md'] = Join-Path $root 'docs/user-guide.md'
$prefix = 'notes-app-v' + $spec.version + '-windows-x64'
$archive = Join-Path $build.TaskDirectory ('artifacts\' + $prefix + '.zip')
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$hashes = @{}
$zip = [IO.Compression.ZipFile]::Open($archive, 'Create')
try {
  foreach ($name in $files.Keys) {
    $from = $files[$name]
    $item = Get-Item -LiteralPath $from -Force
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid input: $name" }
    $hashes[$name] = (Get-FileHash -LiteralPath $from -Algorithm SHA256).Hash
    $entry = $zip.CreateEntry("notes-app/$name", [IO.Compression.CompressionLevel]::Optimal)
    $entry.LastWriteTime = [DateTimeOffset]::new(2026,1,1,0,0,0,[TimeSpan]::Zero)
    $reader = [IO.File]::OpenRead($from)
    try {
      $writer = $entry.Open()
      try { $reader.CopyTo($writer) } finally { $writer.Dispose() }
    } finally { $reader.Dispose() }
  }
} finally { $zip.Dispose() }
$zip = [IO.Compression.ZipFile]::OpenRead($archive)
try {
  if ($zip.Entries.Count -ne $files.Count) { throw 'File count mismatch' }
  $rootFiles = @($zip.Entries | Where-Object { $_.FullName -match '^notes-app/[^/]+$' })
  if ($rootFiles.Count -ne 2 -or $rootFiles.Name -cnotcontains $desktopExe -or $rootFiles.Name -cnotcontains 'START-HERE.md' -or
      @($zip.Entries | Where-Object { $_.Name -match '\.(cmd|bat|lnk)$' }).Count) { throw 'Unexpected launcher in package' }
  foreach ($name in $files.Keys) {
    $entry = $zip.GetEntry("notes-app/$name")
    if (!$entry) { throw "Missing $name" }
    $stream = $entry.Open()
    try { $actual = (Get-FileHash -InputStream $stream -Algorithm SHA256).Hash } finally { $stream.Dispose() }
    if ($actual -ne $hashes[$name]) { throw "Digest mismatch: $name" }
  }
} finally { $zip.Dispose() }
$sha = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($archive+'.sha256', $sha+'  '+$prefix+".zip`n", [Text.Encoding]::ASCII)
[pscustomobject]@{ Archive=$archive; Digest=$sha; FileCount=$files.Count }
