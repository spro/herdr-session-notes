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
