#!/bin/sh
# Sets the custom Herdr app icon. Run again after a Herdr update, which brings back the default one.
set -e
repo=$(cd "$(dirname "$0")/.." && pwd)
app="${1:-/Applications/Herdr.app}"
swift - "$repo/assets/herdr-icon.png" "$app" <<'SWIFT'
import AppKit
let args = CommandLine.arguments
guard let icon = NSImage(contentsOfFile: args[1]),
      NSWorkspace.shared.setIcon(icon, forFile: args[2], options: []) else { print("failed to set icon"); exit(1) }
SWIFT
touch "$app"
killall Dock
echo "set icon on $app"
