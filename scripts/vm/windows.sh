#!/bin/bash
# Windows test machines on plain QEMU, built and driven from the Mac with no person at the keyboard.
# Windows 11 runs for Arm under Apple's hypervisor; Windows 10 is x64 under emulation (slow, but complete).
#
# windows.sh <win11|win10> <command> ...
#   install <windows.iso> [s]  unattended install into a new disk, until the job runners answer (up to s
#                              seconds, default 7200); then shut down and keep the disk as the golden copy
#   reset                      throw away every change since the golden copy (new overlay)
#   up | down [s]              start with no window | shut down through the power button (waits up to s, 180)
#   wait-ready [s]             wait until both job runners answer (default 600 s)
#   job <user|admin> [s]       run the PowerShell script on stdin in the guest, print its output and exit
#                              with its code; "user" has the signed-in user's rights, "admin" is elevated
#   put <file>...              copy files into the share; the guest reads them at \\10.0.2.4\qemu\in
#   stage-installer [dist]     put goreleaser's Windows zip and the installer's inputs in the share, for
#                              "job admin < windows/jobs/build-installer.ps1" (dist: the checkout's dist/)
#   shot <out.png>             screenshot of the guest's screen
#   keys <combo>...            QMP send-key (for example alt-y, meta_l-r, ret)
#   click <x> <y>              left click at a screen pixel
#   type <text>                type plain ASCII text (over VNC; QMP has no typing)
#   bake                       after down: keep this run's changes as the new golden copy
#
# Needs: qemu, swtpm (Windows 11), wimlib, samba (QEMU's built-in share), jq, python3.
# Each machine lives in $BC_VM_ROOT/<machine>: install.img, golden/, run/ (overlay, sockets, screenshots), share/.
set -euo pipefail
[ $# -ge 2 ] || { awk 'NR > 1 && /^set /{exit} NR > 1' "$0"; exit 2; }
name=$1 cmd=$2; shift 2
# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"
case $name in
  win11) W=1280 H=800 APP=18081 arch=arm64 wv=w11 ;;
  win10) W=1280 H=800 APP=18084 arch=amd64 wv=w10 ;;
  *) die "unknown machine $name (win11 or win10)" ;;
esac
dir=$root/$name run=$root/$name/run share=$root/$name/share

start() { # $1 disk file, $2 firmware variables, $3 TPM state folder, $4 extra QEMU arguments
  local q
  q=$(qemu_share)
  mkdir -p "$run" "$share/status" "$share/jobs/user" "$share/jobs/admin" "$share/in" "$share/out"
  rm -f "$share/status/"* "$share/jobs/user/"* "$share/jobs/admin/"*
  local common=(-name "bc-$name" -nodefaults -rtc base=localtime
    -netdev "user,id=net0,smb=$share,hostfwd=tcp:127.0.0.1:$APP-:8080"
    -display none -vnc "unix:$run/vnc.sock" -qmp "unix:$run/qmp.sock,server=on,wait=off"
    -daemonize -pidfile "$run/qemu.pid")
  if [ "$name" = win11 ]; then
    swtpm socket --tpm2 --tpmstate "dir=$3" --ctrl "type=unixio,path=$run/tpm.sock" --terminate --daemon --pid "file=$run/swtpm.pid"
    # shellcheck disable=SC2086 # $4 is a list of arguments
    qemu-system-aarch64 "${common[@]}" -machine virt -accel hvf -cpu host -smp 4 -m 8192M \
      -drive "if=pflash,format=raw,readonly=on,file=$q/edk2-aarch64-code.fd" \
      -drive "if=pflash,format=raw,file=$2" \
      -device "${DISPLAY_DEV:-virtio-gpu-pci,xres=$W,yres=$H}" \
      -device qemu-xhci,id=xhci -device usb-kbd,bus=xhci.0 -device usb-tablet,bus=xhci.0 \
      -chardev "socket,id=tpmchr,path=$run/tpm.sock" -tpmdev emulator,id=tpm0,chardev=tpmchr -device tpm-tis-device,tpmdev=tpm0,ppi=off \
      -drive "if=none,id=disk0,format=$(fmt "$1"),file=$1,cache=writeback,discard=unmap" -device nvme,drive=disk0,serial=BCDISK0,bootindex=0 \
      -device virtio-net-pci,netdev=net0 $4
  else
    # shellcheck disable=SC2086 # $4 is a list of arguments
    qemu-system-x86_64 "${common[@]}" -machine q35 -accel tcg,thread=multi,tb-size=1024 -cpu max -smp 4 -m 6144M \
      -drive "if=pflash,format=raw,readonly=on,file=$q/edk2-x86_64-code.fd" \
      -drive "if=pflash,format=raw,file=$2" \
      -device "VGA,xres=$W,yres=$H" \
      -device qemu-xhci,id=xhci -device usb-kbd,bus=xhci.0 -device usb-tablet,bus=xhci.0 \
      -drive "if=none,id=disk0,format=$(fmt "$1"),file=$1,cache=writeback,discard=unmap" -device nvme,drive=disk0,serial=BCDISK0,bootindex=0 \
      -device e1000,netdev=net0 $4
  fi
}
fmt() { case $1 in *.qcow2) echo qcow2 ;; *) echo raw ;; esac; }
vars_template() { if [ "$name" = win11 ]; then echo "$(qemu_share)/edk2-arm-vars.fd"; else echo "$(qemu_share)/edk2-i386-vars.fd"; fi; }

