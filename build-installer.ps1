# Builds the Windows setup file with the compiler and popular LaTeX packages inside.
Set-Location $PSScriptRoot

$tectonic = "D:\dev\tectonic\tectonic.exe"
if (-not (Test-Path $tectonic)) { Write-Host "Not found: $tectonic" -ForegroundColor Red; exit 1 }

New-Item -ItemType Directory -Force src-tauri\binaries, src-tauri\tex-cache | Out-Null
Copy-Item $tectonic src-tauri\binaries\tectonic-x86_64-pc-windows-msvc.exe -Force

# Keep large generated files out of Git
foreach ($line in "src-tauri/binaries/", "src-tauri/tex-cache/", "warmup/*.pdf") {
    if (-not (Select-String -Path .gitignore -SimpleMatch -Pattern $line -Quiet)) {
        Add-Content .gitignore "`n$line"
    }
}

$env:TECTONIC_CACHE_DIR = "$PSScriptRoot\src-tauri\tex-cache"
$docs = Get-ChildItem warmup\*.tex

Write-Host "Step 1: downloading packages (needs internet)" -ForegroundColor Cyan
foreach ($doc in $docs) {
    Write-Host "  $($doc.Name)"
    & $tectonic $doc.FullName
}

Write-Host "Step 2: checking they work without internet" -ForegroundColor Cyan
$failed = @()
foreach ($doc in $docs) {
    & $tectonic --only-cached $doc.FullName 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { $failed += $doc.Name }
}

$size = (Get-ChildItem src-tauri\tex-cache -Recurse -File | Measure-Object Length -Sum).Sum / 1MB

Write-Host "Step 3: building the installer" -ForegroundColor Cyan
npm.cmd run tauri build -- --bundles nsis
if ($LASTEXITCODE -ne 0) { Write-Host "Build failed. Send the error above." -ForegroundColor Red; exit 1 }

Write-Host ("Packages included: {0:N0} MB" -f $size) -ForegroundColor Green
if ($failed) { Write-Host "These samples failed offline: $($failed -join ', ')" -ForegroundColor Yellow }
explorer.exe "$PSScriptRoot\src-tauri\target\release\bundle\nsis"
