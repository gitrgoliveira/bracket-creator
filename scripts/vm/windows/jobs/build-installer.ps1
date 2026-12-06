# Job (admin queue): builds the Windows installer inside the test machine, as the release does on GitHub's windows-2022.
# Expects in \\10.0.2.4\qemu\in: bracket-creator_windows_x86_64.zip, version.txt, and repo\ with the files the
# installer script reads (packaging\windows, logo\icons\app.ico, LICENSE, README.md): windows.sh stage-installer
# puts them there. Run it with: windows.sh win11 job admin 900 < scripts/vm/windows/jobs/build-installer.ps1
# The installer lands in \\10.0.2.4\qemu\out, which is the machine's share/out folder on the Mac.
$ErrorActionPreference = 'Stop'
$in = '\\10.0.2.4\qemu\in'
$work = 'C:\bc\build'
Remove-Item -Recurse -Force $work -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$work\zip" | Out-Null
$iscc = "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $iscc)) {
  Invoke-WebRequest -UseBasicParsing 'https://github.com/jrsoftware/issrc/releases/download/is-6_7_4/innosetup-6.7.4.exe' -OutFile "$work\is.exe"
  Start-Process "$work\is.exe" -ArgumentList '/VERYSILENT','/SUPPRESSMSGBOXES','/ALLUSERS','/NORESTART' -Wait
}
"Inno Setup: " + (Get-Item $iscc).VersionInfo.ProductVersion
Copy-Item -Recurse "$in\repo" "$work\repo"
Copy-Item "$in\bracket-creator_windows_x86_64.zip" $work
Expand-Archive "$work\bracket-creator_windows_x86_64.zip" "$work\zip" -Force
$version = (Get-Content "$in\version.txt").Trim()
$setup = & "$work\repo\packaging\windows\build-installer.ps1" -Exe "$work\zip\bracket-creator.exe" -Version $version -OutDir "$work\dist"
New-Item -ItemType Directory -Force '\\10.0.2.4\qemu\out' | Out-Null
Copy-Item $setup '\\10.0.2.4\qemu\out\' -Force
"built $setup"
