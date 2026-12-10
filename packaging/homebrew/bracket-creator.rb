# The Homebrew cask for the macOS app: it installs Bracket Creator.app, with
# its menu-bar icon, from the release's disk image (packaging/macos/build-dmg.sh).
#
# This file is a template. On each stable release, the "Bump Homebrew cask"
# job in .github/workflows/release-packages.yaml replaces @VERSION@ with the
# tag without its v and @SHA256@ with the disk image's SHA-256, and writes the
# result to Casks/bracket-creator.rb in gitrgoliveira/homebrew-tap. Change the
# cask here, never in the tap, where the next release overwrites it.
#
# The app carries an ad-hoc signature and is not notarised, so the first open
# shows macOS's "Apple could not verify" alert and needs Open Anyway once, as
# the disk image does. There is deliberately no quarantine workaround.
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

  # LSMinimumSystemVersion in packaging/macos/Info.plist.
  depends_on macos: ">= :ventura"

  app "Bracket Creator.app"

  # The remembered folders (launcher.json) and the launch log.
  zap trash: [
    "~/Library/Application Support/bracket-creator",
    "~/Library/Caches/bracket-creator",
  ]
end
