#!/bin/sh
# Live reload while editing in this repo. Herdr's file watcher doesn't follow the links
# install.sh makes, so on every save this touches the link, which makes herdr reload it.
# Needs entr (brew install entr). Ctrl-C to stop.
repo=$(cd "$(dirname "$0")/.." && pwd)
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
cd "$repo" || exit 1
while true; do
  # -d: exit when a new file appears, so the loop picks it up; -n: no tty needed.
  find mods layouts -type f | entr -dnp sh -c "
    touch -h '$home/mods/session-notes' '$home/mods/session-notes-tabs' '$home/layouts/session-notes.json'
    for m in session-notes session-notes-tabs; do herdr-app check '$home/mods/'\$m 2>&1 | grep -v stranded | tail -1; done"
  [ $? -eq 2 ] || break
done
