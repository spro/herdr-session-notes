# herdr-session-notes

A notes panel for the [Herdr](https://herdr.dev) app: one markdown note per space, edited in
place like Notion, with live links to your herdr sessions.

- **Live editing.** Every line is editable where it sits. `# ` makes a heading, `- ` a list,
  `[] ` a to-do (Cmd-Enter ticks it), `> ` a quote, ```` ``` ```` a code block; `**bold**`,
  `*italic*`, `~~strike~~` and `` `code` `` style as you type. Cmd-B / Cmd-I wrap a selection.
- **Session chips.** `[label](herdr://tab/<id>)` links show as chips with the tab's live name,
  its program icon and status ("working 12m", "needs you", "done", "idle"). Click to open.
  The header counts the linked sessions that need you; click it to go to the next one.
- **Web and file links.** `[label](https://…)`, `[label](file:///…)` and bare `https://…` or
  `file:///…` addresses show as links. A click opens them in the Mac's default app.
- **`@` mentions.** Type `@` to link a tab or space, or start a new agent tab (any of your
  installed agents or `keys.json` launchers) with the rest of the line as its first message.
- **Follow-ups.** Cmd-Shift-Enter sends a line to the agent linked on it, or on the item it's
  nested under, so you can ask the session already on a task without leaving the note.
- **Agents edit alongside you.** When the file changes while you type, both sets of changes are
  merged block by block and saved; where you and the agent changed the same lines, yours stay
  and the lines the agent added follow them. (Source mode still asks which to keep.)
- Notes are plain files in `~/notes/herdr/<repo>/`, tied to their space by front matter
  (`herdr-space: <id>`), so agents can read and write them too.

## Agents and the note

`scripts/session-note` (linked to `~/.local/bin` by the installer) lets an agent read and update
the note for the space its terminal is in: `show`, `mine` (the items and sections that mention
its tab), `add --under`, `check`, `replace`, `undo`. Edits are small patches with a version
check, and a copy of the note is saved to `~/notes/herdr/.history/` before each one.
`session-note --rule` prints the instructions for agents; for Claude Code, run it from a
SessionStart hook, and `session-note context` from a UserPromptSubmit hook to show an agent
its parts of the note when they change. Codex takes the same two hooks in `~/.codex/hooks.json`
(same format as Claude's `hooks` setting); Codex asks you to trust new hooks before it runs them.

## Install

```sh
./scripts/install.sh                                   # links mods/ and layouts/ into ~/.config/herdr-app
herdr-app do layout.switch '{"name":"session-notes"}'  # then press Notes in the tab bar
```

After a `git pull`, run `./scripts/reload.sh` so Herdr loads the new version (it doesn't
notice changes behind the links by itself).

`layouts/session-notes.json` is Herdr's 0.1.19 `main` layout with the notes panel added;
`mods/session-notes-tabs` is Herdr's `sheet-tabs` tab bar with a Notes button.

## Develop

- `scripts/dev.sh` runs `reload.sh` on every save (needs `entr`).
- `node --test mods/session-notes/tests/` tests the markdown parser and the merge, no app needed.
- `mods/session-notes/tests/realtest.sh` tests it in the running app: a scripted self-test
  (`herdr-app do session-notes.selftest`), then real keystrokes through Hammerspoon's `hs` CLI.
  It uses a scratch space and removes it afterwards.

## License

Apache 2.0, see [LICENSE](LICENSE).

`layouts/session-notes.json` and `mods/session-notes-tabs/` (`main.js`, `sidebar.js`) are
copies of Herdr's `main` layout and `sheet-tabs` mod, also Apache 2.0 ([Herdr's license](licenses/herdr-LICENSE)).
The changes add the notes panel to the layout and a Notes button to the tab bar.
