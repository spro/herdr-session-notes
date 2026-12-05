#!/bin/sh
# Links this repo's mods and layout into the Herdr app's config, so herdr loads them from here.
# Safe to run again. Refuses to replace anything that isn't already one of these links.
set -e
repo=$(cd "$(dirname "$0")/.." && pwd)
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
link() {
  src="$repo/$1"; dst="$home/$1"
  if [ -L "$dst" ]; then rm "$dst"; elif [ -e "$dst" ]; then echo "skip: $dst exists and isn't a link" >&2; return 1; fi
  ln -s "$src" "$dst"; echo "linked $dst -> $src"
}
link mods/session-notes
link mods/session-notes-tabs
link layouts/session-notes.json
link layouts/session-notes-sidebar.json
# The command agents use to read and edit their space's note.
bin="$HOME/.local/bin"; mkdir -p "$bin"
if [ -L "$bin/session-note" ] || [ ! -e "$bin/session-note" ]; then
  ln -sf "$repo/scripts/session-note" "$bin/session-note"; echo "linked $bin/session-note"
else echo "skip: $bin/session-note exists and isn't a link" >&2; fi
echo "switch to it with: herdr-app do layout.switch '{\"name\":\"session-notes\"}'"
echo "or, with the sessions sidebar: herdr-app do layout.switch '{\"name\":\"session-notes-sidebar\"}'"
