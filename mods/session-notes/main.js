// Session notes: a markdown note per space, edited block by block like Notion, with live links
// to herdr tabs, spaces and agents. Notes live in ~/notes/herdr/<repo>/<name>.md; front
// matter `herdr-space: <id>` ties one to its space. Links look like
// [label](herdr://tab/<id>) and draw live status.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, EditorState, Editor, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import {
  spaces, agents, panes, focused, theme, settings, run, exec, home, appHome, checking, knownAgents, notify,
  readTextFile, writeTextFile, watchFolder, window, nextCommand, props,
} from "herdr";
import * as fs from "fs/promises";
import { dump, selftest } from "./selftest.js";
import { parse, serialize, shortcut, block, blockKey, merge3, LIST, TEXT } from "./blocks.js";

const ROOT = () => `${home()}/notes/herdr`;
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const CODE = /`([^`\n]+)`/g;
const LINK = /\[([^\]\n]*)\]\((herdr:\/\/(tab|space|terminal)\/([^)\s]+))\)/g;
// A web or file link, [label](https://…) or [label](file:///…), or a bare https:// or file:// address
// (not its trailing punctuation). A click opens it with the Mac's default app for it.
const WEB = /\[([^\]\n]*)\]\(((?:https?|file):\/\/[^)\s]+)\)|(?<![\w<])((?:https?|file):\/\/[^\s<>()\]]*[^\s<>()\].,;:!?'"])/g;
const urlOf = (text) => /\(((?:https?|file):\/\/[^)\s]+)\)$/.exec(text)?.[1] ?? (/^(?:https?|file):\/\//.test(text) ? text : null);
const STATUS_WORD = { blocked: "needs you", working: "working", done: "done", idle: "idle" };
// Note text uses the system font: herdr's bundled UI font has no bold or italic faces.
const TEXT_FONT = ".SystemUIFont";
const SIZE = { h1: 24, h2: 19, h3: 16, p: 14, ul: 14, ol: 14, todo: 14, quote: 14, code: 12.5, raw: 13 };
const PLACEHOLDER = { p: "Type '#' for a heading, '-' for a list, '[]' for a todo", h1: "Heading 1", h2: "Heading 2", h3: "Heading 3", ul: "List", ol: "List", todo: "To-do", quote: "Quote", code: "Code" };

// A theme color at alpha `a` (hex pair), whether or not it already has one.
const alpha = (c, a) => (typeof c === "string" && c.startsWith("#") ? c.slice(0, 7) + a : c);
const BLOCK_KEYS = { enter: "enter", "shift-enter": "softbreak", backspace: "backspace", up: "up", down: "down", tab: "tab", "shift-tab": "outdent", escape: "escape", "cmd-enter": "check", "cmd-shift-enter": "send", "cmd-b": "bold", "cmd-i": "italic",
  "shift-up": "selup", "shift-down": "seldown", "cmd-a": "selall", "cmd-c": "copy", "cmd-x": "cut", delete: "backspace" };
// Inline marks that become tokens, highest priority first: a later kind never overlaps an earlier one.
const MARKS = [
  ["code", CODE],
  ["bold", /\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g],
  ["bold", /(?<![_\w])__(?!\s)([^_\n]+?)(?<!\s)__(?![_\w])/g],
  ["strike", /~~(?!\s)([^~\n]+?)(?<!\s)~~/g],
  ["italic", /(?<![*\w])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![*\w])/g],
  ["italic", /(?<![_\w])_(?![\s_])([^_\n]+?)(?<!\s)_(?![_\w])/g],
];

// Links, code and bold/italic/strike spans in a block's text, in order. A bare address
// ending at `caret` is still being typed and stays text.
function spans(md, caret = -1) {
  const out = [...md.matchAll(LINK)].map((m) => Object.assign(m, { kind: "link", label: m[1] }));
  const free = (m) => !out.some((o) => m.index < o.index + o[0].length && o.index < m.index + m[0].length);
  const typing = (m) => m[1] == null && caret >= m.index + m[0].length && !/\s/.test(md.slice(m.index + m[0].length, caret));
  for (const m of md.matchAll(WEB)) if (free(m) && !typing(m)) out.push(Object.assign(m, { kind: "url", label: m[1] ?? m[3] }));
  for (const [kind, re] of MARKS) {
    for (const m of md.matchAll(re)) if (free(m)) out.push(Object.assign(m, { kind, label: m[1] }));
  }
  return out.sort((a, b) => a.index - b.index);
}

// Which kind of token a token's text is.
function markOf(text) {
  if (text.startsWith("[")) return /\]\(herdr:/.test(text) ? "link" : "url";
  if (/^(?:https?|file):/.test(text)) return "url";
  if (text.startsWith("`")) return "code";
  if (text.startsWith("**") || text.startsWith("__")) return "bold";
  if (text.startsWith("~~")) return "strike";
  return "italic";
}

// Markdown inline text as plain words: links become their labels, marks drop.
function plainText(md) {
  return md
    .replace(LINK, (_m, label) => label)
    .replace(WEB, (m, label) => label ?? m)
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/(\*\*|__|~~)(?!\s)([^\n]+?)(?<!\s)\1/g, "$2")
    .replace(/(?<![*\w])\*(?![\s*])([^*\n]+?)(?<!\s)\*(?![*\w])/g, "$1")
    .replace(/(?<![_\w])_(?![\s_])([^_\n]+?)(?<!\s)_(?![_\w])/g, "$1")
    .replace(/\s+/g, " ");
}

// Rough glyph widths for the UI font (Geist) and the terminal font, as a share of the size.
function charWidth(ch, size, mono) {
  if (mono) return size * 0.6;
  if (ch === " ") return size * 0.27;
  if ("iljI.,:;'|!`".includes(ch)) return size * 0.26;
  if ("frt()[]{}\"-/".includes(ch)) return size * 0.36;
  if ("mwMW@%".includes(ch)) return size * 0.82;
  if (ch >= "A" && ch <= "Z") return size * 0.64;
  if (ch.charCodeAt(0) > 0x2000) return size;
  return size * 0.53;
}
const slug = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "note";
const today = () => new Date().toISOString().slice(0, 10);
const tidyHome = (p) => (p && p.startsWith(home()) ? "~" + p.slice(home().length) : p ?? "");

// When each launcher was last used, by its argv joined with spaces: picks from the @ menu, and
// terminals hc started (live or finished) whose command runs it, however they were started.
// A terminal counts for the most specific launcher it matches (claude --model opus, not claude).
async function recentAgentUse(choices) {
  const used = new Map();
  try {
    for (const [k, ms] of Object.entries(JSON.parse(localStorage.getItem("agentUses") ?? "{}"))) used.set(k, ms);
  } catch {}
  const ls = await exec("hc", ["ls", "--all"]);
  const terms = JSON.parse(ls.stdout ?? "{}").terminals ?? [];
  const shells = new Set(["fish", "zsh", "bash", "sh", "nu", "pwsh"]);
  await Promise.all(terms.filter((x) => !shells.has(x.agent)).map(async (x) => {
    const r = await exec("hc", ["get", x.address]).catch(() => null);
    let t = null;
    try { t = JSON.parse(r?.stdout ?? ""); } catch {}
    if (!t?.argv || !t.created_ms) return;
    const runs = (argv) => t.argv.some((_, k) => argv.every((a, j) => t.argv[k + j] === a || (j === 0 && t.argv[k]?.endsWith(`/${a}`))));
    const best = choices.filter((c) => runs(c.argv)).sort((a, b) => b.argv.length - a.argv.length)[0];
    if (!best) return;
    const key = best.argv.join(" ");
    used.set(key, Math.max(used.get(key) ?? 0, t.created_ms));
  }));
  return used;
}

function rememberAgentUse(argv) {
  try {
    const uses = JSON.parse(localStorage.getItem("agentUses") ?? "{}");
    uses[argv.join(" ")] = Date.now();
    localStorage.setItem("agentUses", JSON.stringify(uses));
  } catch {}
}

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function splitFront(text) {
  const m = FRONT.exec(text ?? "");
  if (!m) return { front: "", space: null, body: text ?? "" };
  const space = /^herdr-space:\s*(\S+)\s*$/m.exec(m[1])?.[1] ?? null;
  return { front: m[0], space, body: text.slice(m[0].length) };
}

function setFrontSpace(front, id) {
  if (!front) return `---\nherdr-space: ${id}\n---\n`;
  if (/^herdr-space:/m.test(front)) return front.replace(/^herdr-space:.*$/m, `herdr-space: ${id}`);
  return front.replace(/^---\r?\n/, `---\nherdr-space: ${id}\n`);
}

// Drops what an agent puts before its title (a status glyph or spinner), as the agents list does.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

