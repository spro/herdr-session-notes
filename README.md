# herdr-session-notes

A notes panel for the [Herdr](https://herdr.dev) app: markdown notes for each space, one per
day, edited in place like Notion, with live links to your herdr sessions. An optional layout
also replaces Herdr's Spaces and Agents lists with one list of every space and its sessions.

- **Live editing.** Every line is editable where it sits. `# ` makes a heading, `- ` a list,
  `[] ` a to-do (Cmd-Enter ticks it), `> ` a quote, ```` ``` ```` a code block; `**bold**`,
  `*italic*`, `~~strike~~` and `` `code` `` style as you type. Cmd-B / Cmd-I wrap a selection.
- **Folding.** The chevron at the right of a heading (or Cmd-Enter on it) hides everything down to the next
  heading at its level or above. Folds are remembered per note, not written to the file;
  `#keep` sections stay folded in the next note.
- **Ready to check.** When an agent finishes a to-do it marks it `[?]`, not done. Click the `?` box
  (or Cmd-Enter) to tick it off, and click again to reopen it. It counts as open until you do.
- **To-dos across spaces.** **To-dos** at the top of the sessions sidebar (or in the command palette)
  lists every space's open to-dos with their next step, grouped by space: what needs you first, then
  what's not started, where an agent stopped, and what's running. Click one to go to its line, or its
  status to open the session. Nested to-dos count toward their parent ("2 of 5 done") and get their
  own row only when they're ready to check or have their own session. Tick, reopen or drop a to-do
  there (dropped is `[-]`: closed without being done), tick a next step, or press **Continue** to
  ask a stopped session to go on from its next steps. **Recap** there shows what was finished, worked
  on and added in each space today, on the last active day or over the last 7 days (with the open
  to-dos that haven't moved), from the daily copies kept in `.daily`.
- **Session chips.** `[label](herdr://tab/<id>)` links show as chips with the tab's live name,
  its program icon and status ("working 12m", "needs you", "done", "idle"). Click to open.
  The header counts the linked sessions that need you; click it to go to the next one.
- **Web and file links.** `[label](https://…)`, `[label](file:///…)` and bare `https://…` or
  `file:///…` addresses show as links. A click opens them in the Mac's default app.
- **`@` mentions.** Type `@` to link a tab or space, or start a new agent tab (any of your
  installed agents or `keys.json` launchers) with the rest of the line as its first message.
  `@name` names the tab; pick New tab straight after `@` and Haiku gives it a short lowercase
  name from the line (through `claude -p`, about two seconds after it starts), in the tab and
  the note. With nothing typed, Enter starts a new tab with your most recent agent; the menu
  shows two agents and this space's tabs first, with the rest under More agents or a search.
- **Follow-ups.** Cmd-Shift-Enter sends a line to the agent linked on it, or on the item it's
  nested under, so you can ask the session already on a task without leaving the note.
- **Agents edit alongside you.** When the file changes while you type, both sets of changes are
  merged block by block and saved; where you and the agent changed the same lines, yours stay
  and the lines the agent added follow them. Source mode still asks which to keep. If saving
  fails, use **Retry**. If you switch spaces first, return to the note to resolve the draft
  before closing or reloading Herdr. The draft stays in memory only.
- **Dated notes.** **+ Note** starts a note for today (`<space>-<date>.md`). If the last note
  has open to-dos, a checkbox beside it moves them over, with the lines under each; the last note
  keeps its ticked ones and says where the rest went. The checkbox starts ticked and remembers
  your choice. Click the date in the header for the
  space's other notes, newest first, with how many to-dos each still has open. An older note
  you open stays open for that space until you press + Note or restart; Today/Newest goes back.
  Tag a line `#keep` (or a heading, for its whole section) and each new note starts with a copy
  of it, handy for links you want every day.
- **Sessions sidebar** (the `session-notes-sidebar` layout): each space with its tabs under it,
  their live status and for how long, in place of Herdr's Spaces and Agents lists. Click to go
  there; "N need you" goes to the next waiting tab. The chevron on a space hides its tabs
  (except ones waiting on you), and stays that way across restarts. A bar on the left of each
  tab shows how recently it changed, red when just now, then yellow, then fading to gray over
  2 hours. Drag a tab onto another tab in the same space to reorder it. A line shows
  where it will land. Drag a tab onto another space’s name or tabs on the same machine to
  move it there with all its panes. The destination expands. Moving the last tab closes the
  empty space and leaves its notes on disk. Drag a space by its name to reorder it.
  With spaces on more than one machine, each machine's spaces sit under its name, and a space can only
  be reordered within its machine.
  Herdr's + button and right-click space menu still work.
  The expanded sidebar shows the latest Codex and Claude usage percentages at the bottom. Hover over
  a limit for its local reset time. Every 30 seconds while visible, Python 3 checks recent
  local Codex session logs (`$CODEX_HOME/sessions` or `~/.codex/sessions`). Only reported,
  unexpired limits appear. Figures can lag until the next usage report.
- Notes are plain files in `~/notes/herdr/<repo>/`, tied to their space by front matter
  (`herdr-space: <id>`), so agents can read and write them too.

## Claude usage in the sidebar

Claude Code can report five-hour and weekly limits through its [status line](https://code.claude.com/docs/en/statusline).
Copy `scripts/claude-usage.sh` to `~/.claude/herdr-usage.sh` and make it executable. In your
existing shell status line, after reading the JSON into `input`, add this line (requires `jq`).

```sh
printf '%s' "$input" | "$HOME/.claude/herdr-usage.sh" 2>/dev/null || true
```

The helper saves only numeric limit data to `~/.claude/herdr-usage.json` (or under
`$CLAUDE_CONFIG_DIR`). The sidebar shows Claude once a status update includes limits.

## Agents and the note

`scripts/session-note` (linked to `~/.local/bin` by the installer) lets an agent read and update
the notes for the space its terminal is in: `show` (the newest note), `mine` (the items and
sections that mention its tab, from all of the space's notes), `status`, `add --under`, `check`,
`replace`, `undo`. `status` keeps one short `Status:` and any `Next:` steps under a task, replacing the
last ones, so the note says what's true now and what should happen next. `check` marks a to-do ready for
you, and agents are told to add to-dos for new tasks you give them mid-session. Lines an agent names are looked for in the notes that link its tab and the
newest note, so it still finds its to-dos after a new day's note starts; plain `add` writes
to the newest note. Edits are small patches with a version
check, and a copy of the note is saved to `~/notes/herdr/.history/` before each one.
Repeated `undo` commands step back through edits across the space. The CLI retains up to 50
edits and 50 undo backups per note. Older backups with only a filename are eligible for
undo when that filename is unique in the space and the saved space ID matches.
`session-note --rule` prints the instructions for agents; for Claude Code, run it from a
SessionStart hook, and `session-note context` from a UserPromptSubmit hook to show an agent
its parts of the note when they change. A Stop hook running `session-note stop` asks an agent once
to update its to-do when a turn of two minutes or more left it untouched; if it still doesn't, the
to-dos dialog says its status may be out of date. Codex takes the same two hooks in `~/.codex/hooks.json`
(same format as Claude's `hooks` setting); use `session-note --rule codex` for Codex.
Codex asks you to trust new hooks before it runs them.

### Session Viz

- Claude's existing `session-note --rule` SessionStart hook now records the session ID from stdin.
- For Codex, use the above hook or add just `session-note record codex` as a SessionStart command for linking without prompt instructions.
- For Pi, from this repo run `mkdir -p ~/.pi/agent/extensions && ln -s "$PWD/scripts/session-notes.ts" ~/.pi/agent/extensions/session-notes.ts`, then `/reload`.

With these enabled, sessions started in Herdr append their provider, session ID, space, terminal, tab and time to `~/notes/herdr/.sessions.jsonl`. The file contains no chat text. Reload the mod for editor changes. To-dos carry an HTML comment with a stable ID and previous note dates. New #keep copies get fresh IDs. The editor and CLI retain the first pre-edit copy each day under `.daily` for past recaps. Unlike the 50-copy undo history, these daily copies and the registration log are not automatically pruned. Keep the notes folder private.

## Install

```sh
./scripts/install.sh                                   # links mods/ and layouts/ into ~/.config/herdr-app
herdr-app do layout.switch '{"name":"session-notes"}'  # then press Notes in the tab bar
herdr-app do layout.switch '{"name":"session-notes-sidebar"}'  # the same, with the sessions sidebar
```

After a `git pull`, run `./scripts/reload.sh` so Herdr loads the new version (it doesn't
notice changes behind the links by itself).

`layouts/session-notes.json` is Herdr's 0.1.19 `main` layout with the notes panel added;
`layouts/session-notes-sidebar.json` is the same with the sessions list in place of the Spaces
and Agents lists; `mods/session-notes-tabs` is Herdr's `sheet-tabs` tab bar with a Notes button.

## Develop

- `scripts/dev.sh` runs `reload.sh` on every save (needs `entr`).
- `node --test mods/session-notes/tests/*.mjs` tests the Markdown parser, merges, moving open
  to-dos and editor saves with simulated file I/O (Node 22+, no app needed).
- `python3 -m unittest discover scripts/tests` tests `session-note` with dated notes, using
  stand-in `hc` and `herdr-app` commands and a temporary notes folder.
- `mods/session-notes/tests/realtest.sh` tests it in the running app: a scripted self-test
  (`herdr-app do session-notes.selftest`), then real keystrokes through Hammerspoon's `hs` CLI.
  It uses a scratch space and removes it afterwards.

## License

Apache 2.0, see [LICENSE](LICENSE).

`layouts/session-notes.json`, `layouts/session-notes-sidebar.json` and `mods/session-notes-tabs/`
(`main.js`, `sidebar.js`) are copies of Herdr's `main` layout and `sheet-tabs` mod, also Apache 2.0
([Herdr's license](licenses/herdr-LICENSE)). The changes add the notes panel to the layouts,
the sessions list to the sidebar one, and a Notes button to the tab bar.
