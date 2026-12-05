#!/usr/bin/env bash
#
# Builds the macOS app, Bracket Creator.app, and the DMG it ships in.
#
# Run it on a Mac (`make package/macos`, or this script from anywhere): the
# menu-bar icon needs cgo, which goreleaser cannot cross-compile, so the app is
# built here rather than by goreleaser (its own darwin binaries carry no icon).
#
# What it does, in order:
#   1. the frontend steps goreleaser's before hooks run: the vendored Preact
#      files (make vendor-frontend), the esbuild bundle (make esbuild-jsx) and
#      go generate, which stamps the version from VERSION, GIT_COMMIT and
#      BUILD_DATE when they are set, as on a release, or from git otherwise;
#   2. the program for arm64 and for amd64, with cgo, joined by lipo into one
#      universal program file;
#   3. the app icon from logo/icons/app-1024.png (sips, iconutil);
#   4. the .app bundle with packaging/macos/Info.plist, its version keys set
#      to the stamped version;
#   5. an ad-hoc signature (codesign -s -): a downloaded, quarantined copy
#      with no signature at all is reported as damaged, while an ad-hoc one
#      gets the usual "unidentified developer" question;
#   6. the DMG (hdiutil), holding the app and a link to /Applications to drag
#      it onto.
#
# Settings (environment):
#   OUT_DIR    where the app and the DMG are written (default: bin/macos)
#   VERSION, GIT_COMMIT, BUILD_DATE   passed to go generate unchanged
#
# Output: $OUT_DIR/Bracket Creator.app and
#         $OUT_DIR/bracket-creator_<version>_darwin_universal.dmg

set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
	echo "build-dmg.sh: this builds the macOS app and must run on macOS." >&2
	exit 1
fi
for tool in go lipo sips iconutil codesign hdiutil plutil clang; do
	if ! command -v "$tool" >/dev/null 2>&1; then
		echo "build-dmg.sh: $tool was not found; install the Xcode command line tools (xcode-select --install) and Go." >&2
		exit 1
	fi
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT"

OUT_DIR="${OUT_DIR:-bin/macos}"
mkdir -p "$OUT_DIR"
OUT_DIR="$(cd "$OUT_DIR" && pwd)"

APP_NAME="Bracket Creator"
BIN_NAME="bracket-creator"
PLIST_SRC="$SCRIPT_DIR/Info.plist"
ICON_SRC="$ROOT/logo/icons/app-1024.png"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/bracket-creator-dmg.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# 1. Frontend and build metadata, as goreleaser's before hooks make them.
make vendor-frontend
make esbuild-jsx
go generate ./...

STAMPED_VERSION="$(cat internal/cmd/version/version.txt)"
if [[ -z "$STAMPED_VERSION" ]]; then
	echo "build-dmg.sh: go generate wrote no version." >&2
	exit 1
fi
# CFBundleShortVersionString takes up to three numbers ("2.7.0"); a tag such
# as v2.7.0 or a describe string such as v2.7.0-3-gabc1234 gives its numbers,
# and a build from a branch or a commit (even an all-digit sha) carries 0.0.0.
BUNDLE_VERSION="$(printf '%s' "$STAMPED_VERSION" | sed -nE 's/^v?([0-9]+(\.[0-9]+){1,2})([-+].*)?$/\1/p')"
BUNDLE_VERSION="${BUNDLE_VERSION:-0.0.0}"
# The file name carries the stamped version with anything outside letters,
# digits, dots and hyphens replaced, so a branch name cannot add a folder.
FILE_VERSION="$(printf '%s' "$STAMPED_VERSION" | tr -c 'A-Za-z0-9.-' '_')"

# 2. One program per architecture, with cgo for the menu-bar icon, then one
# universal file. Go 1.27 needs macOS 13; the C part is compiled for the
# version Info.plist names, so the app does not ask for a newer macOS than it
# says (clang otherwise targets the macOS of the build machine).
MIN_MACOS="$(plutil -extract LSMinimumSystemVersion raw -o - "$PLIST_SRC")"
for arch in arm64 amd64; do
	echo "Building $BIN_NAME for darwin/$arch with cgo..."
	CGO_ENABLED=1 GOOS=darwin GOARCH="$arch" MACOSX_DEPLOYMENT_TARGET="$MIN_MACOS" \
		go build -buildvcs=false -trimpath -ldflags "-s -w" \
		-o "$WORK/$BIN_NAME-$arch" .
done
lipo -create -output "$WORK/$BIN_NAME" "$WORK/$BIN_NAME-arm64" "$WORK/$BIN_NAME-amd64"
for arch in arm64 x86_64; do
	if ! lipo "$WORK/$BIN_NAME" -verify_arch "$arch"; then
		echo "build-dmg.sh: the universal program has no $arch part." >&2
		exit 1
	fi
done

# 3. The app icon: every size macOS asks of an .iconset, from the 1024 px PNG.
ICONSET="$WORK/AppIcon.iconset"
mkdir -p "$ICONSET"
for size in 16 32 128 256 512; do
	sips -z "$size" "$size" "$ICON_SRC" --out "$ICONSET/icon_${size}x${size}.png" >/dev/null
	double=$((size * 2))
	sips -z "$double" "$double" "$ICON_SRC" --out "$ICONSET/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns -o "$WORK/AppIcon.icns" "$ICONSET"

# 4. The bundle.
APP="$OUT_DIR/$APP_NAME.app"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$WORK/$BIN_NAME" "$APP/Contents/MacOS/$BIN_NAME"
chmod 755 "$APP/Contents/MacOS/$BIN_NAME"
cp "$WORK/AppIcon.icns" "$APP/Contents/Resources/AppIcon.icns"
cp "$PLIST_SRC" "$APP/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$BUNDLE_VERSION" "$APP/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$BUNDLE_VERSION" "$APP/Contents/Info.plist"
plutil -lint "$APP/Contents/Info.plist" >/dev/null
printf 'APPL????' >"$APP/Contents/PkgInfo"

# 5. Ad-hoc signature over the whole bundle (it seals Info.plist and the icon
# too), then a strict check of it.
codesign --force --sign - --timestamp=none "$APP"
codesign --verify --strict --verbose=1 "$APP"

# 6. The DMG: the app beside a link to /Applications.
STAGE="$WORK/dmg"
mkdir -p "$STAGE"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
DMG="$OUT_DIR/${BIN_NAME}_${FILE_VERSION}_darwin_universal.dmg"
rm -f "$DMG"
hdiutil create -volname "$APP_NAME" -srcfolder "$STAGE" -fs HFS+ -format UDZO -ov "$DMG" >/dev/null
hdiutil verify "$DMG" >/dev/null

echo "App: $APP"
echo "DMG: $DMG (version $STAMPED_VERSION, bundle version $BUNDLE_VERSION, macOS $MIN_MACOS or later)"
