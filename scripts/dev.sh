#!/bin/sh
# Live reload while editing in this repo: runs reload.sh on every save.
# Needs entr (brew install entr). Ctrl-C to stop.
repo=$(cd "$(dirname "$0")/.." && pwd)
cd "$repo" || exit 1
while true; do
  # -d: exit when a new file appears, so the loop picks it up; -n: no tty needed.
  find mods layouts -type f | entr -dnp "$repo/scripts/reload.sh"
  [ $? -eq 2 ] || break
done
