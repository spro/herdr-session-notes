// Markdown <-> a flat list of Notion-style blocks. One block per heading, paragraph,
// list item, quote, code fence or rule; anything else (tables, html) is
// kept verbatim as a `raw` block. Serializing normalizes spacing, nothing more.

export const LIST = new Set(["ul", "ol", "todo"]);
export const TEXT = new Set(["p", "h1", "h2", "h3", "ul", "ol", "todo", "quote", "code"]);

let next = 0;
export const block = (type, text = "", extra = {}) => ({ id: `b${++next}`, type, text, indent: 0, ...extra });

export const MAX_INDENT = 8;
const indentOf = (s) => Math.min(MAX_INDENT, Math.floor(s.replace(/\t/g, "  ").length / 2));

export function parse(body) {
  const lines = (body ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) continue;
    if ((m = /^\s*(`{3,}|~{3,})(.*)$/.exec(line))) {
      const body = [];
      const close = new RegExp(`^\\s*${m[1][0]}{${m[1].length},}\\s*$`);
      for (i++; i < lines.length && !close.test(lines[i]); i++) body.push(lines[i]);
      out.push(block("code", body.join("\n"), { lang: m[2].trim() }));
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { out.push(block(`h${Math.min(3, m[1].length)}`, m[2].replace(/\s+#+\s*$/, "").trimEnd())); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(block("hr")); continue; }
    let item = null;
    if ((m = /^(\s*)[-*+]\s+\[([ xX?-])\]\s?(.*)$/.exec(line))) item = setMark(block("todo", m[3], { indent: indentOf(m[1]) }), m[2].toLowerCase());
    else if ((m = /^(\s*)[-*+]\s+(.*)$/.exec(line))) item = block("ul", m[2], { indent: indentOf(m[1]) });
    else if ((m = /^(\s*)\d+[.)]\s+(.*)$/.exec(line))) item = block("ol", m[2], { indent: indentOf(m[1]) });
    if (item) {
      // Indented lines under an item that don't start an item of their own are its own lines.
      const deeper = m[1].replace(/\t/g, "  ").length + 2;
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^\s*([-*+]|\d+[.)])\s/.test(lines[i + 1])
        && lines[i + 1].replace(/\t/g, "  ").search(/\S/) >= deeper) item.text += "\n" + lines[++i].trim();
      // Keep task identity and carry dates out of the editor text.
      const tag = item.type === "todo" && / <!--herdr-task:([a-z0-9-]+)((?: \d{4}-\d{2}-\d{2})*)-->$/.exec(item.text);
      if (tag) {
        item.task = tag[1];
        item.from = tag[2].trim().split(" ").filter(Boolean);
        item.text = item.text.slice(0, tag.index);
      }
      out.push(item);
      continue;
    }
    if (/^>/.test(line)) {
      const body = [];
      for (; i < lines.length && /^>/.test(lines[i]); i++) body.push(lines[i].replace(/^>\s?/, ""));
      i--;
      out.push(block("quote", body.join("\n")));
      continue;
    }
    if (/^\s*\|/.test(line) || /^\s*</.test(line)) {
      const body = [];
      for (; i < lines.length && lines[i].trim(); i++) body.push(lines[i]);
      i--;
      out.push(block("raw", body.join("\n")));
      continue;
    }
    // A paragraph runs until a blank line or something that starts another block.
    const body = [line];
    while (i + 1 < lines.length && lines[i + 1].trim() && !startsBlock(lines[i + 1])) body.push(lines[++i]);
    out.push(block("p", body.join("\n")));
  }
  return out;
}

function startsBlock(line) {
  return /^\s*(```|~~~|#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\|)/.test(line);
}

// A to-do's box: "x" ticked, "-" dropped (closed without being done), "?" ready for you to check (an
// agent says it's done), or " " open. `checked` covers both closed ones.
export const checkMark = (b) => (b.dropped ? "-" : b.checked ? "x" : b.ready ? "?" : " ");
export const setMark = (b, mark) => Object.assign(b, { checked: mark === "x" || mark === "-", dropped: mark === "-", ready: mark === "?" });

// A next step an agent keeps under a task: a box to tick, but not a to-do of its own.
export const isStep = (b) => b.type === "todo" && b.text.startsWith("Next:");

export function serialize(blocks) {
  let out = "";
  let prev = null;
  const counters = [];
  for (const b of blocks) {
    // Empty paragraphs live only in the editor, not in the file.
    if (b.type === "p" && !b.text.trim()) continue;
    const pad = "  ".repeat(b.indent ?? 0);
    let md;
    if (b.type === "ol") {
      counters.length = (b.indent ?? 0) + 1;
      counters[b.indent ?? 0] = prev && (prev.type === "ol" || LIST.has(prev.type)) ? (counters[b.indent ?? 0] ?? 0) + 1 : 1;
    } else if (!LIST.has(b.type)) counters.length = 0;
    // A list item's extra lines sit under its text.
    const cont = (text, n) => text.split("\n").join("\n" + " ".repeat(n));
    switch (b.type) {
      case "h1": md = `# ${b.text}`; break;
      case "h2": md = `## ${b.text}`; break;
      case "h3": md = `### ${b.text}`; break;
      case "ul": md = `${pad}- ${cont(b.text, pad.length + 2)}`; break;
      case "ol": { const n = `${counters[b.indent ?? 0]}. `; md = `${pad}${n}${cont(b.text, pad.length + n.length)}`; break; }
      case "todo": md = `${pad}- [${checkMark(b)}] ${cont(b.text, pad.length + 2)}`; break;
      case "quote": md = b.text.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n"); break;
      case "code": {
        // A literal fence inside a sample must survive the next parse.
        const marker = b.lang?.includes("`") ? "~" : "`";
        let width = 3;
        for (const line of b.text.split("\n")) {
          const trimmed = line.trim();
          if (trimmed.length >= width && trimmed[0] === marker && trimmed === marker.repeat(trimmed.length)) width = trimmed.length + 1;
        }
        const fence = marker.repeat(width);
        md = fence + (b.lang ?? "") + "\n" + b.text + "\n" + fence;
        break;
      }
      case "hr": md = "---"; break;
      default: md = b.text;
    }
    if (b.type === "todo" && b.task) md += ` <!--herdr-task:${[b.task, ...(b.from ?? [])].join(" ")}-->`;
    const tight = prev && LIST.has(prev.type) && LIST.has(b.type);
    out += prev ? (tight ? "\n" : "\n\n") + md : md;
    prev = b;
  }
  return out ? out + "\n" : "";
}

// Markdown shortcuts typed at the start of any text block but code.
export function shortcut(b, value) {
  const rules = [
    [/^# /, "h1"], [/^## /, "h2"], [/^### /, "h3"],
    [/^\[ ?\] /, "todo"], [/^[-*+] \[ ?\] /, "todo"], [/^[-*+] /, "ul"], [/^1[.)] /, "ol"],
    [/^> /, "quote"], [/^```$/, "code"], [/^(---|\*\*\*)$/, "hr"],
  ];
  if (b.type === "code" || b.type === "raw") return null;
  for (const [re, type] of rules) {
    const m = re.exec(value);
    if (m) return { type, text: value.slice(m[0].length) };
  }
  return null;
}

// What a block says, for telling blocks apart in a merge: two blocks with the same key are the same line.
export const blockKey = (b) => `${b.type}|${b.indent ?? 0}|${checkMark(b)}|${b.lang ?? ""}|${b.text}`;

// For each item of `a`, the index of the same item in `b` along their longest common
// subsequence, or -1.
function matchUp(a, b) {
  const n = a.length, m = b.length;
  const at = new Array(n).fill(-1);
  let start = 0;
  while (start < n && start < m && a[start] === b[start]) {
    at[start] = start;
    start++;
  }
  if (start === n || start === m) return at;

  // Only the next row of lengths is needed. Keep one bit per cell for
  // backtracking: skip a on ties, as before, to align repeated blocks.
  const width = m - start;
  const lengths = new Int32Array(width + 1);
  const skipA = new Uint8Array(Math.ceil((n - start) * width / 8));
  for (let i = n - 1; i >= start; i--) {
    let diagonal = 0;
    for (let j = width - 1; j >= 0; j--) {
      const below = lengths[j];
      if (a[i] === b[start + j]) lengths[j] = diagonal + 1;
      else if (below >= lengths[j + 1]) {
        const bit = (i - start) * width + j;
        skipA[Math.floor(bit / 8)] |= 1 << (bit % 8);
      } else lengths[j] = lengths[j + 1];
      diagonal = below;
    }
  }
  for (let i = start, j = start; i < n && j < m;) {
    const bit = (i - start) * width + j - start;
    if (a[i] === b[j]) at[i++] = j++;
    else if (skipA[Math.floor(bit / 8)] & (1 << (bit % 8))) i++;
    else j++;
  }
  return at;
}

// Three-way merge of lists: what changed in `mine` since `base` and what changed in `theirs`
// since `base`, together. Where both changed the same stretch, mine is kept and the items
// theirs added there follow it, so nothing either side wrote is lost. Items come from
// `mine` wherever it has them (so its blocks keep their identity), from `theirs` otherwise.
export function merge3(base, mine, theirs, key = (x) => x) {
  const kb = base.map(key), km = mine.map(key), kt = theirs.map(key);
  const toM = matchUp(kb, km), toT = matchUp(kb, kt);
  const out = [];
  let conflicts = 0;
  const same = (ks, from, to, bf, bt) => to - from === bt - bf && ks.slice(from, to).every((k, n) => k === kb[bf + n]);
  let i = 0, im = 0, it = 0;
  for (;;) {
    let j = i;
    while (j < kb.length && (toM[j] < 0 || toT[j] < 0)) j++;
    const em = j < kb.length ? toM[j] : km.length, et = j < kb.length ? toT[j] : kt.length;
    if (j < kb.length && i === j && im === em && it === et) {
      out.push(mine[im++]);
      i++; it++;
      continue;
    }
    const ours = mine.slice(im, em), theirsPart = theirs.slice(it, et);
    if (same(kt, it, et, i, j)) out.push(...ours);
    else if (same(km, im, em, i, j)) out.push(...theirsPart);
    else if (em - im === et - it && km.slice(im, em).every((k, n) => k === kt[it + n])) out.push(...ours);
    else {
      conflicts++;
      const have = new Set([...km.slice(im, em), ...kb.slice(i, j)]);
      out.push(...ours, ...theirsPart.filter((x, n) => !have.has(kt[it + n])));
    }
    if (j >= kb.length) break;
    out.push(mine[em]);
    i = j + 1; im = em + 1; it = et + 1;
  }
  return { items: out, conflicts };
}

const level = (b) => (/^h\d$/.test(b.type) ? Number(b.type[1]) : 0);

// Where the section under heading `i` ends: the index of the next heading at its level or above.
export function sectionEnd(blocks, i) {
  let j = i + 1;
  while (j < blocks.length && !(level(blocks[j]) && level(blocks[j]) <= level(blocks[i]))) j++;
  return j;
}

// Indexes of the blocks inside folded sections.
export function foldedAway(blocks) {
  const out = new Set();
  for (let i = 0; i < blocks.length; i++) {
    if (!blocks[i].folded || !level(blocks[i])) continue;
    for (const end = sectionEnd(blocks, i); i + 1 < end; i++) out.add(i + 1);
  }
  return out;
}

// Where list item `i` ends: past every list item indented under it.
export function itemEnd(blocks, i) {
  let j = i + 1;
  while (j < blocks.length && (blocks[j].indent ?? 0) > (blocks[i].indent ?? 0) && LIST.has(blocks[j].type)) j++;
  return j;
}

// Indexes of the items list item `i` is nested in, outermost first.
export function parentsOf(blocks, i) {
  const out = [];
  if (!LIST.has(blocks[i].type)) return out;
  let indent = blocks[i].indent ?? 0;
  for (let k = i - 1; k >= 0 && indent > 0 && LIST.has(blocks[k].type); k--) {
    if ((blocks[k].indent ?? 0) < indent) { out.unshift(k); indent = blocks[k].indent ?? 0; }
  }
  return out;
}

// A note's to-dos: each with its box, the item it's nested in, how many to-dos under it are ticked, and
// the Status and next steps an agent keeps under it. `within` says it's part of another open to-do.
export function allTasks(blocks) {
  const kept = new Set(keptRanges(blocks).flatMap(([i, j]) => Array.from({ length: j - i }, (_, n) => i + n)));
  return blocks.flatMap((b, i) => {
    if (b.type !== "todo" || isStep(b)) return [];
    const up = parentsOf(blocks, i).map((k) => blocks[k]);
    const under = blocks.slice(i + 1, itemEnd(blocks, i)), subs = under.filter((x) => x.type === "todo" && !isStep(x));
    // A label's text, or the bullets under it when it has none.
    const labelled = (label) => under.flatMap((x, k) => (x.indent !== under[0].indent || !x.text.startsWith(`${label}:`) ? [] : [{
      line: x.text, done: x.checked, box: x.type === "todo",
      text: x.text.slice(label.length + 1).trim() || under.slice(k + 1, itemEnd(under, k)).map((y) => y.text).join("; "),
    }]));
    return [{
      task: b.task, text: b.text, box: checkMark(b), ready: Boolean(b.ready), keep: kept.has(i),
      parent: up.at(-1)?.text ?? null, within: up.some((x) => x.type === "todo" && !x.checked),
      under: subs.map((x) => x.text), done: subs.filter((x) => x.checked).length,
      lines: under.map((x) => checkMark(x) + x.text),
      status: labelled("Status")[0]?.text ?? "", steps: labelled("Next"),
    }];
  });
}

const closed = (x) => x.box === "x" || x.box === "-";
export const openTasks = (blocks) => allTasks(blocks).filter((x) => !closed(x));

// What happened to a space's to-dos between two states of its notes (each a list of tasks): the ones
// closed, the open ones an agent or you updated, and the new ones. #keep lines are left out, as every
// new note takes copies of them.
export function taskChanges(before, after) {
  const was = new Map();
  for (const x of before) for (const key of [x.task, x.text]) if (key && !(was.has(key) && closed(was.get(key)))) was.set(key, x);
  const said = (x) => JSON.stringify([x.box, x.text, x.lines]);
  const out = { finished: [], updated: [], added: [] };
  for (const x of after) {
    if (x.keep) continue;
    const old = was.get(x.task) ?? was.get(x.text);
    if (closed(x)) { if (!old || !closed(old)) out.finished.push(x); }
    else if (!old) out.added.push(x);
    // A nested one's change shows as its parent's, as `lines` has everything under it.
    else if (said(old) !== said(x) && (!x.within || x.ready)) out.updated.push(x);
  }
  return out;
}

// Splits a note's blocks into what stays and the open to-dos that move to a newer note: each
// unticked to-do with the list items indented under it, re-indented from 0. Where the first one
// was, the note that stays gets a line saying where they went (`note`). One nested in an item that
// stays goes under a plain copy of it, so it still says what it's part of.
export function takeOpen(blocks, note) {
  const kept = [], moved = [];
  const keep = new Set(keptRanges(blocks).flatMap(([i, j]) => Array.from({ length: j - i }, (_, n) => i + n)));
  const copied = new Set();
  let told = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type !== "todo" || b.checked || isStep(b) || keep.has(i)) { kept.push(b); continue; }
    const j = itemEnd(blocks, i), base = b.indent ?? 0;
    const up = parentsOf(blocks, i), root = blocks[up[0] ?? i].indent ?? 0;
    if (!told) { kept.push(block("p", note)); told = true; }
    for (const p of up) {
      if (copied.has(p)) continue;
      copied.add(p);
      moved.push(block("ul", blocks[p].text, { indent: blocks[p].indent - root }));
    }
    for (let k = i; k < j; k++) {
      if (keep.has(k)) kept.push({ ...blocks[k], indent: blocks[k].indent - base - 1 });
      else moved.push({ ...blocks[k], indent: blocks[k].indent - root });
    }
    i = j - 1;
  }
  return { kept, moved };
}

// Lines tagged #keep carry over to each new day's note (and stay out of the open to-dos that
// move): each tagged block with the list items indented under it, or a tagged heading's whole
// section. Returns [start, end) index ranges.
function keptRanges(blocks) {
  const out = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "code" || !TEXT.has(b.type) || !/(^|\s)#keep\b/i.test(b.text)) continue;
    const j = level(b) ? sectionEnd(blocks, i) : itemEnd(blocks, i);
    out.push([i, j]);
    i = j - 1;
  }
  return out;
}

// Copies of the #keep lines for a new note, re-indented from 0.
export function takeKept(blocks) {
  return keptRanges(blocks).flatMap(([i, j]) => {
    const base = blocks[i].indent ?? 0;
    return blocks.slice(i, j).map(({ task, from, ...x }) => ({ ...x, id: block(x.type).id, indent: Math.max(0, (x.indent ?? 0) - base) }));
  });
}
