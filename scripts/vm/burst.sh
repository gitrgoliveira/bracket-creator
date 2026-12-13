#!/bin/bash
# Screenshots of a machine every ~0.3 s, then one contact sheet of them, for things that show only briefly
# (a command window that flashes and closes, a dialog that comes and goes).
# burst.sh <windows.sh|linux.sh> <machine> <out folder> [frames, default 16]   writes <out folder>.png
# For example: burst.sh windows.sh win10 "$BC_VM_ROOT/win10/run/burst-dclick" 16. Needs ffmpeg.
set -euo pipefail
[ $# -ge 3 ] || { awk 'NR > 1 && /^set /{exit} NR > 1' "$0"; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
drv=$1 machine=$2 out=$3 n=${4:-16}
case $drv in windows.sh | linux.sh) ;; *) echo "burst.sh drives windows.sh or linux.sh machines" >&2; exit 2 ;; esac
command -v ffmpeg >/dev/null || { echo "ffmpeg was not found (brew install ffmpeg)" >&2; exit 1; }
mkdir -p "$out"; rm -f "$out"/*.png
for i in $(seq -w 1 "$n"); do "$here/$drv" "$machine" shot "$out/$i.png"; sleep 0.3; done
ffmpeg -loglevel error -y -framerate 1 -pattern_type glob -i "$out/*.png" -vf "scale=256:192,tile=4x$(((n + 3) / 4))" -frames:v 1 "$out.png"
echo "$out.png"
