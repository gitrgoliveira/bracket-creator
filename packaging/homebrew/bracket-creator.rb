# The Homebrew cask for the macOS app: it installs Bracket Creator.app, with
# its menu-bar icon, from the release's disk image (packaging/macos/build-dmg.sh).
#
# This file is a template. On each stable release, the "Bump Homebrew cask"
# job in .github/workflows/release-packages.yaml replaces @VERSION@ with the
# tag without its v and @SHA256@ with the disk image's SHA-256, and writes the
# result to Casks/bracket-creator.rb in gitrgoliveira/homebrew-tap. Change the
# cask here, never in the tap, where the next release overwrites it.
#
# The app carries an ad-hoc signature and is not notarised: notarisation needs
# a paid Apple Developer ID, which this free app does not have. A copy marked
# as downloaded (com.apple.quarantine) therefore opens only after macOS's
# "Apple could not verify" alert and Open Anyway in System Settings. The
# maintainer decided that installing should show no such warning, so the
# postflight below clears that mark from the installed app. This is acceptable
# only in our own tap (gitrgoliveira/tap), whose users chose to trust it with
# `brew trust`; homebrew/cask does not accept casks that remove quarantine.
#
# There is no binary stanza: the bracket-creator command belongs to the
# formula (Formula/bracket-creator.rb), which builds from source with no icon.
cask "bracket-creator" do
  version "@VERSION@"
  sha256 "@SHA256@"

  url "https://github.com/gitrgoliveira/bracket-creator/releases/download/v#{version}/bracket-creator_v#{version}_darwin_universal.dmg"
  name "Bracket Creator"
  desc "Kendo tournament brackets and live-tournament app"
  homepage "https://github.com/gitrgoliveira/bracket-creator"

  livecheck do
    url :url
    strategy :github_latest
  end

  # LSMinimumSystemVersion in packaging/macos/Info.plist; the symbol means
  # this release or a later one.
  depends_on macos: :ventura

  app "Bracket Creator.app"

  # Clears the download mark so the app opens with no Gatekeeper alert; see
  # the header comment for why.
  postflight_steps do
    run "/usr/bin/xattr", args: ["-dr", "com.apple.quarantine", "{{appdir}}/Bracket Creator.app"]
  end

  # The remembered folders (launcher.json) and the launch log.
  zap trash: [
    "~/Library/Application Support/bracket-creator",
    "~/Library/Caches/bracket-creator",
  ]
end
