<#
.SYNOPSIS
Builds the Windows installer of Bracket Creator with Inno Setup.

.DESCRIPTION
Wraps a bracket-creator.exe that is already built (on a release, the one in
goreleaser's Windows zip, so the installer and the zip carry the same program
file) in the installer packaging/windows/bracket-creator.iss describes.

Run it on Windows with Inno Setup 6.3 or later installed (the GitHub
windows-2022 image has it; elsewhere: winget install JRSoftware.InnoSetup).

.PARAMETER Exe
Path to the bracket-creator.exe to install (x64).

.PARAMETER Version
The version shown in Apps and Features, for example v2.6.0 or a snapshot
version. Its leading a.b.c numbers also become the installer file's own
version (a.b.c.0); a version with none gives 0.0.0.0.

.PARAMETER OutDir
Folder the installer is written to (default: dist). Created when missing.

.PARAMETER OutputName
The installer's file name without .exe (default:
bracket-creator_windows_x86_64_setup, beside goreleaser's
bracket-creator_windows_x86_64.zip).

.PARAMETER Iscc
Path to ISCC.exe, Inno Setup's compiler. Found on PATH or in Inno Setup 6's
usual install folders when not given.

.OUTPUTS
The full path of the installer it wrote.

.EXAMPLE
pwsh packaging/windows/build-installer.ps1 -Exe dist/zip/bracket-creator.exe -Version v2.6.0
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [Parameter(Mandatory = $true)][string]$Version,
    [string]$OutDir = 'dist',
    [string]$OutputName = 'bracket-creator_windows_x86_64_setup',
    [string]$Iscc = ''
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$script = Join-Path $PSScriptRoot 'bracket-creator.iss'

if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    throw "build-installer.ps1: the program file '$Exe' was not found."
}
$exePath = (Resolve-Path -LiteralPath $Exe).Path

if ([string]::IsNullOrWhiteSpace($Version)) {
    throw 'build-installer.ps1: -Version is empty.'
}

# The installer file's own version resource takes four numbers only.
$numeric = '0.0.0.0'
if ($Version -match '^v?(\d+)\.(\d+)\.(\d+)') {
    $numeric = '{0}.{1}.{2}.0' -f $Matches[1], $Matches[2], $Matches[3]
}

if ($Iscc -eq '') {
    $onPath = Get-Command 'ISCC.exe' -ErrorAction SilentlyContinue
    if ($onPath) {
        $Iscc = $onPath.Source
    } else {
        # Inno Setup 6's installer puts it under Program Files (x86) for
        # everyone, or under the user's own Programs folder for one user.
        $candidates = @(
            @(${env:ProgramFiles(x86)}, 'Inno Setup 6\ISCC.exe'),
            @($env:ProgramFiles, 'Inno Setup 6\ISCC.exe'),
            @($env:LOCALAPPDATA, 'Programs\Inno Setup 6\ISCC.exe')
        ) | Where-Object { $_[0] } | ForEach-Object { Join-Path $_[0] $_[1] }
        $Iscc = $candidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    }
}
if (-not $Iscc -or -not (Test-Path -LiteralPath $Iscc -PathType Leaf)) {
    throw 'build-installer.ps1: Inno Setup''s ISCC.exe was not found; install Inno Setup 6 (winget install JRSoftware.InnoSetup) or pass -Iscc <path to ISCC.exe>.'
}

New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
$outPath = (Resolve-Path -LiteralPath $OutDir).Path

Write-Host "Building $OutputName.exe for $Version ($numeric) from $exePath with $Iscc"
& $Iscc /Qp `
    "/DSourceExe=$exePath" `
    "/DAppVersion=$Version" `
    "/DNumericVersion=$numeric" `
    "/DOutputName=$OutputName" `
    "/O$outPath" `
    $script | Out-Host
if ($LASTEXITCODE -ne 0) {
    throw "build-installer.ps1: ISCC failed with exit code $LASTEXITCODE."
}

$installer = Join-Path $outPath "$OutputName.exe"
if (-not (Test-Path -LiteralPath $installer -PathType Leaf)) {
    throw "build-installer.ps1: ISCC finished but '$installer' is not there."
}
Write-Output $installer
