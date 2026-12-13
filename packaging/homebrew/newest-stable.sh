#!/usr/bin/env bash
#
# Prints "yes" when TAG is the newest stable release (vMAJOR.MINOR.PATCH) among
# the repository's tags, else "no". Only that release moves the Homebrew
# formula and cask: brew upgrades a user to whatever version the tap names, a
# lower one included, so a patch to an older line, or a rerun of an old
# release, would take everyone back.
#
# usage: newest-stable.sh TAG [REPOSITORY_URL]
set -euo pipefail

tag="$1"
repo="${2:-https://github.com/gitrgoliveira/bracket-creator}"

refs="$(git ls-remote --tags --refs "$repo" 'refs/tags/v*')"
newest="$(sed -nE 's|^.*refs/tags/(v[0-9]+\.[0-9]+\.[0-9]+)$|\1|p' <<<"$refs" | sort -V | tail -n 1)"
if [ "$tag" = "$newest" ]; then echo yes; else echo no; fi
