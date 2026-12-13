#!/bin/bash
# Linux test machines on plain QEMU (Arm, Apple's hypervisor), set up by cloud-init from the distribution's
# cloud image: a GNOME desktop that signs the user bctest in by itself, SSH with a key, sudo with no password.
# Ubuntu carries the AppIndicator extension (a tray host); Fedora is plain GNOME (no tray host).
#
# linux.sh <ubuntu|fedora> <command> ...
#   install [s]       build the desktop from the cloud image, until it is signed in (up to s seconds,
#                     default 3600); then shut down and keep the disk as the golden copy
#   reset             throw away every change since the golden copy (new overlay)
#   up | down [s]     start with no window | power off (waits up to s seconds, default 180)
#   wait-ready [s]    wait until the desktop is signed in (default 300 s)
#   ssh [command]     run a command as bctest (sudo needs no password), or open a shell
#   put <file>...     copy files into bctest's Downloads folder
#   shot <out.png>    screenshot of the guest's screen
#   keys <combo>...   QMP send-key (for example ctrl-alt-t, ret)
#   click <x> <y>     left click at a screen pixel
#   bake              after down: keep this run's changes as the new golden copy
#
# The cloud images are read from $BC_VM_ROOT/dl/ubuntu/*-server-cloudimg-arm64.img and
# $BC_VM_ROOT/dl/fedora/Fedora-Cloud-Base-*.aarch64.qcow2, or from BC_VM_IMAGE.
# Port forwards on the Mac: Ubuntu SSH 2222 and the app's 8080 on 18082; Fedora 2223 and 18083.
# Needs: qemu, python3. Each machine lives in $BC_VM_ROOT/<machine>: golden/ and run/.
set -euo pipefail
[ $# -ge 2 ] || { awk 'NR > 1 && /^set /{exit} NR > 1' "$0"; exit 2; }
name=$1 cmd=$2; shift 2
# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"
W=1280 H=800
case $name in
  ubuntu) img=${BC_VM_IMAGE:-$(first "$root"/dl/ubuntu/*-server-cloudimg-arm64.img || true)} sshport=2222 appport=18082
    install='DEBIAN_FRONTEND=noninteractive apt-get install -y ubuntu-desktop-minimal gnome-shell-extension-appindicator qemu-guest-agent' ;;
  fedora) img=${BC_VM_IMAGE:-$(first "$root"/dl/fedora/Fedora-Cloud-Base-*.aarch64.qcow2 || true)} sshport=2223 appport=18083
    install='dnf -y install @workstation-product-environment firewalld qemu-guest-agent && systemctl enable firewalld' ;;
  *) die "unknown machine $name (ubuntu or fedora)" ;;
esac
dir=$root/$name run=$root/$name/run key=$root/ssh/id_ed25519

sshg() { ssh -i "$key" -p "$sshport" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o ConnectTimeout=5 -o BatchMode=yes bctest@127.0.0.1 "$@"; }

start() { # $1 disk, $2 firmware variables, $3 extra QEMU arguments
  local q
  q=$(qemu_share)
  mkdir -p "$run"
  # shellcheck disable=SC2086 # $3 is a list of arguments
  qemu-system-aarch64 -name "bc-$name" -nodefaults -machine virt -accel hvf -cpu host -smp 4 -m 6144M \
    -drive "if=pflash,format=raw,readonly=on,file=$q/edk2-aarch64-code.fd" -drive "if=pflash,format=raw,file=$2" \
    -device "virtio-gpu-pci,xres=$W,yres=$H" -device qemu-xhci,id=xhci -device usb-kbd,bus=xhci.0 -device usb-tablet,bus=xhci.0 \
    -drive "if=none,id=disk0,format=qcow2,file=$1,discard=unmap" -device virtio-blk-pci,drive=disk0,bootindex=0 \
    -netdev "user,id=net0,hostfwd=tcp:127.0.0.1:$sshport-:22,hostfwd=tcp:127.0.0.1:$appport-:8080" -device virtio-net-pci,netdev=net0 \
    -device virtio-serial-pci -chardev "socket,id=qga,path=$run/qga.sock,server=on,wait=off" -device virtserialport,chardev=qga,name=org.qemu.guest_agent.0 \
    -display none -vnc "unix:$run/vnc.sock" -qmp "unix:$run/qmp.sock,server=on,wait=off" -daemonize -pidfile "$run/qemu.pid" $3
}

# Ready: cloud-init finished, bctest has a session on the screen (seat0) and its GNOME Shell runs. Even
# then the screen still shows the boot messages for a few seconds, with the session already active on its
# console (measured 2026-12-06 on Fedora: the desktop drew within 10 s), so ready waits 10 s more.
wait_ready() { local t=${1:-600} i
  for ((i = 0; i < t; i += 5)); do
    # shellcheck disable=SC2016 # $3 and $4 are awk's, in the guest
    sshg 'test -f /var/lib/bc-setup-done && loginctl list-sessions --no-legend | awk '\''$3=="bctest" && $4=="seat0"{f=1} END{exit !f}'\'' && pgrep -u bctest -x gnome-shell >/dev/null' 2>/dev/null && { sleep 10; echo "ready after $((i + 10)) s"; return 0; }
    sshg 'test -e /var/lib/bc-setup-failed' 2>/dev/null && { echo "setup failed in the guest: see /var/log/cloud-init-output.log" >&2; return 1; }
    alive || { echo "machine stopped" >&2; return 1; }
    sleep 5
  done
  echo "not ready after $t s" >&2; return 1; }

down() { alive || return 0; local pid; pid=$(cat "$run/qemu.pid")
  # Fedora's GNOME ignores the ACPI power button, so power off over SSH first.
  sshg sudo systemctl poweroff 2>/dev/null || qmp raw '{"execute":"system_powerdown"}' >/dev/null
  wait_gone "$pid" "${1:-180}"; }

case $cmd in
  install)
    need qemu-img hdiutil ssh-keygen python3
    [ -f "$img" ] || die "no cloud image for $name in $root/dl/$name (or set BC_VM_IMAGE)"
    [ -f "$key" ] || { mkdir -p "$(dirname "$key")"; ssh-keygen -q -t ed25519 -N '' -C "bracket-creator test machines" -f "$key"; }
    run=$dir/inst; rm -rf "${run:?}"; mkdir -p "$run/seed"
    qemu-img convert -O qcow2 "$img" "$run/disk.qcow2"; qemu-img resize -q "$run/disk.qcow2" 24G
    cp "$(qemu_share)/edk2-arm-vars.fd" "$run/vars.fd"
    # sed reads & in a replacement as "the matched text": escape it, or "a && b" turns into nonsense.
    sed -e "s|@DISTRO@|$name|" -e "s|@PUBKEY@|$(cat "$key.pub")|" -e "s|@INSTALL@|${install//&/\\&}|" "$here/linux/user-data.tmpl" >"$run/seed/user-data"
    printf 'instance-id: bc-%s\nlocal-hostname: bc-%s\n' "$name" "$name" >"$run/seed/meta-data"
    hdiutil makehybrid -quiet -iso -joliet -default-volume-name CIDATA -o "$run/seed.iso" "$run/seed"
    t0=$(date +%s)
    start "$run/disk.qcow2" "$run/vars.fd" "-drive if=none,id=seed,format=raw,file=$run/seed.iso,readonly=on -device virtio-blk-pci,drive=seed"
    wait_ready "${1:-3600}"; echo "install took $(($(date +%s) - t0)) s"
    down 180
    mkdir -p "$dir/golden"; cp -c "$run/disk.qcow2" "$dir/golden/disk.qcow2"; cp -c "$run/vars.fd" "$dir/golden/vars.fd"
    rm -rf "${run:?}"
    echo "golden copy kept in $dir/golden" ;;
  reset)
    alive && die "running: down first"
    [ -f "$dir/golden/disk.qcow2" ] || die "no golden copy in $dir/golden: install first"
    rm -rf "${run:?}"; mkdir -p "$run"
    qemu-img create -q -f qcow2 -b "$dir/golden/disk.qcow2" -F qcow2 "$run/overlay.qcow2"; cp -c "$dir/golden/vars.fd" "$run/vars.fd" ;;
  up)
    alive && die "already running"
    [ -f "$run/overlay.qcow2" ] || die "no overlay in $run: reset first"
    start "$run/overlay.qcow2" "$run/vars.fd" "" ;;
  wait-ready) wait_ready "${1:-300}" ;;
  down) down "${1:-180}" ;;
  bake)
    alive && die "running: down first"
    qemu-img commit -q "$run/overlay.qcow2"; cp -c "$run/vars.fd" "$dir/golden/vars.fd" ;;
  ssh) sshg "$@" ;;
  put)
    [ $# -ge 1 ] || die "put needs at least one file"
    sshg 'mkdir -p ~/Downloads'
    scp -i "$key" -P "$sshport" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR -o BatchMode=yes "$@" bctest@127.0.0.1:Downloads/ ;;
  shot) qmp raw "{\"execute\":\"screendump\",\"arguments\":{\"filename\":\"$(abspath "${1:?shot needs an output file}")\",\"format\":\"png\"}}" >/dev/null ;;
  keys) for k in "$@"; do qmp keys "$k" >/dev/null; sleep 0.15; done ;;
  # Over VNC, which knows the screen's real size: Windows picks its own resolution (1024x768 on the
  # Windows 11 machine, measured 2026-12-06), so a QMP click scaled to W x H would land in the wrong place.
  click) python3 -I "$here/vnc.py" "$run/vnc.sock" click "${1:?}" "${2:?}" >/dev/null ;;
  *) die "unknown command $cmd" ;;
esac
