#!/bin/bash
# The macOS checks run on the developer's own Mac, with no virtual machine. This script keeps that run apart
# from the developer's own Bracket Creator: their files are moved aside first and put back after, the test
# app runs from a scratch Applications folder, and the privacy answers given to it are reset at the end.
#
# macos.sh <command> ...
#   save              move the developer's own Bracket Creator files aside (the remembered folders, the
#                     launch log, ~/Documents/Bracket Creator); refused while any Bracket Creator runs
#   install <dmg>     copy the app out of the disk image into $BC_VM_ROOT/macos/Applications, marked as
#                     downloaded from the internet (the quarantine mark), so Gatekeeper checks it as a download
#   open              open the test app, as a double-click in Finder does
#   stop              stop the test app (SIGTERM, as Ctrl+C does) and wait until it has stopped
#   restore           stop the test app, move everything the run made into $BC_VM_ROOT/macos/runs/<time>,
#                     put the developer's own files back, and reset the test app's privacy answers (tccutil)
#
# Nothing is deleted: the run's files are kept under $BC_VM_ROOT/macos/runs until you remove them.
# The privacy answers belong to the app's bundle id, so a copy of Bracket Creator the developer has
# installed asks for the Documents folder once more after a restore.
set -euo pipefail
[ $# -ge 1 ] || { awk 'NR > 1 && /^set /{exit} NR > 1' "$0"; exit 2; }
cmd=$1; shift
# shellcheck source=common.sh
. "$(dirname "$0")/common.sh"
[ "$(uname -s)" = Darwin ] || die "macos.sh runs on the Mac itself"
dir=$root/macos apps=$root/macos/Applications saved=$root/macos/saved
app=$apps/Bracket\ Creator.app
exe=$app/Contents/MacOS/bracket-creator

# The developer's own files, where the app keeps them on macOS (os.UserConfigDir, os.UserCacheDir and the
# suggested tournament folder, internal/launcher/paths.go and suggest.go).
own=("$HOME/Library/Application Support/bracket-creator" "$HOME/Library/Caches/bracket-creator" "$HOME/Documents/Bracket Creator")

# Process ids whose program is exactly $1 (ps names the program file, not the command line, so a shell
# that mentions the path never matches). With no argument: any program named bracket-creator.
pids() { ps -axo pid=,comm= | awk -v p="${1:-}" '{ pid = $1; sub(/^ *[0-9]+ /, "") } (p != "" && $0 == p) || (p == "" && $0 ~ /(^|\/)bracket-creator$/) { print pid }'; }

stop_app() {
  local p i
  p=$(pids "$exe")
  [ -n "$p" ] || return 0
  # shellcheck disable=SC2086 # one or more process ids
  kill -TERM $p
  for ((i = 0; i < 30; i++)); do [ -z "$(pids "$exe")" ] && { echo "the test app has stopped"; return 0; }; sleep 1; done
  die "the test app is still running after 30 s (process $p)"
}

bundle_id() { /usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Contents/Info.plist"; }

case $cmd in
  save)
    [ -e "$saved" ] && die "a save is already kept in $saved: restore it first"
    [ -z "$(pids)" ] || die "a Bracket Creator is running: quit it first, so its files can be moved"
    mkdir -p "$saved"
    for f in "${own[@]}"; do
      [ -e "$f" ] || continue
      mkdir -p "$saved$(dirname "$f")"
      mv "$f" "$saved$f"
      echo "moved aside: $f"
    done
    echo "saved in $saved" ;;
  install)
    dmg=${1:?install needs the disk image (make package/macos writes it into bin/macos)}
    [ -d "$saved" ] || die "run save first, so the test run cannot touch your own Bracket Creator files"
    [ -z "$(pids "$exe")" ] || die "the test app is running: stop it first"
    mnt=$(mktemp -d)
    hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mnt" "$dmg" >/dev/null
    trap 'hdiutil detach -force "$mnt" >/dev/null 2>&1 || true; rmdir "$mnt" 2>/dev/null || true' EXIT
    [ -d "$mnt/Bracket Creator.app" ] || die "no Bracket Creator.app in $dmg"
    mkdir -p "$apps"
    if [ -e "$app" ]; then mkdir -p "$dir/runs"; mv "$app" "$dir/runs/Bracket Creator $(date +%Y%m%d-%H%M%S).app"; fi
    ditto "$mnt/Bracket Creator.app" "$app"
    # The mark a browser sets on a download: 0083 is "downloaded, not yet opened", then the time in hex.
    xattr -w -r com.apple.quarantine "0083;$(printf %x "$(date +%s)");Safari;" "$app"
    echo "$app" ;;
  open)
    [ -d "$app" ] || die "no test app in $apps: install first"
    open "$app" ;;
  stop) stop_app ;;
  restore)
    # Without a save, the files in place are the developer's own: never move them.
    [ -d "$saved" ] || die "nothing was saved, so there is nothing to put back (run save before a test run)"
    stop_app
    out=$dir/runs/$(date +%Y%m%d-%H%M%S)
    for f in "${own[@]}"; do
      [ -e "$f" ] || continue
      mkdir -p "$out$(dirname "$f")"
      mv "$f" "$out$f"
    done
    for f in "${own[@]}"; do
      [ -e "$saved$f" ] || continue
      mkdir -p "$(dirname "$f")"
      mv "$saved$f" "$f"
      echo "put back: $f"
    done
    # Only empty folders are left: rmdir refuses anything that still holds a file.
    find "$saved" -depth -type d -exec rmdir {} \; 2>/dev/null || true
    [ ! -e "$saved" ] || die "files are still in $saved: put them back by hand"
    if [ -d "$app" ]; then
      id=$(bundle_id)
      if tccutil reset All "$id" >/dev/null; then echo "privacy answers reset for $id"; else echo "tccutil could not reset the privacy answers for $id: reset them in System Settings > Privacy & Security" >&2; fi
      mkdir -p "$out"; mv "$app" "$out/"
    fi
    echo "this run's files are kept in $out" ;;
  *) die "unknown command $cmd" ;;
esac
