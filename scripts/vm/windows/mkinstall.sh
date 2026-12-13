#!/bin/bash
# Builds a FAT32 install disk (raw, sparse) from a Windows ISO: the ISO's files (install.wim split to fit FAT32),
# autounattend.xml, and \bc with setup.cmd, the job runner and the VirtIO drivers for this Windows.
# Usage: mkinstall.sh <windows.iso> <utm-guest-tools.iso> <out.img> <arm64|amd64> <w11|w10>
# windows.sh install calls it once per machine; the disk is kept beside the machine and reused.
# The product key is Microsoft's published generic key for Windows Pro: it installs without activating.
set -euo pipefail
iso=$1 tools=$2 out=$3 arch=$4 winver=$5
here=$(cd "$(dirname "$0")" && pwd)
drvarch=$([ "$arch" = arm64 ] && echo ARM64 || echo amd64)
tmp=$(mktemp -d)
cleanup() { for m in "$tmp"/iso "$tmp"/tools; do hdiutil detach -force "$m" >/dev/null 2>&1 || true; done; [ -n "${dev:-}" ] && hdiutil detach -force "$dev" >/dev/null 2>&1 || true; rm -rf "${tmp:?}"; }
trap cleanup EXIT
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$tmp/iso" "$iso" >/dev/null
hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$tmp/tools" "$tools" >/dev/null
wim=$tmp/iso/sources/install.wim; [ -f "$wim" ] || wim=$tmp/iso/sources/install.esd
index=$(wimlib-imagex info "$wim" | awk '/^Index:/{i=$2} /^Edition ID:/{if($3=="Professional")print i}' | head -1)
[ -n "$index" ] || { echo "no Pro edition in $wim" >&2; exit 1; }
size_mb=$(( $(du -sm "$tmp/iso" | cut -f1) + 1536 ))
rm -f "$out"; mkfile -n "${size_mb}m" "$out"
dev=$(hdiutil attach -imagekey diskimage-class=CRawDiskImage -nomount "$out" | head -1 | awk '{print $1}')
diskutil partitionDisk "$dev" 1 MBR FAT32 WININSTALL 100% >/dev/null
vol=$(diskutil info "${dev}s1" | awk -F': *' '/Mount Point/{print $2}')
touch "$vol/.metadata_never_index"
rsync -rt --exclude /sources/install.wim "$tmp/iso/" "$vol/"
if [ "$(stat -f %z "$wim")" -gt 4294967295 ] && [ "${wim##*.}" = wim ]; then
  wimlib-imagex split "$wim" "$vol/sources/install.swm" 3800 >/dev/null
elif [ "${wim##*.}" = wim ]; then
  cp "$wim" "$vol/sources/"
fi
sed -e "s/@ARCH@/$arch/g" -e "s/@INDEX@/$index/g" -e "s/@KEY@/VK7JG-NPHTM-C97JM-9MPGT-3V66T/g" "$here/autounattend.xml.tmpl" > "$vol/autounattend.xml"
mkdir -p "$vol/bc/drivers"
cp "$here/setup.cmd" "$here/agent.ps1" "$here/firstlogon.ps1" "$vol/bc/"
for d in "$tmp/tools/Drivers"/*; do
  src="$d/$winver/$drvarch"; [ -d "$src" ] && cp -R "$src" "$vol/bc/drivers/$(basename "$d")"
done
dot_clean -m "$vol" 2>/dev/null || true; find "$vol" -name '._*' -delete
sync
diskutil unmountDisk "$dev" >/dev/null
hdiutil detach "$dev" >/dev/null; dev=
echo "built $out: Pro is image $index, drivers: $(ls "$tmp/tools/Drivers" | wc -l | tr -d ' ') folders scanned"
