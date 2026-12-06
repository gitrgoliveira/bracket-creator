# Job runner for the bracket-creator test machine. The Mac drops <name>.ps1 in \\10.0.2.4\qemu\jobs\<queue>;
# this runs it, writes everything it prints to <name>.out and its exit code to <name>.exit, then renames it <name>.ran.
# It also writes the time to \\10.0.2.4\qemu\status\<queue> every 10 s, so the Mac knows it is running.
param([Parameter(Mandatory)][string]$Queue)
$share = '\\10.0.2.4\qemu'
$dir = "$share\jobs\$Queue"
$work = "$env:TEMP\bc-$Queue"
New-Item -ItemType Directory -Force $work | Out-Null
$beat = [DateTime]::MinValue
function Note($what) { try { Set-Content -Path "$share\status\$Queue.error" -Value "$(Get-Date -Format o) $what" } catch {} }
while ($true) {
  # A heartbeat that fails (the share is not up yet, or the file is busy) never stops the jobs.
  if (((Get-Date) - $beat).TotalSeconds -ge 10) {
    try { [IO.File]::WriteAllText("$share\status\$Queue", (Get-Date -Format o)); $beat = Get-Date } catch { Note "heartbeat: $_" }
  }
  try {
    foreach ($job in @(Get-ChildItem -Path $dir -Filter *.ps1 -ErrorAction Stop | Sort-Object Name)) {
      $base = $job.FullName.Substring(0, $job.FullName.Length - 4)
      $local = "$work\$($job.Name)"
      try {
        Copy-Item -LiteralPath $job.FullName -Destination $local -Force -ErrorAction Stop
        Rename-Item -LiteralPath $job.FullName -NewName "$($job.BaseName).ran" -Force -ErrorAction Stop
      } catch { Note "take $($job.Name): $_"; continue }
      & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $local *> "$base.out"
      [IO.File]::WriteAllText("$base.exit", "$LASTEXITCODE")
    }
  } catch { Note "jobs: $_" }
  Start-Sleep -Seconds 1
}