// What a tab is called on screen, by the tab bar's rule: a name the person gave stays; a tab
// Herdr named (unnamed, or after its program) follows its agent's live title.
function tabLabel(t) {
  const own = panes().filter((p) => p.tab === t.id && p.terminal);
  const lead = own.find((p) => p.program?.agent) ?? own.find((p) => p.focused) ?? own[0];
  const prog = lead?.program?.name;
  const base = t.named ? t.name : prog ?? "Terminal";
  if (!lead?.program?.agent) return base;
  const live = clean(lead.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((lead.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== lead.terminal && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== lead.program.key;
  return (t.name === prog || !t.named) && telling ? live : base;
}

// The status a session chip shows, with how long it has been that way when that's known:
// "needs you 5m", "working 12m", "done 2m", "idle 15h", or "closed".
function chipStatus(r) {
  if (!r) return "closed";
  const word = r.status ? STATUS_WORD[r.status] : "";
  const since = (r.agent?.status === r.status && r.agent.since) || (r.status === "working" && r.tab?.working_since);
  return since ? `${word} ${ago(since)}` : word;
}

// Where a herdr link points now: its tab, space or terminal, and the status to show.
function resolve(kind, id) {
  const all = spaces();
  if (kind === "space") {
    const s = all.find((x) => x.id === id);
    return s && { kind, space: s, title: s.name, status: s.status, sub: [s.branch, `${s.tabs.length} tab${s.tabs.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ") };
  }
  if (kind === "tab") {
    for (const s of all) {
      const t = s.tabs.find((x) => x.id === id);
      if (!t) continue;
      const a = agents().filter((x) => x.tab === id).sort((x, y) => (y.status === "working") - (x.status === "working"))[0];
      // Once its agent has quit, a tab nobody named would go by its shell: keep the agent's name.
      let title = tabLabel(t);
      if (a || t.named) rememberTitle(id, title);
      else title = lastTitle(id) ?? title;
      return { kind, space: s, tab: t, agent: a, title, status: t.status, sub: [s.name, s.branch].filter(Boolean).join(" · ") };
    }
    return null;
  }
  const a = agents().find((x) => x.address === id);
  return a && { kind, agent: a, title: a.pane_name || clean(a.title) || a.tab_name, status: a.status, sub: `${a.space_name} · ${a.tab_name}` };
}

function open(kind, id) {
  if (kind === "space") return run("space.select", { id });
  if (kind === "terminal") return run("agent.focus", { terminal: id });
  const r = resolve("tab", id);
  if (r) run("space.select", { id: r.space.id });
  run("tab.select", { id });
}

// The name each linked tab last showed while open, so a closed one keeps it: the link's own
// label is only what the tab was called when it was linked.
let titles = null;
function lastTitle(id) {
  if (!titles) {
    titles = new Map();
    try { for (const [k, v] of Object.entries(JSON.parse(localStorage.getItem("tabTitles") ?? "{}"))) titles.set(k, v); } catch {}
  }
  return titles.get(id) ?? null;
}

function rememberTitle(id, title) {
  if (!title || lastTitle(id) === title) return;
  titles.delete(id);
  titles.set(id, title);
  try { localStorage.setItem("tabTitles", JSON.stringify(Object.fromEntries([...titles].slice(-500)))); } catch {}
}

// How to start a closed tab's agent again where it left off: { argv, folder, space }, or null.
// The tab's finished terminal (hc keeps its herdr.tab label) ends with the agent's own resume
// command; failing that, a Claude transcript that the SessionStart hook told it was that tab.
async function findSession(tab) {
  const json = (r) => { try { return JSON.parse(r?.stdout ?? ""); } catch { return null; } };
  const terms = json(await exec("hc", ["ls", "--all"]).catch(() => null))?.terminals ?? [];
  const mine = (await Promise.all(terms.filter((x) => x.state === "finished").map(async (x) => json(await exec("hc", ["get", x.address]).catch(() => null)))))
    .filter((t) => t?.labels?.["herdr.tab"] === tab)
    .sort((a, b) => (b.finished_ms ?? 0) - (a.finished_ms ?? 0));
  for (const t of mine) {
    const out = (await exec("hc", ["read", t.address]).catch(() => null))?.stdout ?? "";
    const hits = [...out.matchAll(/\b(claude --resume|codex resume) ([0-9a-f]{8}-[0-9a-f-]{27})\b/g)];
    const last = hits[hits.length - 1];
    if (last) return { argv: [...last[1].split(" "), last[2]], folder: t.cwd, space: t.labels["herdr.space"] };
  }
  const re = `Your tab links as \\[[^]]*\\]\\(herdr://tab/${tab}\\)`;
  const files = ((await exec("grep", ["-rlE", "--include=*.jsonl", re, `${home()}/.claude/projects`]).catch(() => null))?.stdout ?? "").split("\n").filter(Boolean);
  const dated = await Promise.all(files.map(async (f) => ({ f, ms: (await fs.stat(f).catch(() => null))?.mtimeMs ?? 0 })));
  const f = dated.sort((a, b) => b.ms - a.ms)[0]?.f;
  if (!f) return null;
  const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec((await exec("grep", ["-m1", "-o", '"cwd":"[^"]*"', f]).catch(() => null))?.stdout ?? "")?.[1];
  return { argv: ["claude", "--resume", f.split("/").pop().replace(/\.jsonl$/, "")], folder: cwd ?? null, space: null };
}

export default class Notes extends View {
  init(_props, cx) {
    this.spaceId = null;
    this.index = new Map(); // space id -> path
    this.notes = [];        // every note: { path, space, dir }
    this.path = null;
    this.disk = null;       // the file's text as last read or written
    this.front = "";
    this.body = "";
    this.blocks = [];
    this.states = new Map(); // block id -> its live field
    this.widths = new Map(); // block id -> its field's laid-out width
    this.focusId = null;    // the block whose field has the keyboard
    this.lastFocus = null;  // ...or had it last, for inserting links from the picker
    this.soft = null;
    this.mention = null;    // the @ menu: { id, start, query, sel }
    this.sel = null;        // blocks selected across lines: { a, h } (anchor and head indexes)
    this.dragFrom = null;   // the block a mouse press began in, while the button is held
    this.rowH = new Map();  // block id -> its row's height, to place the @ menu
    this.scroll = ScrollHandle.new(); // the note's scroll area, so the @ menu can open upward near the bottom
    this.dirty = false;
    this.source = null;     // EditorState while editing the whole file as markdown
    this.conflict = null;   // the file's text when it changed under an unsaved edit
    this.picker = false;
    this.error = null;
    this.loading = true;
    cx.bind_keys(["SessionNotes", "SessionNotes > Editor", "SessionNotes > Input"].map((context) =>
      ({ keystroke: "escape", action: "session_notes_escape", context })));
    cx.bind_keys(Object.entries(BLOCK_KEYS).map(([keystroke, a]) => ({ keystroke, action: `session_note_${a}`, context: "SessionNoteBlock > Input" })));
    // Test hooks: `herdr-app do session-notes.dump` / `session-notes.selftest` (see selftest.js).
    if (!checking()) cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "dump") await dump(this).catch(() => null);
        if (c === "selftest") await selftest(this, cx);
      }
    });
    // Working times on session chips; nothing else here needs a clock.
    cx.timer.every(30000, (cx) => { if (window()?.visible !== false) cx.notify(); });
  }

  // ---------- files ----------

  async scan() {
    const notes = [];
    const walk = async (dir, depth) => {
      let entries = [];
      try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name.startsWith(".")) continue;
        const p = `${dir}/${e.name}`;
        if (e.isDirectory() && depth < 2) await walk(p, depth + 1);
        else if (!e.isDirectory() && /\.md$/i.test(e.name)) {
          const text = await readTextFile(p).catch(() => null);
          notes.push({ path: p, dir, space: splitFront(text ?? "").space });
        }
      }
    };
    await walk(ROOT(), 0);
    this.notes = notes;
    this.index = new Map(notes.filter((n) => n.space).map((n) => [n.space, n.path]));
  }

  setText(text) {
    this.disk = text;
    ({ front: this.front, body: this.body } = splitFront(text));
    this.releaseFields();
    this.blocks = parse(this.body);
    this.syncFields();
  }

  async load(path) {
    this.watch?.cancel();
    this.path = path;
    this.source?.release();
    this.source = null;
    this.conflict = null;
    this.dirty = false;
    if (!path) { this.releaseFields(); this.disk = null; this.front = ""; this.body = ""; this.blocks = []; return; }
    this.setText((await readTextFile(path).catch(() => null)) ?? "");
  }

  // Follows the file while it's open, so an agent's edits show up as they land.
  follow(cx) {
    const path = this.path;
    if (checking()) return;
    if (!path) return this.awaitNote(cx);
    cx.spawn(async (cx) => {
      while (this.path === path) {
        this.watch = watchFolder(path.slice(0, path.lastIndexOf("/")));
        await this.watch.catch(() => null);
        if (this.path !== path) return;
        const text = await readTextFile(path).catch(() => null);
        if (text == null) {
          // Renamed or moved: find the note that claims this space now.
          await this.scan();
          const moved = this.index.get(this.spaceId);
          if (moved && moved !== path) {
            const pending = this.dirty ? this.body : null;
            await this.load(moved);
            if (pending != null) { this.body = pending; this.blocks = parse(pending); this.syncFields(); this.dirty = true; this.scheduleSave(cx); }
            this.follow(cx);
            cx.notify();
            return;
          }
          continue;
        }
        if (text === this.disk) continue;
        if (this.dirty) {
          if (this.source) { this.conflict = text; cx.notify(); } else this.mergeIn(text, cx);
          continue;
        }
        this.setText(text);
        this.source?.set_value(this.body);
        cx.notify();
      }
    });
  }

  // No note for this space yet: watch the notes folder until one claims it.
  awaitNote(cx) {
    const spaceId = this.spaceId;
    cx.spawn(async (cx) => {
      await exec("mkdir", ["-p", ROOT()]).catch(() => null);
      while (this.spaceId === spaceId && !this.path) {
        // Watch first, then look: a note written while we look still wakes the watch.
        const watch = this.watch = watchFolder(ROOT());
        await this.scan();
        if (this.spaceId !== spaceId || this.path) return watch.cancel();
        const path = this.index.get(spaceId);
        if (path) { watch.cancel(); await this.load(path); this.follow(cx); cx.notify(); return; }
        if ((await watch.then(() => true, () => false)) === false) return;
      }
    });
  }

  async save(cx) {
    if (!this.path || !this.dirty || this.conflict != null) return;
    const text = this.front + this.body;
    try {
      await writeTextFile(this.path, text, this.disk);
      this.disk = text;
      this.dirty = false;
    } catch {
      const now = (await readTextFile(this.path).catch(() => null)) ?? "";
      if (this.source) this.conflict = now;
      else return this.mergeIn(now, cx);
    }
    cx.notify();
  }

  // The file changed under unsaved edits (an agent wrote to it while you typed): its changes
  // join yours block by block, the blocks you're in keep their fields, and the result saves.
  // Only Source mode, where the text is one field, still asks which to keep.
  mergeIn(text, cx) {
    const theirs = splitFront(text);
    const { items } = merge3(parse(splitFront(this.disk ?? "").body), this.blocks, parse(theirs.body), blockKey);
    this.disk = text;
    this.front = theirs.front;
    this.blocks = items.length ? items : [block("p")];
    this.sel = null;
    this.changed(cx);
  }

  scheduleSave(cx) {
    this.saveTask?.cancel();
    this.saveTask = cx.timer.after(700, (cx) => this.save(cx));
  }

  // The blocks changed: write them back to markdown and save soon.
  changed(cx) {
    this.syncFields();
    this.body = serialize(this.blocks);
    this.dirty = true;
    this.scheduleSave(cx);
    cx.notify();
  }

  // The space switched (or first render): save what's pending, then show its note.
  switchTo(space, cx) {
    this.spaceId = space?.id ?? null;
    this.picker = false;
    const pending = this.dirty ? { path: this.path, text: this.front + this.body, disk: this.disk } : null;
    this.loading = true;
    cx.spawn(async (cx) => {
      if (pending) await writeTextFile(pending.path, pending.text, pending.disk).catch(() => null);
      try {
        await this.scan();
        if (this.spaceId !== (space?.id ?? null)) return;
        await this.load(space ? this.index.get(space.id) ?? null : null);
      } catch (e) { this.error = String(e?.stack ?? e); }
      this.loading = false;
      this.follow(cx);
      cx.notify();
    });
  }

  async repoName(space) {
    const cwd = (focused()?.space === space.id && focused()?.cwd) || space.folder || null;
    if (cwd) {
      const r = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on: space.machine, timeout: 5000 }).catch(() => null);
      const top = r?.code === 0 ? r.stdout.trim() : "";
      if (top) return top.split(/[\\/]/).pop();
    }
    return space.name;
  }

  create(space, cx) {
    cx.spawn(async (cx) => {
      try {
        const dir = `${ROOT()}/${slug(await this.repoName(space))}`;
        await exec("mkdir", ["-p", dir]);
        let path = `${dir}/${slug(space.name)}-${today()}.md`;
        for (let n = 2; (await readTextFile(path).catch(() => null)) != null; n++) path = `${dir}/${slug(space.name)}-${today()}-${n}.md`;
        await writeTextFile(path, `---\nherdr-space: ${space.id}\n---\n# ${space.name}\n`, null);
        await this.scan();
        await this.load(path);
        this.follow(cx);
        this.blocks.push(block("p"));
        this.syncFields();
        this.focusBlock(this.blocks.length - 1, 0, cx);
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Ties an existing note (say, from a space you closed) to this space.
  attach(note, space, cx) {
    cx.spawn(async (cx) => {
      const text = (await readTextFile(note.path).catch(() => null)) ?? "";
      const { front, body } = splitFront(text);
      await writeTextFile(note.path, setFrontSpace(front, space.id) + body, text).catch((e) => { this.error = String(e?.message ?? e); });
      await this.scan();
      await this.load(this.index.get(space.id) ?? null);
      this.follow(cx);
      cx.notify();
    });
  }

  // ---------- block editing ----------
  // Every text block is a live field all the time, so a click lands the caret where
  // it was clicked. Herdr links inside the text are tokens drawn as status chips.

  indexOf(id) { return this.blocks.findIndex((b) => b.id === id); }

  // A block's field, made on first use (never in render).
  field(b) {
    let st = this.states.get(b.id);
    if (st) return st;
    st = TextareaState.new({ value: "", placeholder: this.hint(b) });
    st.set_auto_grow(1, 40);
    this.fill(st, b.text);
    st.on("change", (_e, cx) => this.typed(b.id, cx));
    st.on("focus", (_e, cx) => {
      this.focusId = this.lastFocus = b.id;
      if (this.mention && this.mention.id !== b.id) this.mention = null;
      cx.notify();
    });
    st.on("blur", (_e, cx) => { if (this.focusId === b.id) this.focusId = null; cx.notify(); });
    this.states.set(b.id, st);
    return st;
  }

  // Sets a field's text; herdr links and `inline code` in it become tokens.
  fill(st, md, caret = null) {
    this.applying = true;
    const tokens = spans(md, caret ?? -1).map((m) => ({
      range: { start: m.index, end: m.index + m[0].length },
      token: { id: `${m.kind}/${m.index}/${m[0].length}`, text: m[0], label: m.label },
    }));
    st.set_value(tokens.length ? { text: md, tokens } : md);
    this.applying = false;
    if (caret != null) st.set_selected_range({ start: caret, end: caret });
  }

  // A field's text as markdown, tokens written back as their links.
  read(st) {
    const c = st.content();
    if (!c.tokens?.length) return c.text;
    let out = "", at = 0;
    for (const s of [...c.tokens].sort((a, b) => a.range.start - b.range.start)) {
      out += c.text.slice(at, s.range.start) + s.token.text;
      at = s.range.end;
    }
    return out + c.text.slice(at);
  }

  // An empty paragraph only hints at the shortcuts on the last line, not on blank lines between others.
  hint(b) { return b.type === "p" && this.blocks.at(-1) !== b ? "" : PLACEHOLDER[b.type] ?? ""; }

  // Makes fields for the blocks that will draw; drops fields of blocks that are gone.
  syncFields() {
    const live = new Set();
    for (const b of this.blocks) {
      if (!(TEXT.has(b.type) || b.type === "raw")) continue;
      // A field's hint is fixed when it's made: remake a blank one whose hint should change.
      const st = this.states.get(b.id);
      if (st && b.type === "p" && !b.text && this.focusId !== b.id && st.hint !== this.hint(b)) { st.release(); this.states.delete(b.id); }
      this.field(b).hint = this.hint(b);
      live.add(b.id);
    }
    for (const [id, st] of this.states) if (!live.has(id)) { st.release(); this.states.delete(id); this.widths.delete(id); }
  }

  releaseFields() {
    for (const st of this.states.values()) st.release();
    this.states.clear();
    this.widths.clear();
    this.focusId = null;
  }

  focusBlock(i, caret, cx) {
    const b = this.blocks[i];
    if (!b || !(TEXT.has(b.type) || b.type === "raw")) return;
    const st = this.field(b);
    st.focus();
    const len = st.value().length;
    const at = caret == null ? len : Math.min(caret, len);
    st.set_selected_range({ start: at, end: at });
    this.focusId = this.lastFocus = b.id;
    // A field made this turn isn't drawn yet and can't take the keyboard: ask again once it is.
    cx.timer.after(16, (cx) => {
      if (this.focusId !== b.id || this.states.get(b.id) !== st) return;
      st.focus();
      if (st.selected_range().start === 0 && at) st.set_selected_range({ start: at, end: at });
      cx.notify();
    });
    cx.notify();
  }

  // Re-makes a block's field after its type changed (placeholder, size), keeping the caret.
  retype(i, type, text, caret, cx) {
    const b = this.blocks[i];
    b.type = type; b.text = text;
    this.states.get(b.id)?.release();
    this.states.delete(b.id);
    this.focusBlock(i, caret, cx);
    this.changed(cx);
  }

  typed(id, cx) {
    if (this.applying) return;
    this.sel = null;
    const i = this.indexOf(id), b = this.blocks[i], st = this.states.get(id);
    if (!b || !st) return;
    const value = this.read(st);
    this.trackMention(b, st, value, cx);
    // Markdown shortcuts: "# ", "- ", "1. ", "[] ", "> ", "```", "---".
    const sc = shortcut(b, value);
    if (sc) {
      if (sc.type === "hr") {
        b.type = "hr"; b.text = "";
        this.blocks.splice(i + 1, 0, block("p"));
        this.syncFields();
        this.focusBlock(i + 1, 0, cx);
        return this.changed(cx);
      }
      return this.retype(i, sc.type, sc.text, Math.max(0, st.selected_range().start - (value.length - sc.text.length)), cx);
    }
    // A code block ends when ``` is typed on its own last line.
    if (b.type === "code" && /\n```$/.test(value)) {
      b.text = value.replace(/\n```$/, "");
      this.fill(st, b.text);
      this.blocks.splice(i + 1, 0, block("p"));
      this.syncFields();
      this.focusBlock(i + 1, 0, cx);
      return this.changed(cx);
    }
    // One newline typed at the caret is Enter (should the binding not reach us): split there.
    // Shift-Enter's soft break and pasted lines stay in the block.
    const lines = (s) => s.split("\n").length;
    const caret = st.selected_range().start;
    const soft = this.soft === id;
    this.soft = null;
    if (!soft && b.type !== "code" && b.type !== "raw" && lines(value) === lines(b.text) + 1 && value[caret - 1] === "\n") {
      b.text = value;
      return this.split(id, caret - 1, cx, true);
    }
    b.text = value;
    // A herdr link or `code` typed or pasted as text turns into a chip.
    const found = spans(value, st.selected_range().start).length;
    if (found && found !== (st.content().tokens?.length ?? 0)) this.fill(st, value, st.selected_range().start);
    this.changed(cx);
  }

  // Splits block `id` at `at` (null: the caret). `newline` drops a typed newline.
  split(id, at, cx, newline = false) {
    const i = this.indexOf(id), b = this.blocks[i], st = this.states.get(id);
    if (!b) return;
    const text = st ? this.read(st) : b.text;
    if (at == null) at = st ? st.selected_range().start : text.length;
    const before = text.slice(0, at), after = text.slice(at + (newline ? 1 : 0));
    // Enter at the very start of a block with text opens an empty block above it.
    if (at === 0 && !newline && text.trim()) {
      this.blocks.splice(i, 0, block(LIST.has(b.type) ? b.type : "p", "", { indent: b.indent ?? 0 }));
      this.syncFields();
      this.focusBlock(i + 1, 0, cx);
      return this.changed(cx);
    }
    // Enter on an empty list item, quote or heading turns it back into a paragraph.
    if (b.type !== "p" && !before.trim() && !after.trim()) return this.retype(i, "p", "", 0, cx);
    b.text = before;
    if (st) this.fill(st, before);
    const rest = after.includes("\n") ? parse(after) : [];
    const added = rest.length ? rest : [block(LIST.has(b.type) ? b.type : "p", after, { indent: b.indent ?? 0 })];
    this.blocks.splice(i + 1, 0, ...added);
    this.syncFields();
    this.focusBlock(i + added.length, rest.length ? null : 0, cx);
    this.changed(cx);
  }

  // ---------- selecting across blocks ----------

  // Selected blocks as markdown, ready for Notion or any other editor.
  selectedMarkdown() {
    const [a, z] = this.selRange();
    return serialize(this.blocks.slice(a, z + 1)).replace(/\n+$/, "");
  }

  selRange() { return [Math.min(this.sel.a, this.sel.h), Math.max(this.sel.a, this.sel.h)]; }

  select(a, h, cx) {
    h = Math.max(0, Math.min(this.blocks.length - 1, h));
    this.sel = { a, h };
    // Keep the keyboard in a text field inside the range so keys still arrive.
    const [lo, hi] = this.selRange();
    for (let k = h; k >= lo && k <= hi; k += h >= a ? -1 : 1) {
      const b = this.blocks[k];
      if (TEXT.has(b.type) || b.type === "raw") { this.states.get(b.id)?.focus(); break; }
    }
    cx.notify();
  }

  // Keys while blocks are selected, or the ones that start a selection. True when handled.
  blockKey(i, action, st, cx) {
    if (action === "selup" || action === "seldown") {
      const dir = action === "selup" ? -1 : 1;
      if (!this.sel) this.select(i, i, cx);
      else this.select(this.sel.a, this.sel.h + dir, cx);
      return true;
    }
    if (action === "selall") {
      const r = st.selected_range(), len = st.value().length;
      if (!this.sel && len > 0 && !(r.start === 0 && r.end === len)) { st.set_selected_range({ start: 0, end: len }); return true; }
      this.select(0, this.blocks.length - 1, cx);
      return true;
    }
    if (action === "copy" || action === "cut") {
      if (!this.sel) {
        const r = st.selected_range();
        if (r.start === r.end) return true;
        cx.write_to_clipboard(st.value().slice(r.start, r.end));
        if (action === "cut") st.replace("");
        return true;
      }
      cx.write_to_clipboard(this.selectedMarkdown());
      if (action === "cut") this.deleteSelected(cx);
      return true;
    }
    if (!this.sel) return false;
    if (action === "backspace" || action === "enter") { if (action === "backspace") this.deleteSelected(cx); else this.clearSel(cx); return true; }
    if (action === "up" || action === "down") {
      const [lo, hi] = this.selRange(), at = action === "up" ? lo : hi;
      this.clearSel(cx);
      this.vertical(at, action === "up" ? -1 : 1, cx);
      return true;
    }
    this.clearSel(cx);
    return action === "escape";
  }

  clearSel(cx) {
    if (!this.sel) return;
    this.sel = null;
    cx.notify();
  }

  deleteSelected(cx) {
    const [lo, hi] = this.selRange();
    this.sel = null;
    this.blocks.splice(lo, hi - lo + 1);
    if (!this.blocks.length) this.blocks.push(block("p"));
    this.syncFields();
    this.focusBlock(Math.min(lo, this.blocks.length - 1), 0, cx);
    this.changed(cx);
  }

  // Keys bound for a note block's field. Each does the field's own thing unless the
  // caret is at an edge of the block, where it works across blocks instead.
  act(id, action, cx) {
    const i = this.indexOf(id), b = this.blocks[i], st = this.states.get(id);
    if (!b || !st) return;
    const r = st.selected_range(), len = st.value().length;
    const atStart = r.start === 0 && r.end === 0;
    if (this.mention?.id === id && this.mentionKey(action, st, cx)) return;
    if (this.blockKey(i, action, st, cx)) return;
    switch (action) {
      case "enter":
        if (b.type === "code" || b.type === "raw") return st.replace("\n");
        return this.split(id, null, cx);
      case "check":
        // Cmd-Enter ticks a to-do, as in Notion; on any other text it makes it one.
        if (b.type === "todo") return this.toggle(b, cx);
        if (b.type === "p" || b.type === "ul" || b.type === "ol") return this.retype(i, "todo", this.read(st), st.selected_range().start, cx);
        return;
      case "bold":
      case "italic": {
        // Wraps the selection (spaces at its ends stay outside), or unwraps it if it is
        // already that style; with no selection, types the opening marker.
        const mark = action === "bold" ? "**" : "*";
        const full = this.read(st);
        let a = r.start, z = r.end;
        while (a < z && /\s/.test(full[a])) a++;
        while (z > a && /\s/.test(full[z - 1])) z--;
        if (a === z) return st.replace(mark);
        st.set_selected_range({ start: a, end: z });
        const same = (st.content().tokens ?? []).find((s) => s.range.start === a && s.range.end === z && markOf(s.token.text) === action);
        return st.replace(same ? same.token.label ?? "" : `${mark}${full.slice(a, z)}${mark}`);
      }
      case "send":
        return this.sendLine(i, cx);
      case "softbreak":
        this.soft = id;
        return st.replace("\n");
      case "backspace": {
        if (!atStart) return this.deleteBack(st);
        if (b.indent) { b.indent--; return this.changed(cx); }
        if (b.type !== "p") return this.retype(i, "p", this.read(st), 0, cx);
        const prev = this.blocks[i - 1];
        if (!prev) return;
        if (TEXT.has(prev.type) && prev.type !== "code") {
          const join = prev.text.length;
          prev.text += this.read(st);
          this.fill(this.field(prev), prev.text);
          this.blocks.splice(i, 1);
          this.syncFields();
          this.focusBlock(i - 1, join, cx);
          return this.changed(cx);
        }
        if (prev.type === "hr") { this.blocks.splice(i - 1, 1); return this.changed(cx); }
        if (prev.type === "code" || prev.type === "raw") this.focusBlock(i - 1, null, cx);
        return;
      }
      case "up":
      case "down":
        return this.vertical(i, action === "up" ? -1 : 1, cx);
      case "tab":
        if (LIST.has(b.type)) { b.indent = Math.min(3, (b.indent ?? 0) + 1); return this.changed(cx); }
        if (b.type === "code") return st.replace("  ");
        return;
      case "outdent":
        if (LIST.has(b.type)) { b.indent = Math.max(0, (b.indent ?? 0) - 1); return this.changed(cx); }
        return;
      case "escape":
        st.blur();
        this.focusId = this.lastFocus = null;
        return cx.notify();
    }
  }

  // Backspace inside a block: the selection, the link chip just before the caret, or one character.
  deleteBack(st) {
    const r = st.selected_range();
    if (r.start !== r.end) return st.replace("");
    const c = r.start;
    const tok = (st.content().tokens ?? []).find((s) => s.range.end === c);
    if (tok) {
      st.set_selected_range(tok.range);
      // A format (code, bold, italic, strike) opens back up for editing: only its last marker character goes.
      return st.replace(markOf(tok.token.text) === "link" ? "" : tok.token.text.slice(0, -1));
    }
    const v = st.value(), code = v.charCodeAt(c - 1);
    const n = c >= 2 && code >= 0xdc00 && code <= 0xdfff ? 2 : 1;
    st.set_selected_range({ start: c - n, end: c });
    st.replace("");
  }

  // Where a block's text wraps, estimated from its field's width and the font's
  // character widths: [{ start, end }] in UTF-16 offsets, plus each char's width.
  layoutOf(b, st) {
    const v = st.value(), size = SIZE[b.type] ?? 14;
    const mono = b.type === "code" || b.type === "raw";
    const width = Math.max(40, (this.widths.get(b.id) ?? 400) - 4);
    const w = new Array(v.length).fill(0);
    for (let k = 0; k < v.length; k++) w[k] = charWidth(v[k], size, mono);
    // A link chip is as wide as its label and status, spread over its characters.
    for (const s of st.content().tokens ?? []) {
      const kind = markOf(s.token.text);
      if (kind === "bold" || kind === "italic" || kind === "strike" || kind === "url") {
        const span = Math.max(1, s.range.end - s.range.start);
        const tw = [...(s.token.label ?? "")].reduce((sum, ch) => sum + charWidth(ch, size, mono), 0) * (kind === "bold" ? 1.06 : 1);
        const cw = kind === "url" ? Math.min(width, tw) : tw;
        for (let k = s.range.start; k < s.range.end && k < v.length; k++) w[k] = cw / span;
        continue;
      }
      if (kind === "code") {
        const span = Math.max(1, s.range.end - s.range.start);
        const codeW = 12 + [...(s.token.label ?? "")].length * 12.5 * 0.6;
        for (let k = s.range.start; k < s.range.end && k < v.length; k++) w[k] = codeW / span;
        continue;
      }
      const m = /\(herdr:\/\/(tab|space|terminal)\/([^)\s]+)\)$/.exec(s.token.text);
      const r = m ? resolve(m[1], m[2]) : null;
      const label = `${r?.title || (m?.[1] === "tab" && lastTitle(m[2])) || s.token.label || ""} ${chipStatus(r)}`;
      const chipW = Math.min(width, 40 + [...label].reduce((sum, ch) => sum + charWidth(ch, size, false), 0));
      const span = Math.max(1, s.range.end - s.range.start);
      for (let k = s.range.start; k < s.range.end && k < v.length; k++) w[k] = chipW / span;
    }
    const lines = [];
    let start = 0;
    for (const logical of v.split("\n")) {
      const end = start + logical.length;
      let lineStart = start, x = 0, k = start;
      while (k < end) {
        // A word and the spaces after it stay together.
        let e = k;
        while (e < end && v[e] !== " ") e++;
        while (e < end && v[e] === " ") e++;
        let ww = 0;
        for (let q = k; q < e; q++) ww += w[q];
        if (x > 0 && x + ww > width) { lines.push({ start: lineStart, end: k }); lineStart = k; x = 0; }
        if (ww > width) {
          // A word longer than the line breaks anywhere.
          for (let q = k; q < e; q++) {
            if (x > 0 && x + w[q] > width) { lines.push({ start: lineStart, end: q }); lineStart = q; x = 0; }
            x += w[q];
          }
        } else x += ww;
        k = e;
      }
      lines.push({ start: lineStart, end });
      start = end + 1;
    }
    return { lines, w };
  }

  // Up/Down: the caret keeps its x on the line above or below, crossing into the
  // neighbouring block from the block's first or last line.
  vertical(i, dir, cx) {
    const b = this.blocks[i], st = this.states.get(b.id);
    const r = st.selected_range(), caret = dir < 0 ? r.start : r.end;
    const { lines, w } = this.layoutOf(b, st);
    // At a wrap the caret shows at the start of the next line.
    let li = lines.findIndex((l, n) => caret >= l.start && (caret < l.end || (caret === l.end && (n === lines.length - 1 || lines[n + 1].start !== l.end))));
    if (li < 0) li = lines.length - 1;
    let x = 0;
    for (let k = lines[li].start; k < caret; k++) x += w[k];
    const at = (lay, line) => {
      let pos = line.start, acc = 0;
      while (pos < line.end && acc + lay.w[pos] / 2 < x) acc += lay.w[pos++];
      return pos;
    };
    const target = li + dir;
    if (target >= 0 && target < lines.length) {
      const pos = at({ w }, lines[target]);
      st.set_selected_range({ start: pos, end: pos });
      return cx.notify();
    }
    for (let j = i + dir; j >= 0 && j < this.blocks.length; j += dir) {
      const nb = this.blocks[j];
      if (!(TEXT.has(nb.type) || nb.type === "raw")) continue;
      const lay = this.layoutOf(nb, this.field(nb));
      return this.focusBlock(j, at(lay, lay.lines[dir < 0 ? lay.lines.length - 1 : 0]), cx);
    }
    // No block that way: go to the start or end of this one.
    const edge = dir < 0 ? 0 : st.value().length;
    st.set_selected_range({ start: edge, end: edge });
    cx.notify();
  }

  // ---------- @ mentions ----------

  // Opens the menu on an @ typed at a word start; follows the query typed after it.
  trackMention(b, st, value, cx) {
    const caret = st.selected_range().start;
    const m = this.mention;
    if (m && m.id === b.id) {
      const query = value.slice(m.start + 1, caret);
      if (caret <= m.start || value[m.start] !== "@" || query.includes("\n") || query.length > 40 || query.trim().split(/\s+/).length > 4) this.mention = null;
      // The top item is always chosen, so Enter takes it: "New tab" too when nothing else matches.
      else if (query !== m.query) { m.query = query; m.sel = 0; }
      return;
    }
    if (b.type === "code" || b.type === "raw") return;
    if (value[caret - 1] === "@" && (caret === 1 || /\s/.test(value[caret - 2])) && value.length === b.text.length + 1) {
      this.mention = { id: b.id, start: caret - 1, query: "", sel: 0 };
      if (!this.agentChoices) this.loadAgents(cx);
      cx.notify();
    }
  }

  // What "New tab" can start: your keys.json launchers (tab.new with an argv, e.g. claude
  // --model opus) and the other installed agents, the most recently used first.
  loadAgents(cx) {
    this.agentChoices = [];
    cx.spawn(async (cx) => {
      const known = (await knownAgents().catch(() => [])).filter((a) => a.installed);
      const programOf = (argv) => known.find((a) => a.run[0] === argv[0]) ?? null;
      const choices = [];
      let keys = {};
      try { keys = JSON.parse((await readTextFile(`${appHome()}/keys.json`).catch(() => null)) ?? "{}"); } catch {}
      for (const section of Object.values(keys)) {
        for (const action of Object.values(section ?? {})) {
          const argv = action?.command === "tab.new" ? action.args?.argv : null;
          if (!Array.isArray(argv) || !argv.length) continue;
          const program = programOf(argv);
          const name = action.args?.name ?? argv.join(" ");
          const label = program && program.name.toLowerCase() !== name.toLowerCase() && program.key !== name.toLowerCase() ? `${program.name} · ${name}` : program?.name ?? name;
          choices.push({ label, argv, program });
        }
      }
      const same = (a, b) => a.join(" ") === b.join(" ");
      for (const a of known) if (!choices.some((c) => same(c.argv, a.run))) choices.push({ label: a.name, argv: a.run, program: a });
      const used = await recentAgentUse(choices).catch(() => new Map());
      choices.sort((a, b) => (used.get(b.argv.join(" ")) ?? 0) - (used.get(a.argv.join(" ")) ?? 0));
      this.agentChoices = choices.length ? choices : [{ label: "Claude Code", argv: ["claude"], program: null }];
      cx.notify();
    });
  }

  mentionItems() {
    const q = (this.mention?.query ?? "").trim().toLowerCase();
    const has = (s) => !q || String(s ?? "").toLowerCase().includes(q);
    const starts = (s) => q && String(s ?? "").toLowerCase().startsWith(q);
    const items = [];
    for (const s of spaces()) {
      for (const t of s.tabs) {
        const name = tabLabel(t);
        if (!has(name) && !has(t.name) && !has(s.name)) continue;
        const a = agents().find((x) => x.tab === t.id);
        items.push({ kind: "tab", id: t.id, name, sub: s.name, status: t.status, program: a?.program, rank: starts(name) ? 0 : has(name) ? 1 : 2 });
      }
      if (has(s.name)) items.push({ kind: "space", id: s.id, name: s.name, sub: s.branch ? `space · ${s.branch}` : "space", status: s.status, rank: starts(s.name) ? 0 : 1 });
    }
    items.sort((a, b) => a.rank - b.rank);
    const out = items.slice(0, q ? 5 : 7);
    if (q) for (const agent of this.agentChoices ?? []) out.push({ kind: "new", name: this.mention.query.trim(), agent });
    return out;
  }

  // Up/Down choose, Enter or Tab picks, Esc closes. True when the menu took the key.
  mentionKey(action, st, cx) {
    const items = this.mentionItems();
    if (action === "escape") { this.mention = null; cx.notify(); return true; }
    if (!items.length) { if (action !== "up" && action !== "down") this.mention = null; return false; }
    if (action === "up" || action === "down") {
      const sel = Math.max(-1, this.mention.sel);
      this.mention.sel = sel < 0 ? (action === "up" ? items.length - 1 : 0) : (sel + (action === "up" ? items.length - 1 : 1)) % items.length;
      cx.notify();
      return true;
    }
    if (action === "enter" || action === "tab") {
      const item = items[this.mention.sel];
      if (!item) { this.mention = null; cx.notify(); return false; }
      this.pickMention(item, cx);
      return true;
    }
    return false;
  }

  // Swaps "@query" for the chosen link; "New tab" starts the tab first, then links it.
  pickMention(item, cx) {
    const m = this.mention;
    const b = m && this.blocks[this.indexOf(m.id)], st = b && this.states.get(b.id);
    this.mention = null;
    if (!st) return;
    const end = Math.max(m.start + 1, st.selected_range().start);
    const put = (md, label, focus = true) => {
      if (focus) st.focus();
      st.set_selected_range({ start: m.start, end });
      st.replace_with_token({ id: `${md}/${Date.now()}`, text: md, label });
      st.replace(" ");
    };
    if (item.kind !== "new") {
      put(`[${item.name}](herdr://${item.kind}/${item.id})`, item.name);
      return cx.notify();
    }
    const agent = item.agent ?? { label: "Claude Code", argv: ["claude"] };
    // The rest of the line it was started from is the agent's first message: the "@name" only
    // names the tab, links read as their names, and formatting marks drop.
    const line = this.read(st);
    const ask = plainText(line.slice(0, m.start) + " " + line.slice(end)).trim();
    const task = this.brief(this.indexOf(b.id), ask);
    rememberAgentUse(agent.argv);
    this.agentChoices = null; // re-read next time, with this one on top
    cx.spawn(async (cx) => {
      const args = { name: item.name, space: this.spaceId, argv: agent.argv, focus: false };
      if (task) args.task = task;
      const r = await exec("herdr-app", ["do", "tab.new", JSON.stringify(args)]).catch((e) => ({ code: 1, stderr: String(e) }));
      let made = null;
      try { made = JSON.parse(r.stdout ?? ""); } catch {}
      const tab = made?.tab ?? null;
      if (!tab) {
        notify({ title: "Couldn't start the tab", body: (r.stderr || r.stdout || "").trim().slice(0, 200), level: "error" });
        return cx.notify();
      }
      // Link it in the note, then go to the new tab with its agent ready for typing.
      put(`[${item.name}](herdr://tab/${tab})`, item.name, false);
      this.changed(cx);
      run("tab.select", { id: tab });
      if (made.terminal) run("pane.focus", { terminal: made.terminal });
      cx.notify();
    });
  }

  // A closed tab's chip, clicked: starts its agent again on the session it had, in a new tab
  // under the name it last showed, and points the note's links to it at the new tab.
  resumeTab(id, cx) {
    this.resuming ??= new Set();
    if (this.resuming.has(id)) return;
    this.resuming.add(id);
    cx.spawn(async (cx) => {
      try {
        const found = await findSession(id).catch(() => null);
        if (!found) return notify({ title: "Nothing to resume", body: "No agent session was found for that closed tab.", level: "warning" });
        const said = this.blocks.map((b) => [...b.text.matchAll(LINK)].find((lm) => lm[3] === "tab" && lm[4] === id)?.[1]).find(Boolean);
        const name = (lastTitle(id) ?? said ?? "resumed").replace(/[\[\]\n]/g, "");
        const space = spaces().some((s) => s.id === found.space) ? found.space : this.spaceId;
        const args = { name, space, argv: found.argv, focus: false };
        if (found.folder) args.folder = found.folder;
        const r = await exec("herdr-app", ["do", "tab.new", JSON.stringify(args)]).catch((e) => ({ code: 1, stderr: String(e) }));
        let made = null;
        try { made = JSON.parse(r.stdout ?? ""); } catch {}
        if (!made?.tab) return notify({ title: "Couldn't resume the tab", body: (r.stderr || r.stdout || "").trim().slice(0, 200), level: "error" });
        rememberTitle(made.tab, name);
        const old = new RegExp(`\\[[^\\]\\n]*\\]\\(herdr://tab/${id}\\)`, "g");
        for (const b of this.blocks) {
          if (!b.text.includes(`(herdr://tab/${id})`)) continue;
          b.text = b.text.replace(old, `[${name}](herdr://tab/${made.tab})`);
          const st = this.states.get(b.id);
          if (st) this.fill(st, b.text);
        }
        this.changed(cx);
        run("space.select", { id: space });
        run("tab.select", { id: made.tab });
        if (made.terminal) run("pane.focus", { terminal: made.terminal });
      } finally {
        this.resuming.delete(id);
        cx.notify();
      }
    });
  }

  // Cmd-Shift-Enter: sends a line to the agent its tab link points at, on the line itself or
  // on the nearest item it's nested under, so a follow-up can go to the session already on it.
  sendLine(i, cx) {
    const b = this.blocks[i], st = b && this.states.get(b.id);
    if (!st) return;
    const text = this.read(st);
    const agentOn = (k) => {
      for (const lm of this.blocks[k].text.matchAll(LINK)) {
        const r = lm[3] === "tab" ? resolve("tab", lm[4]) : lm[3] === "terminal" ? resolve("terminal", lm[4]) : null;
        if (r?.agent?.address) return { r, md: lm[0] };
      }
      return null;
    };
    let from = i, hit = agentOn(i);
    for (let k = i - 1, indent = b.indent ?? 0; !hit && k >= 0 && indent > 0 && LIST.has(this.blocks[k].type); k--) {
      if ((this.blocks[k].indent ?? 0) < indent) { indent = this.blocks[k].indent ?? 0; hit = agentOn(k); from = k; }
    }
    if (!hit) {
      notify({ title: "No session to send to", body: "Link a tab on this line, or on the item it's under, with @.", level: "warning" });
      return cx.notify();
    }
    const ask = plainText(from === i ? text.replace(hit.md, " ") : text).trim();
    if (!ask) return;
    const msg = from === i ? ask : `${ask}\n\n(From my session note, under "${plainText(this.blocks[from].text.replace(hit.md, " ")).trim()}".)`;
    const name = hit.r.title || "the session";
    cx.spawn(async (cx) => {
      const r = await exec("hc", ["send", hit.r.agent.address, msg]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) notify({ title: `Sent to ${name}`, body: ask.slice(0, 120), level: "success" });
      else notify({ title: `Couldn't send to ${name}`, body: (r.stderr || r.stdout || "").trim().slice(0, 200), level: "error" });
      cx.notify();
    });
  }

  // The first message for an agent started from a line: the line, then where it sits in the
  // note (headings above, the items it's nested in, the items under it, sessions linked there),
  // so the agent knows what it's for. Empty when the line says nothing and has no context.
  brief(i, ask) {
    const blocks = this.blocks, b = blocks[i];
    if (!b) return ask;
    const text = (x) => plainText(x.text).trim();
    // Headings above: the nearest of each higher level, outermost first.
    const heads = [];
    let level = 4;
    for (let k = i - 1; k >= 0 && level > 1; k--) {
      const h = /^h(\d)$/.exec(blocks[k].type);
      if (h && +h[1] < level) { heads.unshift(text(blocks[k])); level = +h[1]; }
    }
    // Items it's nested in, and items nested under it.
    const parents = [], children = [];
    if (LIST.has(b.type)) {
      let indent = b.indent ?? 0;
      for (let k = i - 1; k >= 0 && indent > 0 && LIST.has(blocks[k].type); k--) {
        if ((blocks[k].indent ?? 0) < indent) { parents.unshift(text(blocks[k])); indent = blocks[k].indent ?? 0; }
      }
      for (let k = i + 1; k < blocks.length && LIST.has(blocks[k].type) && (blocks[k].indent ?? 0) > (b.indent ?? 0); k++) {
        const c = blocks[k];
        children.push(`${"  ".repeat((c.indent ?? 0) - (b.indent ?? 0) - 1)}- ${c.type === "todo" ? `[${c.checked ? "x" : " "}] ` : ""}${text(c)}`);
      }
    }
    // Sessions linked on this line, its parents and its children (not the new one, which isn't made yet).
    const scope = [b.text, ...blocks.slice(i + 1, i + 1 + children.length).map((c) => c.text)];
    for (let k = i - 1, n = parents.length; k >= 0 && n > 0; k--) if (parents.includes(text(blocks[k]))) { scope.push(blocks[k].text); n--; }
    const related = [];
    for (const md of scope) for (const lm of md.matchAll(LINK)) {
      const r = resolve(lm[3], lm[4]);
      const name = r?.title || (lm[3] === "tab" && lastTitle(lm[4])) || lm[1];
      const entry = `${name} (${r ? chipStatus(r) || "open" : "closed"})`;
      if (name && !related.includes(entry)) related.push(entry);
    }
    if (!ask && !heads.length && !parents.length && !children.length) return "";
    const out = [ask || "Work on the item below from my session note."];
    out.push("", `This comes from my herdr session note (${tidyHome(this.path)}).`);
    if (heads.length) out.push(`Section: ${heads.join(" › ")}`);
    if (parents.length) out.push(`Part of: ${parents.join(" › ")}`);
    if (children.length) out.push("Under it:", ...children);
    if (related.length) out.push(`Related sessions: ${related.join(", ")}`);
    out.push("", "The note links this line to your tab: `session-note mine` shows it and `session-note show` the whole note. When it's done, tick it with `session-note check`, and add what you find under it.");
    return out.join("\n");
  }

  // The @ menu, placed under the caret's line from row heights and the wrap estimate.
  mentionMenu(t) {
    const m = this.mention;
    const i = m ? this.indexOf(m.id) : -1;
    const b = this.blocks[i], st = b && this.states.get(b.id);
    if (!st) return null;
    const items = this.mentionItems();
    const { lines, w } = this.layoutOf(b, st);
    const li = Math.max(0, lines.findIndex((l) => m.start >= l.start && m.start <= l.end));
    let x = 0;
    for (let k = lines[li].start; k < m.start; k++) x += w[k];
    const heading = /^h\d$/.test(b.type);
    const headPad = b.type === "h1" ? 14 : heading ? 10 : 0;
    const rowH = this.rowH.get(b.id) ?? (SIZE[b.type] ?? 14) * 1.5;
    const lineH = Math.max(14, (rowH - headPad - (heading ? 2 : 0)) / lines.length);
    let lineTop = 12 + headPad + li * lineH;
    for (let k = 0; k < i; k++) lineTop += (this.rowH.get(this.blocks[k].id) ?? 22) + 4;
    // Below the line, unless that runs past the bottom of the view and there's more room above.
    const menuH = 10 + 22 + (items.length ? items.length * 29 : 30);
    let top = lineTop + lineH + 4;
    try {
      const y = this.scroll.offset().y, viewH = this.scroll.viewport_size().height;
      if (viewH > 0 && top + menuH > y + viewH - 8 && lineTop - y > y + viewH - (lineTop + lineH)) top = Math.max(y + 4, lineTop - menuH - 4);
    } catch {}
    const gutter = 14 + 4 + (b.indent ?? 0) * 24 + (["ul", "ol", "todo"].includes(b.type) ? 24 : 0) + (b.type === "quote" ? 13 : 0);
    const menuW = 340;
    const left = Math.max(8, Math.min(gutter + x, (this.docW ?? 400) - menuW - 8));
    this.menuAt = { top, left, height: menuH, lineTop };
    return v_flex().id("mention-menu").absolute().top(top).left(left).w(menuW).p(4).gap(1)
      .bg(t.popover ?? t.surface).border(1).border_color(t.border).rounded(8).shadow_md()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(div().px(8).pt(2).pb(4).text_size(11).text_color(t.dim).child(m.query ? (items[0]?.kind === "new" ? `No match for "${m.query}" · Enter starts a new tab` : `Sessions matching "${m.query}"`) : "Link a session"))
      .when(!items.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No tabs or spaces")))
      .children(items.map((it, k) => {
        const on = k === m.sel;
        const icon = it.kind === "new"
          ? (it.agent?.program?.icon ? this.programIcon(t, it.agent.program, 14) : div().w(14).flex_none().text_color(t.accent).child("+"))
          : it.program ? this.programIcon(t, it.program, 14) : div().w(14).flex_none().flex().justify_center().child(this.statusIcon(t, it.status, 7));
        return h_flex().id(`mention-${k}`).h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
          .when(on, (el) => el.bg(t.selected ?? t.hover))
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.pickMention(it, cx); })
          .child(icon)
          .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
            .child(it.kind === "new" ? `New tab "${it.name}"` : it.name))
          .when(it.kind === "new", (el) => el.child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(it.agent?.label ?? "")))
          .when(it.kind !== "new", (el) => el
            .child(div().flex_none().max_w(110).truncate().text_size(11).text_color(t.dim).child(it.sub ?? ""))
            .child(this.statusIcon(t, it.status, 7)));
      }));
  }

  // Dragging from one block into another selects the blocks between.
  dragOver(e, i, cx) {
    if (this.dragFrom == null || e.pressed_button !== "left") return;
    if (i === this.dragFrom && !this.sel) return;
    this.select(this.dragFrom, i, cx);
  }

  // A click below the last block: type in a fresh paragraph there.
  clickEnd(cx) {
    const last = this.blocks[this.blocks.length - 1];
    if (last?.type === "p" && !last.text.trim()) return this.focusBlock(this.blocks.length - 1, 0, cx);
    this.blocks.push(block("p"));
    this.syncFields();
    this.focusBlock(this.blocks.length - 1, 0, cx);
  }

  toggle(b, cx) {
    b.checked = !b.checked;
    this.changed(cx);
  }

  remove(b, cx) {
    const i = this.indexOf(b.id);
    if (i >= 0) this.blocks.splice(i, 1);
    this.syncFields();
    this.changed(cx);
  }

  // ---------- source mode ----------

  editSource(cx) {
    if (!this.path || this.source) return;
    const t = theme();
    this.source = EditorState.new({
      language: "markdown", value: this.body, soft_wrap: true, line_numbers: false, folding: false,
      font_family: settings().font_family,
      syntax: { heading: t.foreground, strong: t.foreground, list: t.accent, link: t.dim, code: t.ansi2, quote: t.muted },
    });
    this.source.on("change", (_e, cx) => {
      this.body = this.source.value();
      this.dirty = true;
      this.scheduleSave(cx);
      cx.notify();
    });
    this.source.focus();
    cx.notify();
  }

  doneSource(cx) {
    if (!this.source) return;
    this.saveTask?.cancel();
    this.save(cx);
    this.source.release();
    this.source = null;
    this.releaseFields();
    this.blocks = parse(this.body);
    this.syncFields();
    cx.notify();
  }

  insertLink(text, label, cx) {
    this.picker = false;
    if (this.source) { this.source.focus(); this.source.replace(text); return cx.notify(); }
    const i = this.indexOf(this.lastFocus), b = this.blocks[i], st = b && this.states.get(b.id);
    if (st && b.type !== "code") {
      st.focus();
      st.replace_with_token({ id: `${text}/${Date.now()}`, text, label });
      b.text = this.read(st);
      return this.changed(cx);
    }
    this.blocks.push(block("ul", text));
    this.changed(cx);
  }

  resolveConflict(keepMine, cx) {
    const file = this.conflict ?? "";
    this.conflict = null;
    if (keepMine) {
      this.disk = file;
      this.dirty = true;
      this.save(cx);
      return;
    }
    this.dirty = false;
    this.setText(file);
    this.source?.set_value(this.body);
    cx.notify();
  }

  // Sessions linked in the note that need you, and the blocks they're on.
  waiting() {
    const who = new Set(), at = [];
    this.blocks.forEach((b, i) => {
      for (const lm of b.text.matchAll(LINK)) {
        if (resolve(lm[3], lm[4])?.status !== "blocked") continue;
        who.add(lm[2]);
        if (at[at.length - 1] !== i) at.push(i);
      }
    });
    return { count: who.size, at };
  }

  // The next line (after the one you're on, round to the top) with a session that needs you.
  nextWaiting(cx) {
    const { at } = this.waiting();
    if (!at.length) return;
    const here = this.indexOf(this.focusId ?? this.lastFocus);
    const i = at.find((k) => k > here) ?? at[0];
    this.picker = false;
    this.scroll.scroll_to_item(i);
    this.focusBlock(i, null, cx);
  }

  // ---------- drawing ----------

  statusIcon(t, status, size = 8) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(size + 4).flex_none().text_color(t.working).spin(900);
    if (status === "idle") return div().size(size).flex_none().rounded(size).border(1.5).border_color(t.idle ?? t.dim);
    if (!status) return div().size(size).flex_none().rounded(size).bg(alpha(t.dim, "66"));
    return div().size(size).flex_none().rounded(size).bg(t[status] ?? t.dim);
  }

  programIcon(t, program, size = 16) {
    if (!program?.icon) return div().size(size).flex_none().rounded(4).bg(t.raised);
    return (program.tint ? svg(program.icon).text_color(t.muted) : image(program.icon)).size(size).flex_none();
  }

  // An inline herdr link, drawn inside the text as a chip with its live status.
  chip(t, ctx, size = 14, color = t.foreground) {
    const kind = markOf(ctx.token.text);
    if (kind === "bold" || kind === "italic" || kind === "strike") {
      return div().h(ctx.line_height).flex().items_center().text_size(size).text_color(color)
        .when(ctx.selected, (el) => el.bg(t.selection ?? t.hover))
        .when(kind === "strike", (el) => el.line_through().text_color(t.muted))
        .child(div().font_family(TEXT_FONT).when(kind === "bold", (el) => el.font_weight(700)).when(kind === "italic", (el) => el.italic())
          .child(ctx.token.label ?? ""));
    }
    if (kind === "url") {
      // Never wider than its line: a long address shortens with "…".
      return div().h(ctx.line_height).flex().items_center().cursor_pointer().text_size(size).text_color(t.accent)
        .max_w(Math.max(60, ctx.available_width - 2)).min_w(0).overflow_hidden()
        .when(ctx.selected, (el) => el.bg(t.selection ?? t.hover))
        .child(div().min_w(0).truncate().font_family(TEXT_FONT).underline().child(ctx.token.label ?? ""));
    }
    if (kind === "code") {
      return div().h(Math.max(16, ctx.line_height - 3)).px(5).flex().items_center().rounded(4)
        .bg(t.raised).border(1).border_color(ctx.selected ? t.accent : t.border)
        .font_family(settings().font_family).text_size(12.5).text_color(t.ansi1 ?? t.foreground)
        .child(ctx.token.label ?? ctx.token.text.slice(1, -1));
    }
    // A session: its program's icon, its name, then its status (and for how long it has been working).
    const m = /\(herdr:\/\/(tab|space|terminal)\/([^)\s]+)\)$/.exec(ctx.token.text);
    const r = m ? resolve(m[1], m[2]) : null;
    const blocked = r?.status === "blocked";
    const tint = r?.status ? t[r.status] ?? t.dim : t.dim;
    const status = chipStatus(r);
    // Never wider than its line: a long name shortens with "…" and the status stays visible.
    return h_flex().h(Math.max(16, ctx.line_height - 3)).max_w(Math.max(60, ctx.available_width - 2)).min_w(0).overflow_hidden()
      .px(6).gap(5).items_center().rounded(5).cursor_pointer()
      .bg(alpha(tint, blocked ? "33" : "1a")).border(1).border_color(ctx.selected ? t.accent : alpha(tint, blocked ? "99" : "55"))
      .child(div().flex_none().child(r?.agent?.program?.icon ? this.programIcon(t, r.agent.program, 13) : this.statusIcon(t, r?.status ?? null, 6)))
      .child(div().min_w(0).flex_shrink(1).truncate().text_color(r ? t.foreground : t.dim).when(!r, (el) => el.line_through()).child(r?.title || (m?.[1] === "tab" && lastTitle(m[2])) || ctx.token.label || "link"))
      .when(Boolean(status), (el) => el.child(h_flex().flex_none().gap(4).items_center()
        .when(Boolean(r?.agent?.program?.icon) && Boolean(r?.status), (el) => el.child(this.statusIcon(t, r.status, 6)))
        .child(div().text_size(Math.max(11, size - 2)).text_color(blocked ? t.blocked : t.dim).when(blocked, (el) => el.font_weight(600))
          .child(status))));
  }

  // The gutter before a block's text: bullet, number, checkbox. Clicking it puts the caret in the block.
  marker(t, b, i, number) {
    const box = (child) => div().id(`gut-${b.id}`).w(24).h(SIZE[b.type] * 1.5).flex_none().flex().items_center().justify_center()
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.focusBlock(i, null, cx); })
      .child(child);
    if (b.type === "ul") return box(div().size(5).rounded(3).bg(t.foreground));
    if (b.type === "ol") return box(div().text_size(SIZE.ol).text_color(t.muted).child(`${number}.`));
    if (b.type === "todo") return box(div().id(`check-${b.id}`).size(15).rounded(4).cursor_pointer().flex().items_center().justify_center()
      .border(1.5).border_color(b.checked ? t.accent : t.input).when(Boolean(b.checked), (el) => el.bg(t.accent))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(b, cx); })
      .when(Boolean(b.checked), (el) => el.child(div().text_size(11).font_bold().text_color(t.accent_foreground).child("✓"))));
    return null;
  }

  blockView(t, b, i, number) {
    if (b.type === "hr") return div().id(b.id).w_full().py(10).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(div().w_full().h(1).bg(t.border));
    const st = this.states.get(b.id);
    const size = SIZE[b.type] ?? 14;
    const heading = /^h\d$/.test(b.type);
    const mono = b.type === "code" || b.type === "raw";
    const color = b.type === "todo" && b.checked ? t.dim : b.type === "quote" ? t.muted : t.foreground;
    const field = st
      ? div().id(`f-${b.id}`).flex_1().min_w(0)
        // Wrapping needs a width: turn it on once the field has one, and again when it changes.
        .on_size_change((size, cx) => {
          if (this.widths.get(b.id) === size.width) return;
          this.widths.set(b.id, size.width);
          st.set_soft_wrap(false);
          st.set_soft_wrap(true);
          cx.notify();
        })
        .child(Textarea.new(st).w_full().text_size(size).text_color(color)
        .border_0().bg(alpha(t.background, "00")).p(0)
        .when(heading, (el) => el.font_semibold())
        .font_family(mono ? settings().font_family : TEXT_FONT)
        .token((ctx) => this.chip(t, ctx, size, color))
        .on_token_click((e, cx) => {
          const m = /\(herdr:\/\/(tab|space|terminal)\/([^)\s]+)\)$/.exec(e.token.text);
          // A closed tab starts its agent again, resuming its session.
          if (m?.[1] === "tab" && !resolve("tab", m[2])) return this.resumeTab(m[2], cx);
          if (m) return open(m[1], m[2]);
          const url = urlOf(e.token.text);
          // open_url takes only http(s), so file links go to macOS's `open`.
          if (url?.startsWith("file:")) {
            const failed = (body) => notify({ title: "Couldn't open the file", body: String(body).trim().slice(0, 200), level: "error" });
            exec("open", [url]).then((r) => r.code && failed(r.stderr || url), (err) => failed(err?.message ?? err));
          } else if (url) cx.open_url(url);
        }))
      : div().flex_1().h(size * 1.5);
    const mark = this.marker(t, b, i, number);
    const picked = this.sel && i >= this.selRange()[0] && i <= this.selRange()[1];
    let row = h_flex().id(b.id).key_context("SessionNoteBlock").w_full().items_start().rounded(5).px(4)
      .pl(4 + (b.indent ?? 0) * 24)
      // Clicks in the field place the caret there; this only keeps them from reaching the page.
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.dragFrom = i; this.clearSel(cx); })
      .on_mouse_move((e, cx) => this.dragOver(e, i, cx))
      .when(picked, (el) => el.bg(alpha(t.accent, "33")))
      .when(heading, (el) => el.pt(b.type === "h1" ? 14 : 10).pb(2))
      .when(b.type === "quote", (el) => el.child(div().w(3).self_stretch().rounded(2).bg(t.input).mr(10).flex_none()))
      .when(b.type === "code", (el) => el.bg(t.raised).p(10).my(4).rounded(6))
      .when(Boolean(mark), (el) => el.child(mark))
      .child(field);
    for (const a of new Set(Object.values(BLOCK_KEYS))) row = row.on_action(`session_note_${a}`, (_e, cx) => this.act(b.id, a, cx));
    return row;
  }

  document(t) {
    const counters = [];
    const rows = this.blocks.map((b, i) => {
      let number = 0;
      if (b.type === "ol") {
        const lvl = b.indent ?? 0;
        counters.length = lvl + 1;
        number = counters[lvl] = (counters[lvl] ?? 0) + 1;
      } else if (!LIST.has(b.type)) counters.length = 0;
      return div().id(`row-${b.id}`).w_full()
        .on_size_change((size, cx) => {
          if (this.rowH.get(b.id) === size.height) return;
          this.rowH.set(b.id, size.height);
          if (this.mention) cx.notify();
        })
        .child(this.blockView(t, b, i, number));
    });
    const menu = this.mention ? this.mentionMenu(t) : null;
    return v_flex().id("notes-doc").relative().flex_1().min_h(0).overflow_y_scrollbar().px(14).pt(12).pb(80).gap(4)
      .track_scroll(this.scroll)
      .on_size_change((size, _cx) => { this.docW = size.width; })
      .on_scroll_wheel((_e, cx) => { if (this.mention) cx.notify(); })
      .on_mouse_up("left", (_e, _cx) => { this.dragFrom = null; })
      .on_mouse_down("left", (_e, cx) => { this.mention = null; this.clearSel(cx); this.clickEnd(cx); })
      .children(rows)
      .when(Boolean(menu), (el) => el.child(menu));
  }

  pickerView(t) {
    const rows = [];
    for (const s of spaces()) {
      rows.push(h_flex().id(`pick-space-${s.id}`).h(30).px(10).gap(8).items_center().rounded(6).cursor_pointer()
        .hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { this.insertLink(`[${s.name}](herdr://space/${s.id})`, s.name, cx); cx.notify(); })
        .child(this.statusIcon(t, s.status))
        .child(div().flex_1().truncate().font_semibold().child(s.name))
        .child(div().text_size(11).text_color(t.dim).child(s.branch ?? "")));
      for (const tab of s.tabs) {
        const a = agents().find((x) => x.tab === tab.id);
        rows.push(h_flex().id(`pick-tab-${tab.id}`).h(28).pl(28).pr(10).gap(8).items_center().rounded(6).cursor_pointer()
          .hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => { this.insertLink(`[${tabLabel(tab)}](herdr://tab/${tab.id})`, tabLabel(tab), cx); cx.notify(); })
          .child(a ? this.programIcon(t, a.program, 14) : div().size(14).flex_none())
          .child(div().flex_1().truncate().text_color(t.muted).child(tabLabel(tab)))
          .child(this.statusIcon(t, tab.status, 7)));
      }
    }
    return v_flex().id("notes-picker").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(1)
      .child(div().px(10).pt(4).pb(6).text_size(11).text_color(t.dim).child(this.lastFocus || this.source ? "Insert a link at the cursor" : "Add it to the end of the note"))
      .children(rows);
  }

  emptyView(t, space) {
    const loose = this.notes.filter((n) => !n.space || !spaces().some((s) => s.id === n.space));
    return v_flex().flex_1().min_h(0).overflow_y_scrollbar().p(16).gap(12)
      .child(div().text_color(t.muted).text_size(12.5).child(space ? `No note for ${space.name} yet.` : "No space shown."))
      .when(Boolean(space), (el) => el.child(h_flex().id("notes-create").h(30).px(12).gap(6).items_center().rounded(7).cursor_pointer()
        .bg(t.solid).text_color(t.solid_foreground).text_size(12.5).font_semibold()
        .hover((x) => x.opacity(0.9))
        .on_click((_e, cx) => this.create(space, cx))
        .child("Start a note")))
      .when(Boolean(space) && loose.length > 0, (el) => el
        .child(div().pt(8).text_size(11).text_color(t.dim).child("Or pick up a note whose space is gone"))
        .children(loose.map((n) => h_flex().id(`attach-${n.path}`).h(28).px(8).gap(8).items_center().rounded(6).cursor_pointer()
          .hover((x) => x.bg(t.hover))
          .on_click((_e, cx) => this.attach(n, space, cx))
          .child(div().flex_1().truncate().child(n.path.split("/").pop().replace(/\.md$/i, "")))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(n.dir.split("/").pop())))))
      .when(Boolean(this.error), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(this.error)));
  }

  button(t, id, label, onClick, strong = false) {
    return div().id(id).h(24).px(8).flex_none().flex().items_center().rounded(6).cursor_pointer()
      .text_size(11.5).text_color(strong ? t.foreground : t.muted)
      .when(strong, (el) => el.bg(t.raised))
      .hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  render(cx) {
    const t = theme();
    const space = spaces().find((s) => s.active) ?? null;
    if ((space?.id ?? null) !== this.spaceId) this.switchTo(space, cx);
    const name = this.path ? this.path.split("/").pop().replace(/\.md$/i, "") : "Notes";
    const state = this.conflict != null ? "" : this.dirty ? "Saving…" : "";
    const waiting = this.path ? this.waiting() : { count: 0, at: [] };

    // Bare (the 0.1.19 layout's panel, like Files and Changes there): no frame of its own, a
    // single 32px header line with the folder beside the name.
    const bare = props()?.bare === true;
    const folder = this.path ? tidyHome(this.path).replace(/\/[^/]*$/, "") : "";
    const header = h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(6).items_center()
      .when(!bare, (el) => el.border_b(1).border_color(t.border))
      .when(bare, (el) => el.text_size(12.5)
        .child(div().flex_none().max_w_1_2().font_medium().truncate().child(name))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder)))
      .when(!bare, (el) => el.child(v_flex().flex_1().min_w(0).overflow_hidden()
        .child(div().w_full().font_semibold().truncate().child(name))
        .when(Boolean(folder), (el) => el.child(div().w_full().text_size(10.5).text_color(t.dim).truncate().child(folder)))))
      .when(Boolean(state), (el) => el.child(div().text_size(11).text_color(t.dim).child(state)))
      .when(waiting.count > 0 && !this.source, (el) => el.child(div().id("notes-waiting").h(22).px(7).flex_none().flex().gap(5).items_center().rounded(11)
        .cursor_pointer().bg(alpha(t.blocked, "26")).text_size(11.5).font_weight(600).text_color(t.blocked)
        .hover((x) => x.bg(alpha(t.blocked, "40")))
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click((_e, cx) => { cx.stop_propagation(); this.nextWaiting(cx); })
        .child(div().size(6).rounded(3).bg(t.blocked))
        .child(`${waiting.count} need${waiting.count === 1 ? "s" : ""} you`)))
      .when(Boolean(this.path), (el) => el
        .child(this.button(t, "notes-link", this.picker ? "Cancel" : "+ Session", (cx) => { this.picker = !this.picker; cx.notify(); }))
        .child(this.source
          ? this.button(t, "notes-done", "Done", (cx) => this.doneSource(cx), true)
          : this.button(t, "notes-source", "Source", (cx) => this.editSource(cx))));

    const conflictBar = this.conflict == null ? null
      : h_flex().flex_none().px(14).py(8).gap(8).items_center().border_b(1).border_color(t.border).bg(alpha(t.blocked, "1a"))
        .child(div().flex_1().text_size(11.5).text_color(t.blocked).child("The file changed on disk while you edited it."))
        .child(this.button(t, "notes-keep", "Keep mine", (cx) => this.resolveConflict(true, cx), true))
        .child(this.button(t, "notes-take", "Take the file's", (cx) => this.resolveConflict(false, cx)));

    const font = settings();
    const body = this.error && !this.path ? div().p(16).text_size(11.5).text_color(t.blocked).child(this.error)
      : this.loading ? div().p(16).text_size(12).text_color(t.dim).child("Loading…")
      : this.picker ? this.pickerView(t)
      : !this.path ? this.emptyView(t, space)
      : this.source ? div().flex_1().min_h(0).p(8).child(Editor.new(this.source).font_family(font.font_family).text_size(13).size_full())
      : this.document(t);

    return v_flex().id("session-notes").key_context("SessionNotes").size_full().min_h(0).overflow_hidden()
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .text_color(t.foreground).text_size(14)
      .on_action("session_notes_escape", (_e, cx) => {
        if (this.picker) { this.picker = false; cx.notify(); }
        else if (this.source) this.doneSource(cx);
        else if (this.focusId) this.act(this.focusId, "escape", cx);
      })
      .child(header)
      .when(Boolean(conflictBar), (el) => el.child(conflictBar))
      .child(body);
  }

  async close(cx) {
    this.watch?.cancel();
    if (this.dirty && this.path && this.conflict == null) await writeTextFile(this.path, this.front + this.body, this.disk).catch(() => null);
  }
}
