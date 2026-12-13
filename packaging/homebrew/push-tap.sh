#!/usr/bin/env bash
#
# Commits FILE in the clone of gitrgoliveira/homebrew-tap at TAP and pushes it.
# The formula and the cask are pushed by two jobs at about the same time, so a
# refused push rebases onto the tap's main and tries again. Nothing is pushed
# when FILE did not change.
#
# usage: push-tap.sh TAP FILE MESSAGE
set -euo pipefail

tap="$1" file="$2" message="$3"

git -C "$tap" add "$file"
if git -C "$tap" diff --cached --quiet; then
  echo "${file} is already up to date; nothing to push."
  exit 0
fi
git -C "$tap" config user.name "github-actions[bot]"
git -C "$tap" config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git -C "$tap" commit -m "$message"
for attempt in 1 2 3; do
  if git -C "$tap" push origin HEAD:main; then
    exit 0
  fi
  echo "Push refused (attempt ${attempt}); rebasing onto the tap's main."
  git -C "$tap" pull --rebase origin main
done
echo "::error::Could not push ${file} to gitrgoliveira/homebrew-tap after 3 attempts."
exit 1
