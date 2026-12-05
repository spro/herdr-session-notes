#!/bin/sh
# End-to-end test of the notes panel in the running app.
#  1. `herdr-app do session-notes.selftest`: scripted edits through the real fields (no permissions).
#  2. Real clicks and keystrokes through Hammerspoon (`hs`, needs hs.ipc in ~/.hammerspoon/init.lua).
#     This takes over the keyboard and mouse for about 20 seconds: hands off while it runs.
# It works in a scratch space "session-notes-selftest" and removes it afterwards.
APP="$HOME/.config/herdr-app"
DIR="$HOME/notes/herdr/session-notes-selftest"
NOTE="$DIR/session-notes-selftest.md"
OUT="$APP/data/session-notes-test"
fails=0

# Runs Lua in Hammerspoon; gives up after 10s so a stuck call can't hang the run.
lua() {
  t=$(mktemp); hs -t 5 -c "$1" > "$t" 2>&1 & p=$!
  ( sleep 10; kill $p 2>/dev/null ) & w=$!
  wait $p; kill $w 2>/dev/null; wait $w 2>/dev/null; grep -v '^-- ' "$t"; rm -f "$t"
}
key() { lua "hs.eventtap.keyStroke($1, 0); hs.timer.usleep(200000)" >/dev/null; }
typ() { lua "hs.eventtap.keyStrokes(\"$1\"); hs.timer.usleep(300000)" >/dev/null; }
field() { herdr-app do session-notes.dump >/dev/null; sleep 0.5; python3 -c "import json,sys; d=json.load(open('$OUT/state.json')); print(eval(sys.argv[1]))" "$1"; }
expect() { # name, python expression over d, expected text
  got=$(field "$2")
  if [ "$got" = "$3" ]; then echo "PASS $1"; else echo "FAIL $1: got [$got] want [$3]"; fails=$((fails + 1)); fi
}
json() { python3 -c "import json,sys; print(json.load(sys.stdin)$1)"; }

home_space=$(herdr-app status | json '["space"]')
space=$(herdr-app do space.new '{"name":"session-notes-selftest"}' | json '["space"]')
mkdir -p "$DIR"
herdr-app do layout.select '{"stack":"panel-body","child":"session-notes"}' >/dev/null
herdr-app do layout.show '{"id":"panel"}' >/dev/null
note() { printf -- "---\nherdr-space: %s\n---\n%s" "$space" "$1" > "$NOTE"; sleep 2; }

echo "== self-test"
note "# scratch
"
rm -f "$OUT/results.json"; herdr-app do session-notes.selftest >/dev/null
for _ in $(seq 1 30); do [ -f "$OUT/results.json" ] && break; sleep 1; done
python3 -c "
import json; r = json.load(open('$OUT/results.json'))
for x in r: print('PASS' if x['ok'] else 'FAIL', x['step'], '' if x['ok'] else json.dumps(x['got'])[:200])
raise SystemExit(sum(not x['ok'] for x in r))" || fails=$((fails + 1))

echo "== real input"
note "# Real test
"
frame=$(lua 'local f = hs.application.get("Herdr"):mainWindow():frame(); return string.format("%d %d %d %d", f.x, f.y, f.w, f.h)')
set -- $frame
x=$(( $1 + $3 * 82 / 100 )); y=$(( $2 + $4 * 60 / 100 ))
lua "hs.application.get('Herdr'):activate(); hs.timer.usleep(300000); hs.eventtap.leftClick({x=$x, y=$y}); hs.timer.usleep(200000)" >/dev/null
expect "a click below the text starts a block" "d['focus'] and d['focus']['index']" "1"
typ "# Big"; expect "'# ' typed for real makes a heading" "d['blocks'][1]['type']" "h1"
key '{}, "return"'; typ "- one"; key '{}, "return"'; typ "two"
expect "Return continues a list" "d['body'].split('---\n')[-1] if False else d['body']" "$(printf '# Real test\n\n# Big\n\n- one\n- two\n')"
key '{}, "tab"'; expect "Tab indents" "d['blocks'][-1]['indent']" "1"
key '{"shift"}, "tab"'; key '{}, "up"'; expect "Up moves to the block above" "d['focus']['value']" "one"
key '{}, "down"'; key '{"cmd"}, "right"'; key '{}, "return"'; key '{}, "return"'
expect "Return on an empty item leaves the list" "d['blocks'][d['focus']['index']]['type']" "p"
typ "[] todo"; key '{"cmd"}, "return"'; expect "Cmd-Return ticks a to-do" "d['blocks'][d['focus']['index']]['checked']" "True"
key '{"shift"}, "return"'; typ "more"; expect "Shift-Return keeps a line in the block" "d['focus']['value']" "$(printf 'todo\nmore')"
key '{}, "return"'; key '{}, "return"'; typ "x @zzzq"; expect "@ opens the menu with the top item chosen" "d['mention'] and d['mention']['sel']" "0"
key '{}, "escape"'; key '{}, "delete"'; key '{}, "delete"'; expect "Esc closes it; Backspace deletes" "(d['mention'], d['focus']['value'])" "(None, 'x @zz')"
key '{}, "return"'; typ "**bold** and _it_"
expect "**bold** and _it_ typed for real become tokens" "sorted(t['text'] for t in d['focus']['tokens'])" "['**bold**', '_it_']"
key '{"shift"}, "left"'; key '{"shift"}, "left"'; key '{"cmd"}, "i"'
expect "Cmd-I on an italic word removes the italic" "d['blocks'][d['focus']['index']]['text']" "**bold** and it"
key '{"shift"}, "left"'; key '{"shift"}, "left"'; key '{"cmd"}, "b"'
expect "Cmd-B wraps the selection" "d['blocks'][d['focus']['index']]['text']" "**bold** and **it**"
key '{}, "return"'; typ "reply with just pong @scratch agent"; key '{}, "return"'; sleep 8
linked=$(field "__import__('re').findall(r'herdr://tab/(\\w+)', d['body'])[-1:]")
shown=$(herdr-app status | json '["tab"]')
if [ "$linked" = "['$shown']" ]; then echo "PASS @ New tab links the tab and switches to it"; else echo "FAIL @ New tab: linked $linked, shown $shown"; fails=$((fails + 1)); fi
term=$(herdr-app ls | python3 -c "
import json, sys
for s in json.load(sys.stdin)['spaces']:
    for t in s['tabs']:
        if t['id'] == '$shown' and t['terminals']: print(t['terminals'][0]['terminal'])")
if hc read "$term" --lines 200 2>/dev/null | grep -q "reply with just pong$"; then echo "PASS the line, without its @name, is sent to the new agent"; else echo "FAIL the line didn't reach the new agent ($term)"; fails=$((fails + 1)); fi
herdr-app shot "$OUT/newtab.png" >/dev/null
herdr-app shot "$OUT/realtest.png" >/dev/null

echo "== cleanup"
herdr-app do space.close "{\"id\":\"$space\",\"confirmed\":true}" >/dev/null
rm -rf "$DIR"
[ -n "$home_space" ] && herdr-app do space.select "{\"id\":\"$home_space\"}" >/dev/null
echo "screenshot: $OUT/realtest.png"
[ $fails -eq 0 ] && echo "ALL PASSED" || echo "$fails FAILED"
exit $fails
