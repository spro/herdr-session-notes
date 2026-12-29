// Session notes: a markdown note per space, edited block by block like Notion, with live links
// to herdr tabs, spaces and agents. Notes live in ~/notes/herdr/<repo>/<name>.md; front
// matter `herdr-space: <id>` ties one to its space. Links look like
// [label](herdr://tab/<id>) and draw live status.
import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, EditorState, Editor, TextView, TextareaState, Textarea, ScrollHandle } from "gpui-base";
import {
  spaces, machines, agents, panes, focused, theme, settings, run, exec, home, appHome, checking, knownAgents, notify,
  readTextFile, writeTextFile as writeFile, watchFolder, window, nextCommand, props, openOverlay, closeOverlay, shared, setShared, layout,
} from "herdr";
import * as fs from "fs/promises";
import { dump, selftest } from "./selftest.js";
import { parse, serialize, checkMark, setMark, isStep, itemEnd, shortcut, block, blockKey, merge3, takeOpen, takeKept, sectionEnd, foldedAway, parentsOf, openTasks, allTasks, taskChanges, MAX_INDENT, LIST, TEXT } from "./blocks.js";

const ROOT = () => `${home()}/notes/herdr`;
const FRONT = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const CODE = /`([^`\n]+)`/g;
const LINK = /\[([^\]\n]*)\]\((herdr:\/\/(tab|space|terminal)\/([^)\s]+))\)/g;
// A web or file link, [label](https://…), [label](file:///…) or [label](~/…), or a bare https://,
// file:// or ~/ address (not its trailing punctuation). A click opens it with the Mac's default app for it.
const ADDR = String.raw`(?:(?:https?|file):\/\/|~\/)`;
const WEB = new RegExp(String.raw`\[([^\]\n]*)\]\((${ADDR}[^)\s]+)\)|(?<![\w<~])(${ADDR}[^\s<>()\]]*[^\s<>()\].,;:!?'"])`, "g");
const urlOf = (text) => new RegExp(String.raw`\((${ADDR}[^)\s]+)\)$`).exec(text)?.[1] ?? (new RegExp("^" + ADDR).test(text) ? text : null);
const STATUS_WORD = { blocked: "needs you", working: "working", done: "done", idle: "idle" };
// Note text uses the system font: herdr's bundled UI font has no bold or italic faces.
const TEXT_FONT = ".SystemUIFont";
const SIZE = { h1: 24, h2: 19, h3: 16, p: 14, ul: 14, ol: 14, todo: 14, quote: 14, code: 12.5, raw: 13 };
const HEAD_PAD = { h1: 14, h2: 10, h3: 10 }; // space above a heading
const PLACEHOLDER = { p: "Type '#' for a heading, '-' for a list, '[]' for a todo", h1: "Heading 1", h2: "Heading 2", h3: "Heading 3", ul: "List", ol: "List", todo: "To-do", quote: "Quote", code: "Code" };

