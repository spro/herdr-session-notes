// Markdown <-> a flat list of Notion-style blocks. One block per heading, paragraph,
// list item, quote, code fence or rule; anything else (tables, html) is
// kept verbatim as a `raw` block. Serializing normalizes spacing, nothing more.

export const LIST = new Set(["ul", "ol", "todo"]);
export const TEXT = new Set(["p", "h1", "h2", "h3", "ul", "ol", "todo", "quote", "code"]);

let next = 0;
export const block = (type, text = "", extra = {}) => ({ id: `b${++next}`, type, text, indent: 0, ...extra });

const indentOf = (s) => Math.min(3, Math.floor(s.replace(/\t/g, "  ").length / 2));

export function parse(body) {
  const lines = (body ?? "").replace(/\r\n/g, "\n").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (!line.trim()) continue;
    if ((m = /^\s*(```|~~~)(.*)$/.exec(line))) {
      const body = [];
      for (i++; i < lines.length && !lines[i].trimStart().startsWith(m[1]); i++) body.push(lines[i]);
      out.push(block("code", body.join("\n"), { lang: m[2].trim() }));
      continue;
    }
    if ((m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line))) { out.push(block(`h${Math.min(3, m[1].length)}`, m[2])); continue; }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) { out.push(block("hr")); continue; }
    let item = null;
    if ((m = /^(\s*)[-*+]\s+\[([ xX])\]\s?(.*)$/.exec(line))) item = block("todo", m[3], { checked: m[2] !== " ", indent: indentOf(m[1]) });
    else if ((m = /^(\s*)[-*+]\s+(.*)$/.exec(line))) item = block("ul", m[2], { indent: indentOf(m[1]) });
    else if ((m = /^(\s*)\d+[.)]\s+(.*)$/.exec(line))) item = block("ol", m[2], { indent: indentOf(m[1]) });
    if (item) {
      // Indented lines under an item that don't start an item of their own are its own lines.
      const deeper = m[1].replace(/\t/g, "  ").length + 2;
      while (i + 1 < lines.length && lines[i + 1].trim() && !/^\s*([-*+]|\d+[.)])\s/.test(lines[i + 1])
        && lines[i + 1].replace(/\t/g, "  ").search(/\S/) >= deeper) item.text += "\n" + lines[++i].trim();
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
      case "todo": md = `${pad}- [${b.checked ? "x" : " "}] ${cont(b.text, pad.length + 2)}`; break;
      case "quote": md = b.text.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n"); break;
      case "code": md = "```" + (b.lang ?? "") + "\n" + b.text + "\n```"; break;
      case "hr": md = "---"; break;
      default: md = b.text;
    }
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
export const blockKey = (b) => `${b.type}|${b.indent ?? 0}|${b.checked ? 1 : 0}|${b.lang ?? ""}|${b.text}`;

// For each item of `a`, the index of the same item in `b` along their longest common
// subsequence, or -1.
function matchUp(a, b) {
  const n = a.length, m = b.length;
  const len = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    len[i][j] = a[i] === b[j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
  }
  const at = new Array(n).fill(-1);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) at[i++] = j++;
    else if (len[i + 1][j] >= len[i][j + 1]) i++;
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

// Splits a note's blocks into what stays and the open to-dos that move to a newer note: each
// unticked to-do with the list items indented under it, re-indented from 0. Where the first one
// was, the note that stays gets a line saying where they went (`note`).
export function takeOpen(blocks, note) {
  const kept = [], moved = [];
  const keep = new Set(keptRanges(blocks).flatMap(([i, j]) => Array.from({ length: j - i }, (_, n) => i + n)));
  let told = false;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type !== "todo" || b.checked || keep.has(i)) { kept.push(b); continue; }
    let j = i + 1;
    while (j < blocks.length && (blocks[j].indent ?? 0) > (b.indent ?? 0) && LIST.has(blocks[j].type)) j++;
    const base = b.indent ?? 0;
    moved.push(...blocks.slice(i, j).map((x) => ({ ...x, indent: (x.indent ?? 0) - base })));
    if (!told) { kept.push(block("p", note)); told = true; }
    i = j - 1;
  }
  return { kept, moved };
}

// Lines tagged #keep carry over to each new day's note (and stay out of the open to-dos that
// move): each tagged block with the list items indented under it, or a tagged heading's whole
// section. Returns [start, end) index ranges.
function keptRanges(blocks) {
  const out = [];
  const level = (b) => (/^h\d$/.test(b.type) ? Number(b.type[1]) : 0);
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (!TEXT.has(b.type) || !/(^|\s)#keep\b/i.test(b.text)) continue;
    let j = i + 1;
    if (level(b)) while (j < blocks.length && !(level(blocks[j]) && level(blocks[j]) <= level(b))) j++;
    else while (j < blocks.length && (blocks[j].indent ?? 0) > (b.indent ?? 0) && LIST.has(blocks[j].type)) j++;
    out.push([i, j]);
    i = j - 1;
  }
  return out;
}

// Copies of the #keep lines for a new note, re-indented from 0.
export function takeKept(blocks) {
  return keptRanges(blocks).flatMap(([i, j]) => {
    const base = blocks[i].indent ?? 0;
    return blocks.slice(i, j).map((x) => ({ ...x, id: block(x.type).id, indent: Math.max(0, (x.indent ?? 0) - base) }));
  });
}
