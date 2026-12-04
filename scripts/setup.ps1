# MaterialMakerMCP setup: vendors Material Maker source + Godot, applies the
# CLI-export patch, imports the Godot project, and runs a test export.
# Run from the repo root:  powershell -ExecutionPolicy Bypass -File scripts\setup.ps1
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$vendor = Join-Path $root "vendor"
$mm = Join-Path $vendor "material-maker"
$godotDir = Join-Path $vendor "godot"
$godotExe = Join-Path $godotDir "Godot_v4.7.2-stable_win64_console.exe"

New-Item -ItemType Directory -Force $vendor | Out-Null

# 1. Material Maker source (1.8 / master)
if (-not (Test-Path $mm)) {
    Write-Host "Cloning material-maker..."
    git clone --depth 1 https://github.com/RodZill4/material-maker.git $mm
}

# 2. Godot 4.7.2 (matches Material Maker 1.8)
if (-not (Test-Path $godotExe)) {
    Write-Host "Downloading Godot 4.7.2..."
    $zip = Join-Path $vendor "godot.zip"
    Invoke-WebRequest -Uri "https://github.com/godotengine/godot/releases/download/4.7.2-stable/Godot_v4.7.2-stable_win64.exe.zip" -OutFile $zip
    Expand-Archive -Path $zip -DestinationPath $godotDir
    Remove-Item $zip
}

# 3. Apply the CLI-export crash fix (cmd /c avoids PS stderr->error wrapping)
Push-Location $mm
$patch = Join-Path $root "patches\parse_args_cli_fix.patch"
cmd /c "git apply --reverse --check `"$patch`" 2>nul"
if ($LASTEXITCODE -eq 0) {
    Write-Host "Patch already applied."
} else {
    cmd /c "git apply `"$patch`" 2>nul"
    if ($LASTEXITCODE -eq 0) { Write-Host "Patch applied." }
    else { throw "Could not apply patches\parse_args_cli_fix.patch to $mm" }
}
Pop-Location

# 4. First import of the Godot project (slow, one-time)
if (-not (Test-Path (Join-Path $mm ".godot"))) {
    Write-Host "Importing Material Maker project (one-time, takes a few minutes)..."
    & $godotExe --path $mm --import --headless
}

# 5. Test export
Write-Host "Running test export..."
$out = Join-Path $env:TEMP "mm-mcp-setup-test"
New-Item -ItemType Directory -Force $out | Out-Null
# NB: use --target, not -t (Godot consumes -t itself and MM never sees it)
& $godotExe --path $mm --export-material --target "Unity/URP" -o $out --size 256 (Join-Path $mm "material_maker\examples\bricks.ptex")
Get-ChildItem $out
Write-Host "Setup complete. Point your MCP client at: node $root\dist\index.js (after npm run build)."
