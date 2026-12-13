# Shared by windows.sh, linux.sh and macos.sh; sourced, never run.
#
# BC_VM_ROOT is the folder that holds every machine's images, firmware variables,
# TPM state, sockets and screenshots (default ~/Library/VMs/bracket-creator).
# It must sit outside any git checkout: nothing a machine writes is ever committed.

root=${BC_VM_ROOT:-$HOME/Library/VMs/bracket-creator}
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo=$(cd "$here/../.." && pwd)

die() { echo "$*" >&2; exit 1; }

need() { local t; for t in "$@"; do command -v "$t" >/dev/null || die "$t was not found: see 'Check the release on real systems' in docs/dev-guide/contributing.md"; done; }

# Judged on the nearest folder that already exists, before anything is created.
probe=$root; while [ ! -d "$probe" ]; do probe=$(dirname "$probe"); done
if top=$(git -C "$probe" rev-parse --show-toplevel 2>/dev/null); then
  die "BC_VM_ROOT ($root) is inside the git checkout $top: put the machines' images outside any checkout"
fi
mkdir -p "$root"
root=$(cd "$root" && pwd)

# QEMU's firmware files, beside the qemu-system binaries (Homebrew: /opt/homebrew/share/qemu).
qemu_share() { local b; b=$(command -v qemu-system-aarch64) || die "qemu-system-aarch64 was not found (brew install qemu)"; (cd "$(dirname "$b")/../share/qemu" && pwd); }

# An absolute path for a file QEMU writes (its own working folder is not ours).
abspath() { case $1 in /*) echo "$1" ;; *) echo "$PWD/$1" ;; esac; }

# The first file a glob matches, or nothing.
first() { local f; for f in "$@"; do [ -e "$f" ] && { echo "$f"; return 0; }; done; return 1; }

# QEMU machines: the QMP socket, whether the machine runs, a graceful stop.
qmp() { python3 -I "$here/qmp.py" "$run/qmp.sock" "$@"; }
alive() { [ -f "$run/qemu.pid" ] && kill -0 "$(cat "$run/qemu.pid")" 2>/dev/null; }

# wait_gone <pid> <seconds>: waits for a stopped machine's QEMU to exit.
wait_gone() { local i; for ((i = 0; i < $2; i++)); do kill -0 "$1" 2>/dev/null || { echo "down after $i s"; return 0; }; sleep 1; done; echo "still running after $2 s" >&2; return 1; }
