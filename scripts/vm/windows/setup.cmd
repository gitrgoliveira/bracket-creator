@echo off
rem Runs as SYSTEM in Windows Setup's specialize pass, from the install disk's \bc folder.
set "SRC=%~dp0"
mkdir C:\bc 2>nul
copy /y "%SRC%agent.ps1" C:\bc\ >nul
copy /y "%SRC%firstlogon.ps1" C:\bc\ >nul
pnputil /add-driver "%SRC%drivers\*.inf" /subdirs /install > C:\bc\drivers.log 2>&1
reg add "HKLM\SYSTEM\CurrentControlSet\Control\Session Manager\Power" /v HiberbootEnabled /t REG_DWORD /d 0 /f >nul
rem QEMU's built-in SMB share takes guest logons only, unsigned.
reg add HKLM\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters /v AllowInsecureGuestAuth /t REG_DWORD /d 1 /f >nul
reg add HKLM\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters /v RequireSecuritySignature /t REG_DWORD /d 0 /f >nul
reg add HKLM\SOFTWARE\Policies\Microsoft\Windows\LanmanWorkstation /v AllowInsecureGuestAuth /t REG_DWORD /d 1 /f >nul
rem The job queue lives on the Mac's share: Windows must not cache its listings, or new jobs stay unseen.
reg add HKLM\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters /v DirectoryCacheLifetime /t REG_DWORD /d 0 /f >nul
reg add HKLM\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters /v FileInfoCacheLifetime /t REG_DWORD /d 0 /f >nul
reg add HKLM\SYSTEM\CurrentControlSet\Services\LanmanWorkstation\Parameters /v FileNotFoundCacheLifetime /t REG_DWORD /d 0 /f >nul
exit /b 0