wait_ready() { local t=${1:-1800} i
  for ((i = 0; i < t; i += 5)); do
    [ -f "$share/status/user" ] && [ -f "$share/status/admin" ] && { echo "ready after ${i} s"; return 0; }
    alive || { echo "machine stopped" >&2; return 1; }
    sleep 5
  done
  echo "not ready after $t s (a runner's own error, if any, is in $share/status/<queue>.error)" >&2; return 1; }

down() { alive || return 0; local pid; pid=$(cat "$run/qemu.pid"); qmp raw '{"execute":"system_powerdown"}' >/dev/null; wait_gone "$pid" "${1:-180}"; }

case $cmd in
  install)
    need qemu-img swtpm wimlib-imagex hdiutil python3
    iso=${1:?install needs the Windows ISO}
    tools=${BC_VM_GUEST_TOOLS:-$(first "$root"/dl/utm/utm-guest-tools-*.iso || true)}
    [ -f "$tools" ] || die "UTM's guest tools ISO was not found in $root/dl/utm (or set BC_VM_GUEST_TOOLS)"
    run=$dir/inst; mkdir -p "$run"
    [ -f "$dir/install.img" ] || "$here/windows/mkinstall.sh" "$iso" "$tools" "$dir/install.img" "$arch" "$wv"
    rm -f "$run/disk.img"; mkfile -n 64g "$run/disk.img"
    # Windows Setup does not recognise an install disk that refuses writes: give it a throwaway clone.
    cp -c "$dir/install.img" "$run/install.img"
    cp "$(vars_template)" "$run/vars.fd"
    rm -rf "$run/tpm"; mkdir -p "$run/tpm"
    t0=$(date +%s)
    # Windows Setup has no driver for virtio-gpu: it draws on the plain framebuffer (ramfb).
    [ "$name" = win11 ] && export DISPLAY_DEV=ramfb
    start "$run/disk.img" "$run/vars.fd" "$run/tpm" "-drive if=none,id=inst,format=raw,file=$run/install.img -device nvme,drive=inst,serial=BCINST,bootindex=1"
    wait_ready "${2:-7200}"
    echo "install took $(($(date +%s) - t0)) s"
    down 300
    mkdir -p "$dir/golden"
    cp -c "$run/disk.img" "$dir/golden/disk.img"; cp -c "$run/vars.fd" "$dir/golden/vars.fd"
    rm -rf "$dir/golden/tpm"; cp -cR "$run/tpm" "$dir/golden/tpm"; rm -f "$dir/golden/tpm/.lock"
    rm -rf "${run:?}"
    echo "golden copy kept in $dir/golden" ;;
  reset)
    alive && die "running: down first"
    [ -f "$dir/golden/disk.img" ] || die "no golden copy in $dir/golden: install first"
    rm -rf "${run:?}"; mkdir -p "$run"
    qemu-img create -q -f qcow2 -b "$dir/golden/disk.img" -F raw "$run/overlay.qcow2"
    cp -c "$dir/golden/vars.fd" "$run/vars.fd"; cp -cR "$dir/golden/tpm" "$run/tpm" ;;
  up)
    alive && die "already running"
    [ -f "$run/overlay.qcow2" ] || die "no overlay in $run: reset first"
    start "$run/overlay.qcow2" "$run/vars.fd" "$run/tpm" "" ;;
  wait-ready) wait_ready "${1:-600}" ;;
  down) down "${1:-180}" ;;
  bake)
    alive && die "running: down first"
    qemu-img commit -q "$run/overlay.qcow2"
    cp -c "$run/vars.fd" "$dir/golden/vars.fd"; rm -rf "$dir/golden/tpm"; cp -cR "$run/tpm" "$dir/golden/tpm"; rm -f "$dir/golden/tpm/.lock" ;;
  job)
    q=${1:?job needs a queue: user or admin} t=${2:-600}
    case $q in user | admin) ;; *) die "unknown queue $q (user or admin)" ;; esac
    id=$(date +%s)-$$; f=$share/jobs/$q/$id
    cat >"$f.tmp"; mv "$f.tmp" "$f.ps1"
    for ((i = 0; i < t * 2; i++)); do [ -f "$f.exit" ] && break; sleep 0.5; done
    [ -f "$f.exit" ] || die "job $id: no answer after $t s"
    sleep 0.3
    # PowerShell writes UTF-16; fall back to the bytes as they are.
    iconv -f UTF-16LE -t UTF-8 "$f.out" 2>/dev/null | tr -d '\r' || cat "$f.out"
    code=$(tr -dc '0-9-' <"$f.exit")
    [ "${code:-1}" = 0 ] && exit 0
    # A Windows exit code that is a multiple of 256 would read as success in a shell.
    [ $((${code:-1} % 256)) = 0 ] && exit 1
    exit "$code" ;;
  put)
    [ $# -ge 1 ] || die "put needs at least one file"
    mkdir -p "$share/in"; cp -c "$@" "$share/in/" 2>/dev/null || cp "$@" "$share/in/"
    for f in "$@"; do echo "\\\\10.0.2.4\\qemu\\in\\$(basename "$f")"; done ;;
  stage-installer)
    need jq
    dist=${1:-$repo/dist}
    [ -f "$dist/bracket-creator_windows_x86_64.zip" ] || die "no $dist/bracket-creator_windows_x86_64.zip: run 'make goreleaser/test' first"
    rm -rf "$share/in/repo"
    mkdir -p "$share/in/repo/packaging/windows" "$share/in/repo/logo/icons" "$share/out"
    cp "$dist/bracket-creator_windows_x86_64.zip" "$share/in/"
    cp "$repo"/packaging/windows/* "$share/in/repo/packaging/windows/"
    cp "$repo/logo/icons/app.ico" "$share/in/repo/logo/icons/"
    cp "$repo/LICENSE" "$repo/README.md" "$share/in/repo/"
    jq -r .version "$dist/metadata.json" >"$share/in/version.txt"
    echo "staged $(cat "$share/in/version.txt"); the installer lands in $share/out" ;;
  shot) qmp raw "{\"execute\":\"screendump\",\"arguments\":{\"filename\":\"$(abspath "${1:?shot needs an output file}")\",\"format\":\"png\"}}" >/dev/null ;;
  keys) for k in "$@"; do qmp keys "$k" >/dev/null; sleep 0.15; done ;;
  # Over VNC, which knows the screen's real size: Windows picks its own resolution (1024x768 on the
  # Windows 11 machine, measured 2026-12-06), so a QMP click scaled to W x H would land in the wrong place.
  click) python3 -I "$here/vnc.py" "$run/vnc.sock" click "${1:?}" "${2:?}" >/dev/null ;;
  type) python3 -I "$here/vnc.py" "$run/vnc.sock" type "${1:?type needs the text}" >/dev/null ;;
  *) die "unknown command $cmd" ;;
esac
