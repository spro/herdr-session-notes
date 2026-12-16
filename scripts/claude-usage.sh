#!/bin/sh
# Feed Claude Code's status-line JSON on stdin. Keep only numeric account limits.
limits=$(jq -ce '
  def window($minutes):
    if (.used_percentage | type) == "number" and (.resets_at | type) == "number"
    then {window_minutes: $minutes, used_percent: .used_percentage, resets_at}
    else null end;
  .rate_limits | {primary: (.five_hour | window(300)), secondary: (.seven_day | window(10080))}
  | select(.primary or .secondary)
') || exit 0
file="${CLAUDE_CONFIG_DIR:-$HOME/.claude}/herdr-usage.json"
tmp=$(mktemp "$file.XXXXXX") || exit 1
trap 'rm -f "$tmp"' EXIT
printf '%s\n' "$limits" > "$tmp" && mv -f "$tmp" "$file"