// A theme color at alpha `a` (hex pair), whether or not it already has one.
const alpha = (c, a) => (typeof c === "string" && c.startsWith("#") ? c.slice(0, 7) + a : c);
const foldKey = (b) => `${b.type}|${b.text}`;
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
  ["tag", /(?<![\w#&/])(#[A-Za-z][\w-]*)/g],
];

// Links, code, bold/italic/strike and #tag spans in a block's text, in order. A bare address or
// tag ending at `caret` is still being typed and stays text.
function spans(md, caret = -1) {
  const out = [...md.matchAll(LINK)].map((m) => Object.assign(m, { kind: "link", label: m[1] }));
  const free = (m) => !out.some((o) => m.index < o.index + o[0].length && o.index < m.index + m[0].length);
  const typing = (m) => caret >= m.index + m[0].length && !/\s/.test(md.slice(m.index + m[0].length, caret));
  for (const m of md.matchAll(WEB)) if (free(m) && !(m[1] == null && typing(m))) out.push(Object.assign(m, { kind: "url", label: m[1] ?? m[3] }));
  for (const [kind, re] of MARKS) {
    for (const m of md.matchAll(re)) if (free(m) && !(kind === "tag" && typing(m))) out.push(Object.assign(m, { kind, label: m[1] }));
  }
  return out.sort((a, b) => a.index - b.index);
}

// Which kind of token a token's text is.
function markOf(text) {
  if (text.startsWith("[")) return /\]\(herdr:/.test(text) ? "link" : "url";
  if (/^(?:https?|file):|^~\//.test(text)) return "url";
  if (text.startsWith("`")) return "code";
  if (text.startsWith("**") || text.startsWith("__")) return "bold";
  if (text.startsWith("~~")) return "strike";
  if (text.startsWith("#")) return "tag";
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
// A day as YYYY-MM-DD, in local time (toISOString's is UTC, a day ahead in the evening).
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const today = () => ymd(new Date());
// Notes are named <space>-<date>.md, or <space>-<date>-<n>.md for another one that day.
const DATED = /-(\d{4}-\d{2}-\d{2})(?:-(\d+))?\.md$/i;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// "Thu, Dec 4" (with the year when it isn't this one).
function dayLabel(date) {
  const [y, m, d] = date.split("-").map(Number);
  const w = new Date(y, m - 1, d).getDay();
  return `${DAYS[w]}, ${MONTHS[m - 1]} ${d}${y === new Date().getFullYear() ? "" : `, ${y}`}`;
}
// What a note is called in the header and the date list: "Today", "Thu, Dec 4", "Thu, Dec 4 (2)".
function noteLabel(n) {
  if (!n) return "Notes";
  // From before dated notes: its name. (Its file time is no date: every save replaces the file.)
  if (!n.dated) return n.path.split("/").pop().replace(/\.md$/i, "");
  const day = n.date === today() ? "Today" : dayLabel(n.date);
  return n.seq > 1 ? `${day} (${n.seq})` : day;
}
const tidyHome = (p) => (p && p.startsWith(home()) ? "~" + p.slice(home().length) : p ?? "");

// When each launcher was last picked from the @ menu, by its argv joined with spaces.
function pickedAgentUse() {
  try { return new Map(Object.entries(JSON.parse(localStorage.getItem("agentUses") ?? "{}"))); } catch { return new Map(); }
}

// Adds terminals hc started (live or finished) whose command runs a launcher, however they were
// started. Slow: one hc call per terminal. A terminal counts for the most specific launcher it
// matches (claude --model opus, not claude).
async function recentAgentUse(choices) {
  const used = pickedAgentUse();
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

const HEAT_MS = 2 * 3600000;

// Blends two #rrggbb colors: k = 0 gives a, 1 gives b. (Anything else: b.)
function mix(a, b, k) {
  if (!/^#[0-9a-f]{6}/i.test(a ?? "") || !/^#[0-9a-f]{6}/i.test(b ?? "")) return b;
  const ch = (c, i) => parseInt(c.slice(i, i + 2), 16);
  return "#" + [1, 3, 5].map((i) => Math.round(ch(a, i) + (ch(b, i) - ch(a, i)) * k).toString(16).padStart(2, "0")).join("");
}

function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// First pre-edit copy of each day. The CLI uses the same create-only path.
const savedDays = new Map();
async function writeTextFile(path, text, previous) {
  const day = today();
  if (previous != null && savedDays.get(path) !== day && path.startsWith(ROOT() + "/")) {
    const dir = ROOT() + "/.daily" + path.slice(ROOT().length);
    const copy = `${dir}/${day}.md`;
    try {
      if (await readTextFile(copy).catch(() => null) == null) {
        await exec("mkdir", ["-p", dir]);
        const { changed } = await fileTimes(path);
        if (changed) await writeFile(copy, `<!--herdr-modified:${Math.floor(changed / 1000)}-->\n` + previous, null);
      }
      savedDays.set(path, day);
    } catch { /* Snapshot failure must not prevent editing. */ }
  }
  return writeFile(path, text, previous);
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

// A short lowercase tab name for a task, like "refund approval", from Haiku through the claude
// CLI with nothing loaded (no tools, settings, hooks or MCP), so it answers in about two
// seconds. "" when that fails.
export async function haikuName(ask) {
  const prompt = "Give this task a 1-2 word lowercase name. Just the name.\n\n" + ask.slice(0, 1000);
  // stdin from /dev/null, or claude -p waits 3s for piped input first.
  const r = await exec("sh", ["-c", 'exec claude -p --model haiku --no-session-persistence --setting-sources "" --strict-mcp-config --tools "" --disable-slash-commands "$1" < /dev/null', "sh", prompt], { cwd: home(), timeout: 30000 });
  return (r?.code === 0 ? r.stdout : "").trim().split("\n")[0].replace(/[\[\]()"*`]/g, "").replace(/[-_]+/g, " ").trim().slice(0, 40);
}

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

function spaceColor(t, s) {
  const c = shared("space.colors")?.[s.id];
  return typeof c === "string" && c.startsWith("#") ? c : t[c ?? "ansi6"] ?? t.ansi6 ?? t.accent;
}

// The dialog of every space's to-dos (session-notes-tabs opens the same one from the command palette).
// A to-do's words, without its session links.
const taskWords = (md) => plainText(md.replace(LINK, "")).replace(/\s*—\s*$/, "").trim();
const openTodos = () => openOverlay({ mod: "session-notes", kind: "dialog", width: 760, height: 0.8, props: { part: "todos" } });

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

// When a file was made and last changed, in ms (0 when unknown). Herdr's fs has no stat.
async function fileTimes(path) {
  const out = (await exec("stat", ["-f", "%B %m", path]).catch(() => null))?.stdout ?? "";
  const [made, changed] = out.trim().split(/\s+/).map((x) => Number(x) * 1000 || 0);
  return { made: made || changed || 0, changed: changed || 0 };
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
  const dated = await Promise.all(files.map(async (f) => ({ f, ms: (await fileTimes(f)).changed })));
  const f = dated.sort((a, b) => b.ms - a.ms)[0]?.f;
  if (!f) return null;
  const cwd = /"cwd":"((?:[^"\\]|\\.)*)"/.exec((await exec("grep", ["-m1", "-o", '"cwd":"[^"]*"', f]).catch(() => null))?.stdout ?? "")?.[1];
  return { argv: ["claude", "--resume", f.split("/").pop().replace(/\.jsonl$/, "")], folder: cwd ?? null, space: null };
}

export default class Notes extends View {
  init(_props, cx) {
    // Refresh elapsed times in both views while the window is visible.
    if (!checking()) cx.timer.every(30000, (cx) => {
      if (window()?.visible === false) return;
      if (this.part === "sessions") this.refreshUsage(cx);
      cx.notify();
    });
    this.notes = [];        // every note: { path, space, dir, date, seq, dated, open, first, tasks }
    this.index = new Map(); // space id -> its newest note's path
    this.bySpace = new Map(); // space id -> its notes, newest first
    // The to-dos dialog (opened from the sidebar or the command palette).
    if (props()?.part === "todos") {
      this.part = "todos";
      this.loading = true;
      this.acted = new Map(); // to-dos closed here, still shown so they can be undone: task or text -> row
      this.watchNotes(cx);
      return;
    }
    // The sessions sidebar (the session-notes-sidebar layout puts this mod there with part: "sessions").
    if (props()?.part === "sessions") {
      this.part = "sessions";
      this.press = null;     // sidebar drag: { id: source space, over, tab?, overTab?, machine? }
      this.sideScroll = ScrollHandle.new();
      this.usage = [];
      if (!checking()) this.refreshUsage(cx);
      this.watchNotes(cx);
      return;
    }
    this.spaceId = null;
    this.drafts = new Map(); // unsaved text to recover on returning to a space after a failed write
    this.chosen = new Map(); // space id -> an older note you opened, kept until + Note or a restart
    this.dates = false;     // showing the list of this space's notes
    this.jump = null;       // the to-do to go to once its note is open: { path, task, text }
    this.moveTodos = localStorage.getItem("moveTodos") !== "false"; // + Note brings the last note's open to-dos
    this.path = null;
    this.disk = null;       // the file's text as last read or written
    this.front = "";
    this.body = "";
    this.blocks = [];
    this.states = new Map(); // block id -> its live field
    this.widths = new Map(); // block id -> its field's laid-out width
    this.focusId = null;    // the block whose field has the keyboard
    this.lastFocus = null;  // ...or had it last
    this.soft = null;
    this.mention = null;    // the @ menu: { id, start, query, sel }
    this.sel = null;        // blocks selected across lines: { a, h } (anchor and head indexes)
    this.dragFrom = null;   // the block a mouse press began in, while the button is held
    this.rowH = new Map();  // block id -> its row's height, to place the @ menu
    this.scroll = ScrollHandle.new(); // the note's scroll area, so the @ menu can open upward near the bottom
    this.dirty = false;
    this.source = null;     // EditorState while editing the whole file as markdown
    this.conflict = null;   // the file's text when it changed under an unsaved edit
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
    // Load the @ menu's agents now, so the first @ doesn't wait on them.
    if (!checking()) this.loadAgents(cx);
  }

  // ---------- files ----------

  // For the sidebar and the to-dos dialog: reads every note, and again whenever one changes.
  watchNotes(cx) {
    if (checking()) return;
    cx.spawn(async (cx) => {
      for (let ok = true; ok;) {
        const watch = watchFolder(ROOT());
        await this.scan();
        if (this.recap) await this.loadRecap(this.recap.range);
        this.loading = false;
        cx.notify();
        ok = await watch.then(() => true, () => false);
      }
    });
  }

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
          const { space, body } = splitFront(text ?? "");
          // The date is in the name; a note from before dated notes sorts by its file's time, below
          // a dated note from the same day.
          const m = DATED.exec(e.name);
          const date = m?.[1] ?? ymd(new Date((await fileTimes(p)).made || Date.now()));
          const tasks = openTasks(parse(body));
          // Its first line past the title, as plain text, for the date list.
          const first = (body.match(/^(?!#\s)(?=.*\S).+$/m)?.[0] ?? "").replace(/ <!--herdr-task:[^>]+-->$/, "")
            .replace(/^\s*(#+\s*|[-*+]\s+(\[[ xX?-]\]\s*)?|\d+[.)]\s+|>\s*)/, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
            .replace(/(\*\*|__|~~|`)(.+?)\1/g, "$2").replace(/(^|\W)[*_](\S.*?)[*_](?=\W|$)/g, "$1$2").trim();
          notes.push({ path: p, dir, space, date, seq: m ? Number(m[2] ?? 1) : 0, dated: Boolean(m), open: tasks.length, first, tasks });
        }
      }
    };
    await walk(ROOT(), 0);
    this.notes = notes;
    // Tabs whose agent stopped after a long turn without updating its to-do (see `session-note stop`).
    this.stale = new Set(await fs.readdir(`${ROOT()}/.stale`).catch(() => []));
    // Each space's notes, newest first; `index` keeps the newest, the one a space opens on.
    this.bySpace = new Map();
    const newest = [...notes].sort((a, b) => b.date.localeCompare(a.date) || b.seq - a.seq || a.path.localeCompare(b.path));
    for (const n of newest) {
      if (!n.space) continue;
      if (!this.bySpace.has(n.space)) this.bySpace.set(n.space, []);
      this.bySpace.get(n.space).push(n);
    }
    this.index = new Map([...this.bySpace].map(([id, list]) => [id, list[0].path]));
  }

  // The note a space shows: one you went back to on purpose, else its newest.
  pathFor(spaceId) {
    const chosen = this.chosen.get(spaceId);
    if (chosen && this.bySpace.get(spaceId)?.some((n) => n.path === chosen)) return chosen;
    return this.index.get(spaceId) ?? null;
  }

  noteAt(path) { return this.notes.find((n) => n.path === path) ?? null; }

  setText(text) {
    this.disk = text;
    ({ front: this.front, body: this.body } = splitFront(text));
    this.releaseFields();
    this.parseBody();
    this.syncFields();
  }

  // The body's blocks, with the headings you folded in this note still folded.
  parseBody() {
    this.blocks = this.withFolds(parse(this.body), this.path);
  }

  withFolds(blocks, path) {
    const folded = new Set(this.savedFolds()[path]);
    for (const b of blocks) if (folded.has(foldKey(b))) b.folded = true;
    return blocks;
  }

  savedFolds() {
    try { return JSON.parse(localStorage.getItem("folds") ?? "{}"); } catch { return {}; }
  }

  // Folds are remembered by heading text for each note, outside its file, so agents never see them.
  saveFolds(path = this.path, blocks = this.blocks) {
    const { [path]: before = [], ...rest } = this.savedFolds();
    const now = blocks.filter((b) => b.folded).map(foldKey);
    if (now.join("\n") === before.join("\n")) return;
    if (now.length) rest[path] = now;
    try { localStorage.setItem("folds", JSON.stringify(Object.fromEntries(Object.entries(rest).slice(-200)))); } catch {}
  }

  async load(path) {
    this.watch?.cancel();
    this.saveTask?.cancel();
    this.path = path;
    this.saveError = null;
    this.source?.release();
    this.source = null;
    this.conflict = null;
    this.dirty = false;
    if (!path) { this.releaseFields(); this.disk = null; this.front = ""; this.body = ""; this.blocks = []; return; }
    const text = await readTextFile(path).catch(() => null);
    if (this.path !== path) return;
    const draft = this.drafts.get(path);
    this.drafts.delete(path);
    this.setText(draft ?? text ?? "");
    if (draft != null && draft !== text) {
      this.dirty = true;
      this.conflict = text ?? "";
    }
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
        if (this.path !== path) return;
        if (text == null) {
          // Renamed or moved: find the note that claims this space now.
          await this.scan();
          if (this.path !== path) return;
          const moved = this.index.get(this.spaceId);
          if (moved && moved !== path) {
            const pending = this.dirty ? this.body : null;
            await this.load(moved);
            if (this.path !== moved) return;
            if (pending != null) { this.body = pending; this.parseBody(); this.syncFields(); this.dirty = true; this.scheduleSave(cx); }
            this.follow(cx);
            cx.notify();
            return;
          }
          continue;
        }
        if (text === this.disk || (this.writing?.path === path && this.writing.text === text)) continue;
        if (this.conflict != null) { this.conflict = text; cx.notify(); continue; }
        if (this.dirty) {
          if (this.source) { this.conflict = text; cx.notify(); } else this.mergeIn(text, cx);
          continue;
        }
        this.takeFile(text);
        this.source?.set_value(this.body);
        cx.notify();
      }
    });
  }

  // The file changed with no edits of ours pending: take its text but keep the blocks (and their
  // fields) that didn't change. Remaking every field collapses the note for a frame, which threw
  // the scroll back to the top on every agent edit.
  takeFile(text) {
    this.disk = text;
    ({ front: this.front, body: this.body } = splitFront(text));
    this.blocks = merge3(this.blocks, this.blocks, parse(this.body), blockKey).items;
    this.syncFields();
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
    const path = this.path, disk = this.disk, text = this.front + this.body;
    const writing = this.writing = { path, text };
    try {
      await writeTextFile(path, text, disk);
      // The watcher, a newer edit or a note switch may have won the race.
      if (this.path !== path || this.disk !== disk) return;
      this.disk = text;
      this.saveError = null;
      this.dirty = this.front + this.body !== text;
      if (this.dirty) this.scheduleSave(cx);
    } catch (e) {
      const now = await readTextFile(path).catch(() => null);
      if (this.path !== path || this.disk !== disk) return;
      if (now == null || now === disk) {
        this.saveError = String(e?.message ?? e);
      } else if (this.source) this.conflict = now;
      else return this.mergeIn(now, cx);
    } finally {
      if (this.writing === writing) this.writing = null;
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
    const seen = new Set();
    for (const b of this.blocks) {
      if (b.type !== "todo" || isStep(b)) continue;
      if (!b.task || seen.has(b.task)) b.task = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
      seen.add(b.task);
    }
    this.saveFolds();
    this.body = serialize(this.blocks);
    this.dirty = true;
    this.scheduleSave(cx);
    cx.notify();
  }

  // The space switched (or first render): save what's pending, then show its note.
  switchTo(space, cx) {
    this.spaceId = space?.id ?? null;
    this.dates = false;
    const target = this.spaceId;
    this.saveTask?.cancel();
    this.loading = true;
    cx.spawn(async (cx) => {
      if (this.dirty) await this.save(cx);
      if (this.spaceId !== target) return;
      try {
        await this.scan();
        if (this.spaceId !== target) return;
        if (this.dirty && this.path) {
          this.drafts.set(this.path, this.front + this.body);
          notify({ title: "Note edits held in memory", body: "Return to the note to resolve unsaved edits before closing Herdr.", level: "warning" });
        }
        await this.load(space ? this.pathFor(space.id) : null);
        if (this.spaceId !== target) return;
      } catch (e) { this.error = String(e?.stack ?? e); }
      this.loading = false;
      this.land(cx);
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

  // + Note: a new note dated today, beside the space's last one (or in its repo's folder), starting
  // with copies of the last one's #keep lines, and its open to-dos when the box by + Note is ticked.
  create(space, cx) {
    this.dates = false;
    cx.spawn(async (cx) => {
      try {
        if (this.dirty) await this.save(cx);
        if (this.dirty || this.spaceId !== space.id) return;
        await this.scan();
        const last = this.bySpace.get(space.id)?.[0] ?? null;
        const dir = last?.dir ?? `${ROOT()}/${slug(await this.repoName(space))}`;
        await exec("mkdir", ["-p", dir]);
        let path = `${dir}/${slug(space.name)}-${today()}.md`;
        for (let n = 2; (await readTextFile(path).catch(() => null)) != null; n++) path = `${dir}/${slug(space.name)}-${today()}-${n}.md`;
        const kept = last ? takeKept(this.withFolds(parse(splitFront((await readTextFile(last.path).catch(() => null)) ?? "").body), last.path)) : [];
        // Kept lines go under the date, or above it when they bring their own heading.
        const date = block("h1", dayLabel(today()));
        const top = /^h\d$/.test(kept[0]?.type) ? [...kept, date] : [date, ...kept];
        await writeTextFile(path, `---\nherdr-space: ${space.id}\n---\n` + serialize(top), null);
        this.saveFolds(path, top); // #keep sections you had folded stay folded
        await this.scan();
        if (this.spaceId !== space.id || this.dirty) return;
        this.chosen.delete(space.id);
        await this.load(path);
        if (this.path !== path || this.spaceId !== space.id) return;
        this.follow(cx);
        this.blocks.push(block("p"));
        this.syncFields();
        this.focusBlock(this.blocks.length - 1, 0, cx);
        if (this.moveTodos && last?.open > 0) await this.moveOpen(last, cx);
      } catch (e) { this.error = String(e?.message ?? e); }
      cx.notify();
    });
  }

  // Opens one of this space's notes. An older one stays open for this space until + Note or a restart.
  openNote(path, cx) {
    this.dates = false;
    if (path === this.path) { this.land(cx); return cx.notify(); }
    const spaceId = this.spaceId;
    cx.spawn(async (cx) => {
      if (this.dirty) await this.save(cx);
      if (this.dirty || this.spaceId !== spaceId) return;
      if (path === this.index.get(spaceId)) this.chosen.delete(spaceId);
      else this.chosen.set(spaceId, path);
      await this.load(path);
      if (this.path !== path || this.spaceId !== spaceId) return;
      this.land(cx);
      this.follow(cx);
      cx.notify();
    });
  }

  // Moves the last note's open to-dos (and the lines under each) to the end of this one. The last
  // note keeps its ticked ones and says where the rest went. Moving, not copying, keeps each to-do
  // in one note, so `session-note check` finds it once.
  async moveOpen(last, cx) {
    const destination = this.path;
    try {
      const text = await readTextFile(last.path);
      if (this.path !== destination || this.source || this.loading) return;
      const { front, body } = splitFront(text);
      const { kept, moved } = takeOpen(parse(body), `Moved the open to-dos to the ${dayLabel(this.noteAt(this.path)?.date ?? today())} note.`);
      if (!moved.length) return;
      const origin = last.date ?? DATED.exec(last.path)?.[1];
      for (const b of moved) {
        if (origin && b.type === "todo") b.from = [...(b.from ?? []), origin];
      }
      this.blocks.push(block("h2", `From ${noteLabel(last)}`), ...moved.map((x) => ({ ...x, id: block(x.type).id })));
      this.changed(cx);
      // Persist the destination first. A failed write must never erase the only copy.
      const expected = this.front + this.body;
      this.saveTask?.cancel();
      await this.save(cx);
      if (this.path !== destination || this.disk !== expected) {
        throw new Error("Could not confirm the new note was saved. The original to-dos are still in the previous note.");
      }
      await writeTextFile(last.path, front + serialize(kept), text);
      await this.scan();
    } catch (e) {
      notify({ title: "Couldn’t finish moving to-dos", body: String(e?.message ?? e), level: "warning" });
    }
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
    st = TextareaState.new({ value: "" });
    st.set_auto_grow(1, 40);
    this.fill(st, b.text);
    st.on("change", (_e, cx) => this.typed(b.id, cx));
    st.on("focus", (_e, cx) => {
      this.focusId = this.lastFocus = b.id;
      if (this.mention && this.mention.id !== b.id) this.mention = null;
      cx.notify();
    });
    st.on("blur", (_e, cx) => {
      if (this.focusId === b.id) this.focusId = null;
      // A tag or address typed at the end of the line becomes a chip once you leave it.
      const v = this.read(st);
      if (spans(v).length !== (st.content().tokens?.length ?? 0)) this.fill(st, v);
      cx.notify();
    });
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

  // The hint drawn on an empty block: a paragraph shows the shortcuts only on the line you're on
  // (the last line when none is), so a run of blank lines doesn't repeat it.
  hint(b, st) {
    if (st.value()) return "";
    if (b.type !== "p") return PLACEHOLDER[b.type] ?? "";
    return this.focusId === b.id || (!this.focusId && this.blocks.at(-1) === b) ? PLACEHOLDER.p : "";
  }

  // Makes fields for the blocks that will draw; drops fields of blocks that are gone.
  syncFields() {
    const live = new Set();
    for (const b of this.blocks) {
      if (!(TEXT.has(b.type) || b.type === "raw")) continue;
      this.field(b);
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

  // ---------- folding sections ----------

  toggleSection(b, cx) {
    b.folded = !b.folded;
    this.saveFolds();
    this.mention = this.sel = null;
    // The keyboard can't stay in a line that's no longer drawn.
    if (foldedAway(this.blocks).has(this.indexOf(this.focusId))) this.focusBlock(this.indexOf(b.id), null, cx);
    cx.notify();
  }

  // Unfolds whatever hides block `i`, so the caret never lands out of sight.
  reveal(i) {
    if (!foldedAway(this.blocks).has(i)) return;
    this.blocks.forEach((b, k) => { if (k < i && b.folded && sectionEnd(this.blocks, k) > i) b.folded = false; });
    this.saveFolds();
  }

  // The next block above (-1) or below (1) block `i` that isn't folded away, or -1.
  nextShown(i, dir) {
    const hidden = foldedAway(this.blocks);
    for (let j = i + dir; j >= 0 && j < this.blocks.length; j += dir) if (!hidden.has(j)) return j;
    return -1;
  }

  focusBlock(i, caret, cx) {
    const b = this.blocks[i];
    if (!b || !(TEXT.has(b.type) || b.type === "raw")) return;
    this.reveal(i);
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
    b.type = type; b.text = text; b.folded = false;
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

  // A folded heading at the end brings its hidden section along.
  selRange() {
    const lo = Math.min(this.sel.a, this.sel.h), hi = Math.max(this.sel.a, this.sel.h);
    return [lo, this.blocks[hi]?.folded ? sectionEnd(this.blocks, hi) - 1 : hi];
  }

  select(a, h, cx) {
    h = Math.max(0, Math.min(this.blocks.length - 1, h));
    this.sel = { a, h };
    // Keep the keyboard in a text field inside the range so keys still arrive.
    const [lo, hi] = this.selRange(), hidden = foldedAway(this.blocks);
    for (let k = h; k >= lo && k <= hi; k += h >= a ? -1 : 1) {
      if (hidden.has(k)) continue;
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
      else {
        const next = this.nextShown(this.sel.h, dir);
        if (next >= 0) this.select(this.sel.a, next, cx);
      }
      return true;
    }
    if (action === "selall") {
      const r = st.selected_range(), len = st.value().length;
      if (!this.sel && len > 0 && !(r.start === 0 && r.end === len)) { st.set_selected_range({ start: 0, end: len }); return true; }
      this.select(0, this.nextShown(this.blocks.length, -1), cx);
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
      const at = action === "up" ? Math.min(this.sel.a, this.sel.h) : Math.max(this.sel.a, this.sel.h);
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
        // Cmd-Enter ticks a to-do and folds a heading, as in Notion; on any other text it makes a to-do.
        if (/^h\d$/.test(b.type)) return this.toggleSection(b, cx);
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
        if (LIST.has(b.type)) { b.indent = Math.min(MAX_INDENT, (b.indent ?? 0) + 1); return this.changed(cx); }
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
      if (kind === "code" || kind === "tag") {
        const span = Math.max(1, s.range.end - s.range.start);
        const codeW = kind === "tag" ? 12 + [...(s.token.label ?? "")].reduce((sum, ch) => sum + charWidth(ch, size - 1.5, false), 0)
          : 12 + [...(s.token.label ?? "")].length * 12.5 * 0.6;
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
    for (let j = this.nextShown(i, dir); j >= 0; j = this.nextShown(j, dir)) {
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
  // --model opus) and the other installed agents, the most recently used first. Shows them sorted
  // by @ menu picks right away, then re-sorts once the slower terminal history is in. Any list
  // already loaded stays up meanwhile.
  loadAgents(cx) {
    if (this.loadingAgents) return;
    this.loadingAgents = true;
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
      if (!choices.length) choices.push({ label: "Claude Code", argv: ["claude"], program: null });
      const sortBy = (used) => [...choices].sort((a, b) => (used.get(b.argv.join(" ")) ?? 0) - (used.get(a.argv.join(" ")) ?? 0));
      this.agentChoices = sortBy(pickedAgentUse());
      cx.notify();
      const used = await recentAgentUse(choices).catch(() => null);
      if (used) { this.agentChoices = sortBy(used); cx.notify(); }
      this.loadingAgents = false;
    });
  }

  // With nothing typed, a new tab comes first, so Enter starts one; then this space's tabs. A
  // query puts matching tabs and spaces first. Only the most recent agents show, until "More".
  mentionItems() {
    const q = (this.mention?.query ?? "").trim().toLowerCase();
    const has = (s) => !q || String(s ?? "").toLowerCase().includes(q);
    const starts = (s) => q && String(s ?? "").toLowerCase().startsWith(q);
    const items = [];
    for (const s of spaces()) {
      const here = s.id === this.spaceId;
      for (const t of s.tabs) {
        const name = tabLabel(t);
        if (!has(name) && !has(t.name) && !has(s.name)) continue;
        const a = agents().find((x) => x.tab === t.id);
        items.push({ kind: "tab", id: t.id, name, sub: s.name, status: t.status, program: a?.program, rank: q ? (starts(name) ? 0 : has(name) ? 1 : 2) : here ? 0 : 1 });
      }
      if (q && has(s.name)) items.push({ kind: "space", id: s.id, name: s.name, sub: s.branch ? `space · ${s.branch}` : "space", status: s.status, rank: starts(s.name) ? 0 : 1 });
    }
    items.sort((a, b) => a.rank - b.rank);
    const found = items.slice(0, q ? 5 : 4);
    // With no name typed, the new tab goes unnamed and Haiku names it from the line.
    const choices = this.agentChoices ?? [];
    const shown = this.mention?.allAgents ? choices : choices.slice(0, 2);
    const fresh = shown.map((agent) => ({ kind: "new", name: q ? this.mention.query.trim() : "", agent }));
    if (shown.length < choices.length) fresh.push({ kind: "more", name: `More agents (${choices.length - shown.length})` });
    return q && found.length ? [...found, ...fresh] : [...fresh, ...found];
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
    if (item.kind === "more") {
      this.mention = { ...m, allAgents: true };
      st.focus();
      return cx.notify();
    }
    if (item.kind !== "new") {
      put(`[${item.name}](herdr://${item.kind}/${item.id})`, item.name);
      return cx.notify();
    }
    const agent = item.agent ?? { label: "Claude Code", argv: ["claude"] };
    const label = item.name || agent.label;
    // The rest of the line it was started from is the agent's first message: the "@name" only
    // names the tab, links read as their names, and formatting marks drop.
    const line = this.read(st);
    const ask = plainText(line.slice(0, m.start) + " " + line.slice(end)).trim();
    const task = this.brief(this.indexOf(b.id), ask);
    rememberAgentUse(agent.argv);
    // On top next time; the list re-reads in the background so it never makes the menu wait.
    const key = agent.argv.join(" ");
    if (this.agentChoices) this.agentChoices = [...this.agentChoices].sort((a, b) => (b.argv.join(" ") === key) - (a.argv.join(" ") === key));
    this.loadAgents(cx);
    cx.spawn(async (cx) => {
      const args = { space: this.spaceId, argv: agent.argv, focus: false };
      if (item.name) args.name = item.name;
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
      put(`[${label}](herdr://tab/${tab})`, label, false);
      this.changed(cx);
      if (!item.name && ask) this.nameTab(tab, ask, cx);
      run("tab.select", { id: tab });
      if (made.terminal) run("pane.focus", { terminal: made.terminal });
      cx.notify();
    });
  }

  // An unnamed new tab: Haiku names it from the line it was started from, a few words, and the
  // tab and its links in the note take that name.
  nameTab(tab, ask, cx) {
    cx.spawn(async (cx) => {
      const name = await haikuName(ask).catch(() => "");
      if (!name) return;
      run("tab.rename", { id: tab, name });
      rememberTitle(tab, name);
      this.relink(tab, name, cx);
    });
  }

  // Points the note's links to a tab at a new name, keeping the caret where it was.
  relink(tab, name, cx) {
    const old = new RegExp(`\\[[^\\]\\n]*\\]\\(herdr://tab/${tab}\\)`, "g");
    let hit = false;
    for (const b of this.blocks) {
      const st = this.states.get(b.id);
      const md = st ? this.read(st) : b.text;
      if (!md.includes(`(herdr://tab/${tab})`)) continue;
      hit = true;
      const next = md.replace(old, `[${name}](herdr://tab/${tab})`);
      b.text = next;
      if (!st) continue;
      const at = b.id === this.focusId ? st.selected_range().start : null;
      this.fill(st, next, at == null ? null : at > md.search(old) ? at + next.length - md.length : at);
    }
    if (hit) this.changed(cx);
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
    this.sendTo(hit.r, msg, ask, cx);
  }

  // Sends a message to a session's agent, and says so with the first words of `about`.
  sendTo(r, msg, about, cx) {
    const name = r.title || "the session", to = r.agent.address;
    cx.spawn(async (cx) => {
      const r = await exec("hc", ["send", to, msg]).catch((e) => ({ code: 1, stderr: String(e) }));
      if (r.code === 0) notify({ title: `Sent to ${name}`, body: about.slice(0, 120), level: "success" });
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
    const parents = parentsOf(blocks, i).map((k) => text(blocks[k])), children = [];
    if (LIST.has(b.type)) {
      for (let k = i + 1; k < blocks.length && LIST.has(blocks[k].type) && (blocks[k].indent ?? 0) > (b.indent ?? 0); k++) {
        const c = blocks[k];
        children.push(`${"  ".repeat((c.indent ?? 0) - (b.indent ?? 0) - 1)}- ${c.type === "todo" ? `[${checkMark(c)}] ` : ""}${text(c)}`);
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
    out.push("", "The note links this line to your tab: `session-note mine` shows it and `session-note show` the whole note. Keep where it stands and its next steps short and current with `session-note status`, and mark it ready for me with `session-note check` when it's done.");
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
    const headPad = HEAD_PAD[b.type] ?? 0;
    const rowH = this.rowH.get(b.id) ?? (SIZE[b.type] ?? 14) * 1.5;
    const lineH = Math.max(14, (rowH - headPad - (heading ? 2 : 0)) / lines.length);
    let lineTop = 12 + headPad + li * lineH;
    const hidden = foldedAway(this.blocks);
    for (let k = 0; k < i; k++) if (!hidden.has(k)) lineTop += (this.rowH.get(this.blocks[k].id) ?? 22) + 4;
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
      .child(div().px(8).pt(2).pb(4).text_size(11).text_color(t.dim).child(m.query ? (items[0]?.kind === "new" ? `No match for "${m.query}" · Enter starts a new tab` : `Sessions matching "${m.query}"`) : "Start a new session, or link one"))
      .when(!items.length, (el) => el.child(div().px(8).py(6).text_size(12).text_color(t.dim).child("No tabs or spaces")))
      .children(items.map((it, k) => {
        const on = k === m.sel;
        const icon = it.kind === "more" ? div().w(14).flex_none().text_color(t.dim).child("…")
          : it.kind === "new"
          ? (it.agent?.program?.icon ? this.programIcon(t, it.agent.program, 14) : div().w(14).flex_none().text_color(t.accent).child("+"))
          : it.program ? this.programIcon(t, it.program, 14) : div().w(14).flex_none().flex().justify_center().child(this.statusIcon(t, it.status, 7));
        return h_flex().id(`mention-${k}`).h(28).px(8).gap(8).items_center().rounded(5).cursor_pointer()
          .when(on, (el) => el.bg(t.selected ?? t.hover))
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); this.pickMention(it, cx); })
          .child(icon)
          .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground)
            .when(it.kind === "more", (el) => el.text_color(t.dim))
            .child(it.kind === "new" ? (it.name ? `New tab "${it.name}"` : "New tab") : it.name))
          .when(it.kind === "new", (el) => el.child(div().flex_none().max_w(150).truncate().text_size(11).text_color(t.dim).child(it.agent?.label ?? "")))
          .when(it.kind === "tab" || it.kind === "space", (el) => el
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
    setMark(b, b.checked ? " " : "x");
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
    this.parseBody();
    this.syncFields();
    cx.notify();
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
    this.dates = false;
    this.goTo(at.find((k) => k > here) ?? at[0], cx);
  }

  // Scrolls to a block, unfolding what hides it, and puts the caret there.
  goTo(i, cx) {
    this.reveal(i);
    // Rows folded away aren't drawn, so they don't count.
    this.scroll.scroll_to_item(i - [...foldedAway(this.blocks)].filter((k) => k < i).length);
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

  // The chevron at the right of a row that folds what's under it: a space's tabs, a heading's section.
  foldChevron(t, id, folded, what, toggle) {
    return h_flex().id(id).size(18).flex_none().items_center().justify_center().rounded(4).cursor_pointer()
      .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip(`${folded ? "Show" : "Hide"} ${what}`)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); toggle(cx); })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none());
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
    if (kind === "tag") {
      return div().h(Math.max(16, ctx.line_height - 3)).px(5).flex().items_center().rounded(5)
        .bg(alpha(t.accent, "1a")).border(1).border_color(ctx.selected ? t.accent : alpha(t.accent, "40"))
        .font_family(TEXT_FONT).text_size(size - 1.5).text_color(t.accent)
        .child(ctx.token.label ?? ctx.token.text);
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
    if (b.type === "todo") return box(this.checkbox(t, checkMark(b), 15).id(`check-${b.id}`).cursor_pointer()
      .when(Boolean(b.ready), (el) => el.tooltip("Ready for you to check"))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.toggle(b, cx); }));
    return null;
  }

  blockView(t, b, i, number) {
    if (b.type === "hr") return div().id(b.id).w_full().py(10).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(div().w_full().h(1).bg(t.border));
    const st = this.states.get(b.id);
    const size = SIZE[b.type] ?? 14;
    const heading = /^h\d$/.test(b.type);
    const mono = b.type === "code" || b.type === "raw";
    const color = b.type === "todo" && b.checked ? t.dim : b.type === "quote" ? t.muted : t.foreground;
    const hint = st ? this.hint(b, st) : "";
    const field = st
      ? div().id(`f-${b.id}`).relative().flex_1().min_w(0)
        // Wrapping needs a width: turn it on once the field has one, and again when it changes.
        .on_size_change((size, cx) => {
          if (this.widths.get(b.id) === size.width) return;
          this.widths.set(b.id, size.width);
          st.set_soft_wrap(false);
          st.set_soft_wrap(true);
          cx.notify();
        })
        // Drawn under the field (which is see-through), so clicks still reach it.
        .when(Boolean(hint), (el) => el.child(div().absolute().top(0).left(0).truncate().text_size(size).text_color(t.dim)
          .when(heading, (x) => x.font_semibold()).font_family(mono ? settings().font_family : TEXT_FONT).child(hint)))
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
          const url = urlOf(e.token.text)?.replace(/^~\//, home() + "/");
          // open_url takes only http(s), so file links go to macOS's `open`.
          if (url && !/^https?:/.test(url)) {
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
      .when(heading, (el) => el.pt(HEAD_PAD[b.type]).pb(2))
      .when(b.type === "quote", (el) => el.child(div().w(3).self_stretch().rounded(2).bg(t.input).mr(10).flex_none()))
      .when(b.type === "code", (el) => el.bg(t.raised).p(10).my(4).rounded(6))
      .when(Boolean(mark), (el) => el.child(mark))
      .child(field)
      .when(heading, (el) => el.child(h_flex().h(size * 1.5).flex_none().items_center()
        .child(this.foldChevron(t, `fold-${b.id}`, b.folded, "section", (cx) => this.toggleSection(b, cx)))));
    for (const a of new Set(Object.values(BLOCK_KEYS))) row = row.on_action(`session_note_${a}`, (_e, cx) => this.act(b.id, a, cx));
    return row;
  }

  document(t) {
    const counters = [];
    const hidden = foldedAway(this.blocks);
    const rows = this.blocks.map((b, i) => {
      if (hidden.has(i)) return null;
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
    }).filter(Boolean);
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

  // ---------- the sessions sidebar ----------
  // Every space with its tabs under it, each with its live status and for how long, like the
  // old + Session list. In place of Herdr's Spaces and Agents lists, so it keeps their + button,
  // right-click menu (sheet-side's) and drag to reorder.

  refreshUsage(cx) {
    cx.spawn(async (cx) => {
      let usage = [];
      try {
        const r = await exec("python3", [`${appHome()}/mods/session-notes/usage.py`], { timeout: 5000 });
        if (!r.code) usage = Object.entries(JSON.parse(r.stdout)).filter(([, rows]) => rows.length);
      } catch {} // Optional: no Python or no local usage data.
      this.usage = usage;
      cx.notify();
    });
  }

  // Spaces by the machine they're on, in Herdr's order: this computer first (machine: null).
  byMachine(all) {
    const groups = new Map();
    for (const s of all) {
      const m = s.machine ?? null;
      if (!groups.has(m)) groups.set(m, []);
      groups.get(m).push(s);
    }
    return [...groups].map(([machine, list]) => ({ machine, spaces: list }));
  }

  // The heading over a machine's spaces, with a line above it when it follows another machine's.
  machineHead(t, machine, first) {
    const offline = machine && machines().find((m) => m.name === machine)?.layout === "unavailable";
    return v_flex().id(`sessions-machine-${machine ?? "local"}`).flex_none()
      .when(!first, (el) => el.mt(10).pt(8).border_t_1().border_color(t.border))
      .child(h_flex().h(26).px(8).gap(9).items_center().text_size(12).text_color(t.foreground)
        .child(h_flex().w(15).flex_none().justify_center().child(svg(`mods/workspace-chrome/${machine ? "server" : "monitor"}.svg`).size(14).flex_none().text_color(t.muted)))
        .child(div().flex_1().min_w(0).truncate().font_semibold().child(machine ?? "This computer"))
        .when(Boolean(offline), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("offline"))));
  }

  sessionsView(t) {
    const all = spaces();
    const groups = this.byMachine(all);
    const split = groups.length > 1; // Only one machine: no headings.
    const node = (function find(n) { if (n?.id === "sidebar") return n; for (const c of n?.children ?? []) { const f = find(c); if (f) return f; } return null; })(layout());
    const narrow = typeof node?.size?.px === "number" && node.size.px < 160;
    const fill = (s) => spaceColor(t, s);
    const waiting = all.flatMap((s) => s.tabs.filter((x) => x.status === "blocked").map((x) => ({ s, x })));
    if (narrow) {
      return v_flex().size_full().min_h(0).items_center().pt(6).gap(4)
        .children(groups.flatMap((g, i) => [
          ...(split ? [v_flex().id(`rail-machine-${g.machine ?? "local"}`).w(26).flex_none().items_center().py(4).tooltip(g.machine ?? "This computer")
            .when(i > 0, (el) => el.mt(4).pt(8).border_t_1().border_color(t.border))
            .child(svg(`mods/workspace-chrome/${g.machine ? "server" : "monitor"}.svg`).size(14).flex_none().text_color(t.dim))] : []),
          ...g.spaces.map((s) => h_flex().id(`rail-${s.id}`).size(26).flex_none().items_center().justify_center().rounded(6).cursor_pointer()
            .when(s.active, (el) => el.bg(t.selected ?? t.raised)).hover((x) => x.bg(t.hover)).tooltip(s.name)
            .on_click(() => run("space.select", { id: s.id }))
            .on_mouse_down("right", () => this.spaceMenu(s))
            .child(s.status ? this.statusIcon(t, s.status, 8) : div().size(9).rounded(3).bg(fill(s))))]));
    }
    const mac = window()?.platform === "macos" && !window()?.fullscreen;
    const collapsed = new Set(shared("sessions.collapsed") ?? []);
    const rows = [];
    for (const [i, g] of groups.entries()) {
      if (split) rows.push(this.machineHead(t, g.machine, i === 0));
      for (const s of g.spaces) {
        const shown = s.tabs.filter((tab) => !tab.settled || tab.status === "blocked" || tab.active);
        // A collapsed space still shows the tabs waiting on you.
        const open = collapsed.has(s.id) ? shown.filter((tab) => tab.status === "blocked") : shown;
        rows.push(this.spaceGroup(t, s, [this.spaceRow(t, s, fill(s), shown.length > 0 ? collapsed.has(s.id) : null),
          ...open.map((tab) => this.tabRow(t, s, tab))]));
      }
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => { if (e.pressed_button !== "left" && this.press) { this.press = null; cx.notify(); } })
      .when(mac, (el) => el.child(h_flex().flex_none().px(8).child(h_flex().id("sessions-search").h(28).flex_1().min_w(0).items_center().px(9).gap(8).rounded(7)
        .bg(t.hover).text_color(t.dim).hover((x) => x.bg(t.selected ?? t.raised).text_color(t.foreground)).cursor_pointer()
        .on_click(() => run("app.palette"))
        .child(image("frame/welcome/herdr.png").size(16).rounded(4).flex_none())
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).child("Search or run")))))
      .child(this.todosRow(t))
      .child(h_flex().h(30).flex_none().mt(1).mx(8).px(8).gap(6).items_center().text_size(11.5).font_medium().text_color(t.dim)
        .child(div().flex_1().child("Spaces"))
        .when(waiting.length > 0, (el) => el.child(div().id("sessions-waiting").h(18).px(6).flex_none().flex().items_center().rounded(9).cursor_pointer()
          .bg(alpha(t.blocked, "26")).text_color(t.blocked).font_weight(600)
          .hover((x) => x.bg(alpha(t.blocked, "40")))
          .on_click(() => this.nextBlockedTab(waiting))
          .child(`${waiting.length} need${waiting.length === 1 ? "s" : ""} you`)))
        .child(h_flex().id("sessions-new-space").size(26).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
          .text_color(t.dim).hover((x) => x.bg(t.hover).text_color(t.foreground)).tooltip("New space")
          .on_click(() => run("space.new"))
          .child(svg("mods/workspace-chrome/plus.svg").size(15).flex_none())))
      .child(v_flex().id("sessions-list").flex_1().min_h(0).px(8).pb(8).gap(1)
        .overflow_y_scrollbar().track_scroll(this.sideScroll)
        .on_mouse_up("left", (_e, cx) => { this.press = null; cx.notify(); })
        .children(rows)
        .child(this.dropEnd(t, groups.at(-1)?.machine ?? null)))
      .when(this.usage.length > 0, (el) => el.child(v_flex().flex_none().mx(14).pb(10).gap(4).text_size(11.5).text_color(t.dim)
        .child(div().h(1).bg(t.border).mb(4))
        .children(this.usage.map(([provider, rows]) => v_flex().gap(3)
          .child(div().font_medium().child(`${provider} usage`))
          .children(rows.map(({ label, used, reset }) =>
            h_flex().id(`usage-${provider}-${label}`).items_center().gap(6).tooltip(`Resets ${reset} local time`)
              .child(div().flex_1().min_w(0).truncate().child(label))
              .child(div().font_medium().text_color(used >= 90 ? t.blocked : t.foreground).child(`${used}% used`))))))));
  }

  // The blank space under the last space: dropping a dragged space there moves it to the end.
  // Spaces stay on their machine, so only one from the last machine can go there.
  dropEnd(t, machine) {
    const p = this.press;
    const fits = (p) => p && !p.tab && p.over === "end" && (p.machine ?? null) === machine;
    return div().id("sessions-drop-end").relative().flex_1().min_h(24)
      .when(fits(p), (el) => el.child(div().absolute().top(0).left(0).right(0).h(2).bg(t.accent)))
      .on_mouse_move((_e, cx) => { if (this.press && this.press.over !== "end") { this.press.over = "end"; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => {
        const p = this.press;
        this.press = null;
        if (fits(p)) run("space.move", { id: p.id, index: spaces().length });
        cx.notify();
      });
  }

  // A space's row and its tabs, as one block to drag: the drop line goes above or below all of it.
  spaceGroup(t, s, rows) {
    const p = this.press;
    const movingSpace = p && !p.tab;
    const over = p && p.over === s.id && p.id !== s.id;
    const sameMachine = (p?.machine ?? null) === (s.machine ?? null);
    const from = movingSpace ? spaces().findIndex((x) => x.id === p.id) : -1;
    return v_flex().id(`sessions-group-${s.id}`).relative().gap(1)
      .when(movingSpace && p.id === s.id && p.over !== s.id, (el) => el.opacity(0.5))
      .when(over && p.tab && sameMachine, (el) => el.rounded(6).bg(alpha(t.accent, "30")))
      .when(over && movingSpace && sameMachine, (el) => el.child(div().absolute().left(0).right(0).h(2).bg(t.accent)
        .when(from < s.index - 1, (x) => x.bottom(0)).when(from > s.index - 1, (x) => x.top(0))))
      .on_mouse_move((_e, cx) => { if (this.press && this.press.over !== s.id) { this.press.over = s.id; cx.notify(); } })
      .on_mouse_up("left", (_e, cx) => {
        const p = this.press;
        this.press = null;
        if (p?.tab) {
          if (p.id !== s.id && p.over === s.id) this.moveTab(p, s, cx);
        } else if (p && p.id !== s.id && p.over === s.id) {
          if ((p.machine ?? null) === (s.machine ?? null)) run("space.move", { id: p.id, index: s.index });
        } else if (p?.id === s.id) run("space.select", { id: s.id });
        cx.notify();
      })
      .children(rows);
  }

  moveTab(p, target, cx) {
    if (p.machine !== target.machine) {
      notify({ title: "Can't move tab", body: "Choose a space on the same machine.", level: "warning" });
      return;
    }
    cx.spawn(async (cx) => {
      try {
        const script = `${appHome()}/mods/session-notes/move_tab.py`;
        const r = await exec("python3", [script, p.id, target.id, p.tab, p.machine ?? ""]);
        if (r.code !== 0) throw new Error(r.stderr.trim() || "Try dragging again.");
        if (shared("sessions.collapsed")?.includes(target.id)) this.toggleFold(target.id);
        cx.notify();
      } catch (e) {
        notify({ title: "Tab move issue", body: String(e.message ?? e), level: "warning" });
      }
    });
  }

  // folded: true/false for a space with tabs to fold away (its chevron), null for one without.
  spaceRow(t, s, color, folded) {
    return h_flex().id(`sessions-space-${s.id}`).h(30).px(8).gap(9).items_center().rounded(6).cursor_pointer()
      .when(s.active, (el) => el.bg(t.selected ?? t.raised))
      .when(!s.active, (el) => el.hover((x) => x.bg(t.hover)))
      .on_mouse_down("left", () => { this.press = { id: s.id, over: s.id, machine: s.machine }; })
      .on_mouse_move((_e, cx) => {
        if (this.press?.overTab) { this.press.overTab = null; cx.notify(); }
      })
      .on_mouse_down("right", () => this.spaceMenu(s))
      .child(h_flex().w(15).flex_none().items_center().justify_center().child(div().size(9).rounded(3).bg(color)))
      .child(div().flex_initial().min_w(0).truncate().font_semibold().text_color(s.active ? t.foreground : t.muted).child(s.name))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(s.branch ?? ""))
      .when(folded !== null, (el) => el.child(this.foldChevron(t, `sessions-fold-${s.id}`, folded, "tabs", (cx) => { this.toggleFold(s.id); cx.notify(); })));
  }

  toggleFold(id) {
    const list = shared("sessions.collapsed") ?? [];
    setShared("sessions.collapsed", list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  }

  // tab.move takes the final one-based position, including tabs hidden in the sidebar.
  tabDrop(s, tab) {
    const p = this.press;
    if (!p?.tab || p.id !== s.id || p.tab === tab.id) return null;
    const from = s.tabs.findIndex((x) => x.id === p.tab);
    const to = s.tabs.findIndex((x) => x.id === tab.id);
    return from < 0 || to < 0 ? null : { index: to + 1, below: from < to };
  }

  tabRow(t, s, tab) {
    const a = agents().filter((x) => x.tab === tab.id).sort((x, y) => (y.status === "working") - (x.status === "working"))[0];
    const since = (a?.status === tab.status && a?.since) || (tab.status === "working" && tab.working_since) || null;
    const on = s.active && tab.active;
    const blocked = tab.status === "blocked";
    const p = this.press;
    const drop = p?.over === s.id && p.overTab === tab.id && this.tabDrop(s, tab);
    return h_flex().id(`sessions-tab-${tab.id}`).relative().h(28).pl(32).pr(8).gap(8).items_center().rounded(6).cursor_pointer()
      .when(on, (el) => el.bg(t.hover))
      .when(!on, (el) => el.hover((x) => x.bg(t.hover)))
      .when(blocked && !on, (el) => el.bg(alpha(t.blocked, "14")))
      .when(p?.tab === tab.id && (p.over !== s.id || (p.overTab && p.overTab !== tab.id)), (el) => el.opacity(0.5))
      .when(Boolean(drop), (el) => el.child(div().absolute().left(24).right(0).h(2).bg(t.accent)
        .when(drop.below, (x) => x.bottom(0)).when(!drop.below, (x) => x.top(0))))
      .on_mouse_down("left", () => { this.press = { id: s.id, over: s.id, tab: tab.id, machine: s.machine }; })
      .on_mouse_move((_e, cx) => {
        const p = this.press;
        if (p?.tab && p.id === s.id && p.overTab !== tab.id) { p.overTab = tab.id; cx.notify(); }
      })
      .on_mouse_up("left", (_e, cx) => {
        const target = this.tabDrop(s, tab);
        if (!target) return; // The group handles moves between spaces.
        const id = this.press.tab;
        this.press = null;
        run("tab.move", { id, index: target.index });
        cx.notify();
      })
      .on_click(() => open("tab", tab.id))
      .child(this.heatBar(t, tab.changed_at))
      .child(a ? this.programIcon(t, a.program, 14) : svg("mods/workspace-chrome/terminal.svg").size(14).flex_none().text_color(t.dim))
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(on ? t.foreground : t.muted).child(tabLabel(tab)))
      .when(Boolean(since), (el) => el.child(div().flex_none().text_size(11).text_color(blocked ? t.blocked : t.dim).child(ago(since))))
      .when(Boolean(tab.status), (el) => el.child(this.statusIcon(t, tab.status, 7)));
  }

  // How recently a row last changed: a bar on its left edge, so the sessions with the latest
  // updates stand out. Red when it just changed, yellow by about 15 minutes, then fading to gray
  // and gone at HEAT_MS. Heat falls on a log scale (each doubling of age cools it the same),
  // so the last few minutes stand apart and an hour-old change still shows.
  // (The sidebar re-renders every 30s, which cools it.)
  heatBar(t, at) {
    const age = at ? Math.max(60000, Date.now() - at) : Infinity;
    if (age >= HEAT_MS) return div().absolute();
    const heat = 1 - Math.log(age / 60000) / Math.log(HEAT_MS / 60000);
    const color = heat > 0.5 ? mix(t.ansi3, t.ansi1, (heat - 0.5) * 2) : mix(t.dim, t.ansi3, heat * 2);
    return div().absolute().left(14).top(7).bottom(7).w(3).rounded(2).bg(color).opacity(0.4 + 0.6 * heat);
  }

  // Herdr's own right-click menu for a space (rename, color, close…), from the sheet-side mod.
  spaceMenu(s) {
    openOverlay({ mod: "sheet-side", kind: "popup", width: 216, height: 260, props: { menu: "space", space: s.id } });
  }

  // The header's "N need you": the next tab waiting on you, after the one you're on.
  nextBlockedTab(waiting) {
    const f = focused();
    const i = waiting.findIndex((w) => w.x.id === f?.tab);
    const next = waiting[(i + 1) % waiting.length];
    if (next) open("tab", next.x.id);
  }

  // The note's date in the header: a click lists the space's other notes.
  dateButton(t, name, older) {
    return h_flex().id("notes-dates").h(24).px(6).ml(-6).gap(4).flex_none().max_w_1_2().items_center().rounded(6).cursor_pointer()
      .font_medium().when(this.dates, (el) => el.bg(t.raised))
      .hover((x) => x.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => { cx.stop_propagation(); this.dates = !this.dates; cx.notify(); })
      .child(div().min_w(0).truncate().child(name))
      .when(older, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child("older")))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none().text_color(t.dim));
  }

  // ---------- every space's open to-dos ----------

  // Each new note copies #keep lines. Only the newest copy counts in the dialog and sidebar.
  currentTasks(note) {
    return note.path === this.index.get(note.space) ? note.tasks : note.tasks.filter((x) => !x.keep);
  }

  // What to do next, by space: each space's open to-dos, what waits on you first, then what's not
  // started, where an agent stopped, and what's running. A nested one shows on its own only when it's
  // ready to check or has its own session; otherwise the to-do it's part of stands for it.
  todosBySpace() {
    const ORDER = ["needs", "start", "stopped", "running"];
    const sessions = (md) => [...md.matchAll(LINK)].filter((m) => m[3] !== "space").map((m) => ({ kind: m[3], id: m[4], r: resolve(m[3], m[4]) }));
    const groups = spaces().map((space) => {
      const rows = [], shown = new Set();
      for (const note of this.bySpace.get(space.id) ?? []) for (const x of this.currentTasks(note)) {
        const own = sessions(x.text), all = [...own, ...x.under.flatMap(sessions)];
        if (x.within && !x.ready && !own.length) continue;
        const has = (list, status) => list.find((s) => s.r?.status === status);
        const lead = has(own, "blocked") ?? has(all, "working") ?? own.find((s) => s.r) ?? own[0] ?? all[0] ?? null;
        const state = x.ready || has(own, "blocked") ? "needs" : has(all, "working") ? "running" : all.length ? "stopped" : "start";
        for (const s of own) shown.add(s.id);
        rows.push({ ...x, state, space, note, lead });
      }
      // Ones you closed here stay, ticked, until the dialog closes.
      for (const [key, x] of this.acted) if (x.space.id === space.id && !rows.some((r) => (r.task ?? r.text) === key)) rows.push(x);
      // Sessions waiting on you that no open to-do links.
      for (const tab of space.tabs) {
        if (tab.status === "blocked" && !shown.has(tab.id)) rows.push({ text: tabLabel(tab), state: "needs", space, lead: { kind: "tab", id: tab.id, r: resolve("tab", tab.id) } });
      }
      rows.sort((a, b) => ORDER.indexOf(a.state) - ORDER.indexOf(b.state));
      return { space, rows, needs: rows.filter((x) => x.state === "needs" && !x.mark).length };
    });
    // Spaces with something for you come first, otherwise in the sidebar's order.
    return groups.filter((g) => g.rows.length).sort((a, b) => (b.rows[0].state === "needs") - (a.rows[0].state === "needs"));
  }

  // Opens a to-do where it is: its space, then its line. The tab bar and the notes panel each read
  // the request: the first shows the panel, the second goes to the line.
  openTask(x) {
    closeOverlay(props().overlay);
    if (!x.note) return open(x.lead.kind, x.lead.id);
    setShared("notes.jump", { at: Date.now(), space: x.space.id, path: x.note.path, task: x.task, text: x.text });
    run("space.select", { id: x.space.id });
  }

  // Changes a to-do in its note's file: `change` gets the note's blocks and the to-do's index.
  editTask(x, change, cx, after) {
    const edit = async () => {
      const text = await readTextFile(x.note.path);
      const { front, body } = splitFront(text);
      const blocks = parse(body);
      const i = blocks.findIndex((b) => b.type === "todo" && (x.task ? b.task === x.task : b.text === x.text));
      if (i < 0) throw new Error("It isn't in its note any more.");
      change(blocks, i);
      await writeTextFile(x.note.path, front + serialize(blocks), text);
    };
    cx.spawn(async (cx) => {
      // Someone else's edit in between fails the write: read it again, once.
      try { await edit().catch(edit); after?.(); await this.scan(); }
      catch (e) { notify({ title: "Couldn't change the to-do", body: String(e?.message ?? e), level: "error" }); }
      cx.notify();
    });
  }

  markTask(x, mark, cx) {
    const key = x.task ?? x.text;
    this.editTask(x, (blocks, i) => setMark(blocks[i], mark), cx,
      () => { if (mark === "x" || mark === "-") this.acted.set(key, { ...x, mark }); else this.acted.delete(key); });
  }

  tickStep(x, step, cx) {
    this.editTask(x, (blocks, i) => {
      const b = blocks.slice(i + 1, itemEnd(blocks, i)).find((b) => isStep(b) && b.text === step.line);
      if (b) setMark(b, step.done ? " " : "x");
    }, cx);
  }

  // Asks a stopped session to go on with a to-do, from its open next steps.
  continueTask(x, words, cx) {
    const steps = x.steps.filter((s) => !s.done).map((s) => `- ${plainText(s.text)}`);
    const msg = [`Continue with this to-do from my session note: "${words(x.text)}".`,
      ...(steps.length ? ["Next:", ...steps] : []),
      "If a step is mine to do, or it's no longer needed, tell me instead. Update its status when you stop."].join("\n");
    this.sendTo(x.lead.r, msg, words(x.text), cx);
  }

  // In the notes panel: takes a request to go to a to-do, once its space is the one shown.
  takeJump(space, cx) {
    const j = shared("notes.jump");
    if (!j || j.at === this.jumped || Date.now() - j.at > 10000 || j.space !== space?.id) return;
    this.jumped = j.at;
    this.jump = j;
    // A note still loading goes there when it has loaded (see switchTo).
    if (space.id !== this.spaceId || this.loading) this.chosen.set(space.id, j.path);
    else cx.spawn(async (cx) => this.openNote(j.path, cx));
  }

  land(cx) {
    const j = this.jump;
    if (j?.path !== this.path) return;
    this.jump = null;
    if (j.path === this.index.get(this.spaceId)) this.chosen.delete(this.spaceId);
    const i = this.blocks.findIndex((b) => b.type === "todo" && (j.task ? b.task === j.task : b.text === j.text));
    if (i >= 0) this.goTo(i, cx);
  }

  // ---------- the recap ----------

  // What changed in every space's to-dos over a range of days: "today", "last" (the last day before
  // today when any changed) or "week". `.daily` keeps each note as it was before its first edit of a day, so
  // a note's first copy in the range is where it started, and its first one after it (or the file
  // now) is where it ended.
  async loadRecap(range) {
    const copies = await Promise.all(this.notes.map(async (note) => {
      const dir = `${ROOT()}/.daily${note.path.slice(ROOT().length)}`;
      const names = await fs.readdir(dir).catch(() => []);
      return { note, dir, days: names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).map((n) => n.slice(0, 10)).sort() };
    }));
    const now = today();
    const week = new Date();
    week.setDate(week.getDate() - 6);
    const read = async (path) => allTasks(parse(splitFront((await readTextFile(path).catch(() => "")).replace(/^<!--herdr-modified:\d+-->\n/, "")).body));
    const changed = async (from, to) => {
      const bySpace = new Map();
      await Promise.all(copies.map(async ({ note, dir, days }) => {
        const start = days.find((d) => d >= from && d <= to), end = days.find((d) => d > to);
        if (!start || !note.space) return;
        const [before, after] = await Promise.all([read(`${dir}/${start}.md`), read(end ? `${dir}/${end}.md` : note.path)]);
        if (!bySpace.has(note.space)) bySpace.set(note.space, { before: [], after: [] });
        const s = bySpace.get(note.space);
        s.before.push(...before);
        s.after.push(...after.map((x) => ({ ...x, note })));
      }));
      const groups = [];
      for (const [id, { before, after }] of bySpace) {
        const space = spaces().find((s) => s.id === id) ?? null;
        const name = space?.name ?? after[0]?.note.path.split("/").pop().replace(/(-\d{4}-\d{2}-\d{2}(-\d+)?)?\.md$/, "");
        const c = taskChanges(before, after);
        if (c.finished.length + c.updated.length + c.added.length) groups.push({ id, space, name, ...c, stalled: [] });
      }
      return groups;
    };
    let { last } = this.recap ?? {}, groups = [];
    if (range === "last") {
      last = null;
      for (const day of [...new Set(copies.flatMap((c) => c.days))].filter((d) => d < now).sort().reverse()) {
        groups = await changed(day, day);
        if (groups.length) { last = day; break; }
      }
    } else groups = await changed(range === "today" ? now : ymd(week), now);
    // Over a week, also the open to-dos that nothing happened to.
    if (range === "week") for (const space of spaces()) {
      const g = groups.find((x) => x.id === space.id);
      const moved = new Set(g ? [...g.updated, ...g.added].flatMap((x) => [x.task, x.text]) : []);
      const stalled = (this.bySpace.get(space.id) ?? []).flatMap((note) => note.tasks.filter((x) => !x.within && !x.keep && !moved.has(x.task) && !moved.has(x.text)).map((x) => ({ ...x, note })));
      if (!stalled.length) continue;
      if (g) g.stalled = stalled;
      else groups.push({ id: space.id, space, name: space.name, finished: [], updated: [], added: [], stalled });
    }
    const order = spaces().map((s) => s.id);
    groups.sort((a, b) => (order.indexOf(a.id) + 1 || 999) - (order.indexOf(b.id) + 1 || 999));
    // Another range may have been picked while this one was read.
    if (!this.recap || this.recap.range === range) this.recap = { range, last, groups };
  }

  showRecap(range, cx) {
    this.recap = { ...this.recap, range, groups: null };
    cx.spawn(async (cx) => {
      try { await this.loadRecap(range); }
      catch (e) { this.recap = null; notify({ title: "Couldn't read the recap", body: String(e?.message ?? e), level: "error" }); }
      cx.notify();
    });
    cx.notify();
  }

  recapView(t) {
    const { groups } = this.recap;
    const line = (text) => div().px(10).py(14).text_size(12.5).text_color(t.muted).child(text);
    if (!groups) return [line("Loading…")];
    if (!groups.length) return [line("No to-dos changed.")];
    const KINDS = [["finished", "Finished"], ["updated", "Worked on"], ["added", "Added"], ["stalled", "Hasn't moved"]];
    const count = (k) => groups.reduce((n, g) => n + g[k].length, 0);
    const row = (g, kind, x, k) => {
      const about = [x.box === "-" && "Dropped", x.ready && "Ready to check", x.parent && `Part of ${taskWords(x.parent)}`].filter(Boolean).join(" · ");
      return h_flex().id(`recap-${g.id}-${kind}-${k}`).px(10).py(5).gap(9).items_start().rounded(6)
        .when(Boolean(g.space), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.openTask({ ...x, space: g.space })))
        .child(div().pt(3).w(14).flex_none().child(this.checkbox(t, x.box, 14)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().w_full().text_size(13.5).text_color(kind === "stalled" ? t.muted : t.foreground).child(taskWords(x.text) || "Untitled"))
          .when(Boolean(x.status), (el) => el.child(div().w_full().text_size(12).text_color(t.muted).child(plainText(x.status))))
          .when(Boolean(about), (el) => el.child(div().w_full().truncate().text_size(11.5).text_color(t.dim).child(about))));
    };
    return [
      line(KINDS.filter(([k]) => count(k)).map(([k, name]) => `${count(k)} ${k === "stalled" ? "not moved" : name.toLowerCase()}`).join(" · ")),
      ...groups.flatMap((g) => [
        h_flex().px(10).pt(10).pb(2).gap(8).items_center()
          .child(div().size(10).flex_none().rounded(3).bg(g.space ? spaceColor(t, g.space) : t.dim))
          .child(div().flex_none().text_size(14).font_semibold().child(g.name))
          .when(!g.space, (el) => el.child(div().text_size(11.5).text_color(t.dim).child("closed"))),
        ...KINDS.filter(([k]) => g[k].length).flatMap(([k, name]) => [
          div().px(10).pt(6).pb(2).text_size(11.5).font_medium().text_color(t.dim).child(name),
          ...g[k].map((x, n) => row(g, k, x, n)),
        ]),
      ]),
    ];
  }

  todosView(t) {
    const groups = this.recap ? [] : this.todosBySpace(), words = taskWords;
    const row = (x, k) => {
      const l = x.lead, stopped = x.state === "stopped" && !x.mark;
      const action = (name, tip, act, strong) => div().id(`todo-${name}-${x.space.id}-${k}`).px(5).py(1).rounded(4).cursor_pointer()
        .text_color(strong ? t.foreground : t.dim).hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(tip)
        .on_click((_e, cx) => { cx.stop_propagation(); act(cx); }).child(name);
      const about = [stopped && this.stale?.has(l?.id) && "Status may be out of date", x.parent && `Part of ${words(x.parent)}`, x.under?.length ? `${x.done} of ${x.under.length} done` : ""].filter(Boolean).join(" · ");
      return h_flex().id(`todo-${x.space.id}-${k}`).px(10).py(7).gap(9).items_start().rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.openTask(x))
        .child(!x.note ? div().pt(6).w(14).flex_none().child(this.statusIcon(t, "blocked", 8))
          : div().id(`todo-box-${x.space.id}-${k}`).pt(3).w(14).flex_none().tooltip(x.mark ? "Reopen" : "Tick off")
            .on_click((_e, cx) => { cx.stop_propagation(); this.markTask(x, x.mark ? (x.ready ? "?" : " ") : "x", cx); })
            .child(this.checkbox(t, x.mark ?? (x.ready ? "?" : " "), 14)))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().w_full().text_size(13.5).text_color(x.mark ? t.dim : t.foreground).child(words(x.text) || "Untitled"))
          .when(!x.mark && !x.steps?.length && Boolean(x.status), (el) => el.child(div().w_full().text_size(12).text_color(t.muted).child(plainText(x.status))))
          .children(x.mark ? [] : (x.steps ?? []).map((s, n) => h_flex().id(`todo-step-${x.space.id}-${k}-${n}`).w_full().gap(6).items_start().text_size(12).text_color(s.done ? t.dim : t.muted)
            .when(s.box, (el) => el.child(div().id(`todo-step-box-${x.space.id}-${k}-${n}`).pt(2).flex_none().tooltip(s.done ? "Reopen this step" : "This step is done")
              .on_click((_e, cx) => { cx.stop_propagation(); this.tickStep(x, s, cx); })
              .child(this.checkbox(t, s.done ? "x" : " ", 12))))
            .child(div().flex_1().min_w(0).child(`Next: ${plainText(s.text)}`))))
          .when(Boolean(about), (el) => el.child(div().w_full().truncate().text_size(11.5).text_color(t.dim).child(about))))
        .child(v_flex().flex_none().pt(2).gap(2).items_end().text_size(11.5).text_color(t.dim).child(h_flex().gap(6).items_center()
          .when(Boolean(x.mark), (el) => el.child(x.mark === "-" ? "dropped" : "done"))
          .when(Boolean(x.ready) && !x.mark, (el) => el.child(div().text_color(t.accent).font_medium().child("ready to check")))
          .when(!l && !x.ready && !x.mark, (el) => el.child("not started"))
          .when(Boolean(l), (el) => el.child(h_flex().id(`todo-tab-${x.space.id}-${k}`).gap(5).px(5).py(1).items_center().rounded(4)
            .hover((s) => s.bg(t.raised).text_color(t.foreground)).tooltip(l.r ? "Open the session" : "Closed: go to the to-do to resume it")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              // Resuming a closed one takes longer than this dialog lives: its chip in the note does that.
              if (!l.r) return this.openTask(x);
              closeOverlay(props().overlay);
              open(l.kind, l.id);
            })
            .child(this.statusIcon(t, l.r?.status ?? null, 6))
            .child(div().when(l.r?.status === "blocked", (el) => el.text_color(t.blocked)).child(chipStatus(l.r) || "open")))))
          .when(Boolean(x.note), (el) => el.child(h_flex().gap(2)
            .when(stopped && Boolean(l?.r?.agent?.address), (el) => el.child(action("Continue", "Ask the session to go on with this", (cx) => this.continueTask(x, words, cx), true)))
            .when(Boolean(x.ready) && !x.mark, (el) => el.child(action("Reopen", "Not done yet", (cx) => this.markTask(x, " ", cx))))
            .when(!x.mark, (el) => el.child(action("Drop", "Close it without doing it", (cx) => this.markTask(x, "-", cx))))
            .when(Boolean(x.mark), (el) => el.child(action("Undo", "Put it back", (cx) => this.markTask(x, x.ready ? "?" : " ", cx)))))));
    };
    return v_flex().id("notes-todos").size_full().min_h(0).text_color(t.foreground)
      .child(h_flex().flex_none().h(44).px(20).items_center().gap(4).border_b(1).border_color(t.border)
        .child(this.button(t, "todos-open", "To-dos", (cx) => { this.recap = null; cx.notify(); }, !this.recap))
        .child(this.button(t, "todos-recap", "Recap", (cx) => { if (!this.recap) this.showRecap("today", cx); }, Boolean(this.recap)))
        .child(div().flex_1())
        .children(!this.recap ? [] : [["today", "Today"], ["last", this.recap.last ? dayLabel(this.recap.last) : "Last active day"], ["week", "Last 7 days"]]
          .map(([range, label]) => this.button(t, `recap-${range}`, label, (cx) => this.showRecap(range, cx), this.recap.range === range))))
      .child(v_flex().id("notes-todos-list").flex_1().min_h(0).overflow_y_scrollbar().px(10).pt(6).pb(20).gap(1)
        .when(Boolean(this.recap), (el) => el.children(this.recapView(t)))
        .when(!this.recap && !groups.length, (el) => el.child(div().p(10).text_size(12.5).text_color(t.muted).child(this.loading ? "Loading…" : "No open to-dos in any space.")))
        .children(groups.flatMap(({ space, rows, needs }) => [
          h_flex().px(10).pt(14).pb(4).gap(8).items_center()
            .child(div().size(10).flex_none().rounded(3).bg(spaceColor(t, space)))
            .child(div().flex_none().text_size(14).font_semibold().child(space.name))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(space.branch ?? ""))
            .when(needs > 0, (el) => el.child(div().flex_none().text_size(11.5).font_medium().text_color(t.blocked).child(`${needs} need${needs === 1 ? "s" : ""} you`))),
          ...rows.map(row),
        ])));
  }

  // The sidebar's way into the to-dos dialog, with how many are ready for you to check.
  todosRow(t) {
    const ready = spaces().flatMap((s) => this.bySpace.get(s.id) ?? []).flatMap((n) => this.currentTasks(n)).filter((x) => x.ready).length;
    return h_flex().id("sessions-todos").h(28).flex_none().mt(4).mx(8).px(9).gap(8).items_center().rounded(7).cursor_pointer()
      .text_size(12.5).text_color(t.muted).hover((x) => x.bg(t.hover).text_color(t.foreground))
      .on_click(() => openTodos())
      .child(svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none())
      .child(div().flex_1().child("To-dos"))
      .when(ready > 0, (el) => el.child(div().flex_none().text_size(11.5).font_medium().text_color(t.accent).child(`${ready} to check`)));
  }

  // The space's notes, newest first: the date, how many to-dos are still open and its first line.
  datesView(t, space) {
    const list = this.bySpace.get(space.id) ?? [];
    const rows = list.map((n) => {
      const on = n.path === this.path;
      return v_flex().id(`date-${n.path}`).px(10).py(6).gap(1).rounded(6).cursor_pointer()
        .when(on, (el) => el.bg(t.raised))
        .hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => this.openNote(n.path, cx))
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().min_w(0).truncate().text_size(13).text_color(t.foreground).child(noteLabel(n) === "Today" ? `Today · ${dayLabel(n.date)}` : noteLabel(n)))
          .when(!n.dated, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child("undated")))
          .child(div().flex_none().text_size(11).text_color(n.open ? t.muted : t.dim).child(n.open ? `${n.open} open` : "all done")))
        .when(Boolean(n.first), (el) => el.child(div().w_full().truncate().text_size(11.5).text_color(t.dim).child(n.first)));
    });
    return v_flex().id("notes-date-list").flex_1().min_h(0).overflow_y_scrollbar().p(6).gap(1)
      .child(div().px(10).pt(4).pb(6).text_size(11).text_color(t.dim).child(`${space.name}'s notes`))
      .children(rows)
      .child(div().h(1).mx(6).my(4).bg(t.border))
      .child(h_flex().gap(4).items_center()
        .child(h_flex().id("notes-new-today").flex_1().h(28).px(10).items_center().rounded(6).cursor_pointer().text_size(12.5).text_color(t.muted)
          .hover((x) => x.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.create(space, cx))
          .child(list.some((n) => n.dated && n.date === today()) ? "Another note for today" : "New note for today"))
        .when(list[0]?.open > 0, (el) => el.child(this.moveCheck(t, "notes-move-today", list[0].open))));
  }

  // By + Note: whether the new note takes the last one's open to-dos. The choice is remembered.
  moveCheck(t, id, count) {
    return h_flex().id(id).h(24).px(4).gap(6).flex_none().items_center().cursor_pointer().text_size(11.5).text_color(t.muted)
      .hover((x) => x.text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.moveTodos = !this.moveTodos;
        localStorage.setItem("moveTodos", String(this.moveTodos));
        cx.notify();
      })
      .child(this.checkbox(t, this.moveTodos ? "x" : " ", 13))
      .child(`Move ${count} to-do${count === 1 ? "" : "s"}`);
  }

  // mark: as in checkMark.
  checkbox(t, mark, size) {
    return div().size(size).flex_none().rounded(4).flex().items_center().justify_center()
      .border(1.5).border_color(mark === "x" || mark === "?" ? t.accent : t.input)
      .when(mark === "?" || mark === "-", (el) => el.child(div().text_size(size - 4).font_bold().text_color(mark === "?" ? t.accent : t.dim).child(mark === "?" ? "?" : "–")))
      .when(mark === "x", (el) => el.bg(t.accent)
        .child(div().text_size(size - 4).font_bold().text_color(t.accent_foreground).child("✓")));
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
    if (this.part === "sessions") return this.sessionsView(t);
    if (this.part === "todos") return this.todosView(t);
    const space = spaces().find((s) => s.active) ?? null;
    this.takeJump(space, cx);
    if ((space?.id ?? null) !== this.spaceId) this.switchTo(space, cx);
    const note = this.path ? this.noteAt(this.path) : null;
    const name = this.path ? noteLabel(note) : "Notes";
    const mine = space ? this.bySpace.get(space.id) ?? [] : [];
    const older = Boolean(this.path) && mine.length > 0 && mine[0].path !== this.path;
    const hasToday = mine.some((n) => n.dated && n.date === today());
    const state = this.conflict != null ? "" : this.dirty ? (this.saveError ? "Unsaved" : "Saving…") : "";
    const waiting = this.path ? this.waiting() : { count: 0, at: [] };

    // Bare (the 0.1.19 layout's panel, like Files and Changes there): no frame of its own, a
    // single 32px header line with the folder beside the name.
    const bare = props()?.bare === true;
    const folder = this.path ? tidyHome(this.path).replace(/\/[^/]*$/, "") : "";
    const header = h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(6).items_center()
      .when(!bare, (el) => el.border_b(1).border_color(t.border))
      .when(bare, (el) => el.text_size(12.5)
        .child(this.dateButton(t, name, older))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(folder)))
      .when(!bare, (el) => el.child(v_flex().flex_1().min_w(0).overflow_hidden()
        .child(h_flex().w_full().child(this.dateButton(t, name, older)))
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
        .when(older && !this.source, (el) => el.child(this.button(t, "notes-newest", mine[0].dated && mine[0].date === today() ? "Today" : "Newest", (cx) => this.openNote(mine[0].path, cx))))
        .when(!hasToday && !this.source && Boolean(space), (el) => el
          .when(mine[0]?.open > 0 && !this.dates, (el) => el.child(this.moveCheck(t, "notes-move", mine[0].open)))
          .child(this.button(t, "notes-new", "+ Note", (cx) => this.create(space, cx))))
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
      : this.dates && space ? this.datesView(t, space)
      : !this.path ? this.emptyView(t, space)
      : this.source ? div().flex_1().min_h(0).p(8).child(Editor.new(this.source).font_family(font.font_family).text_size(13).size_full())
      : this.document(t);

    return v_flex().id("session-notes").key_context("SessionNotes").size_full().min_h(0).overflow_hidden()
      .when(!bare, (el) => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .text_color(t.foreground).text_size(14)
      .on_action("session_notes_escape", (_e, cx) => {
        if (this.dates) { this.dates = false; cx.notify(); }
        else if (this.source) this.doneSource(cx);
        else if (this.focusId) this.act(this.focusId, "escape", cx);
      })
      .child(header)
      .when(Boolean(this.dirty && this.saveError), (el) => el.child(h_flex().px(14).py(8).gap(8)
        .child(div().flex_1().text_size(11.5).text_color(t.blocked).child(this.saveError))
        .child(this.button(t, "notes-retry", "Retry", (cx) => this.save(cx)))))
      .when(Boolean(conflictBar), (el) => el.child(conflictBar))
      .child(body);
  }

  async close(cx) {
    if (this.part) return;
    this.watch?.cancel();
    if (this.dirty && this.path && this.conflict == null) await writeTextFile(this.path, this.front + this.body, this.disk).catch(() => null);
  }
}
