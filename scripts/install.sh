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
echo "switch to it with: herdr-app do layout.switch '{\"name\":\"session-notes\"}'"
