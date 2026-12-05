#!/bin/sh
# Makes Herdr load this repo's mods and layout again, e.g. after a git pull. Herdr's file
# watcher doesn't follow the links install.sh makes, so touching the links is what reloads them.
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
touch -h "$home/mods/session-notes" "$home/mods/session-notes-tabs" "$home/layouts/session-notes.json" "$home/layouts/session-notes-sidebar.json"
for m in session-notes session-notes-tabs; do herdr-app check "$home/mods/$m" 2>&1 | grep -v stranded | tail -1; done
