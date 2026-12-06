# Runs once, at bctest's first sign-in (FirstLogonCommands).
# Two job runners start at every sign-in of bctest: "user" with the user's normal rights, "admin" elevated
# (a scheduled task needs no UAC prompt). Each runs the .ps1 files the Mac drops in \\10.0.2.4\qemu\jobs\<queue>.
$ErrorActionPreference = 'Continue'
foreach ($q in 'user', 'admin') {
  $action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\bc\agent.ps1 -Queue $q"
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:COMPUTERNAME\bctest"
  # Started at the very moment of sign-in, the runner failed with 0x80070003 (measured 2026-12-05): wait 20 s, retry each minute.
  $trigger.Delay = 'PT20S'
  $level = if ($q -eq 'admin') { 'Highest' } else { 'Limited' }
  $principal = New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\bctest" -LogonType Interactive -RunLevel $level
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName "bc-agent-$q" -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Start-ScheduledTask -TaskName "bc-agent-$q"
}
# Keep the screen on: a test watches the desktop.
powercfg /change monitor-timeout-ac 0
powercfg /change standby-timeout-ac 0
