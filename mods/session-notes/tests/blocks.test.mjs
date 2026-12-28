// Markdown <-> blocks round trips and the three-way merge, outside the app: node --test tests/*.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { parse, serialize, shortcut, block, blockKey, merge3, takeOpen, takeKept, foldedAway, openTasks, allTasks, taskChanges } from "../blocks.js";

const round = (md) => serialize(parse(md));
const shape = (md) => parse(md).map((b) => [b.type, b.indent, b.text, ...(b.type === "todo" ? [b.checked] : [])]);

test("a normalized note comes back unchanged", () => {
  const md = [
    "# Title", "", "Some *text* with a [chip](herdr://tab/tb1) and `code`.", "",
    "## Todo", "", "- [ ] open", "- [x] done", "  - sub item", "    - deeper", "- plain", "1. one", "2. two", "",
    "> a quote", "> two lines", "", "```js", "const x = 1;", "", "  indented", "```", "", "---", "", "| a | b |", "|---|---|", "| 1 | 2 |", "",
  ].join("\n");
  assert.equal(round(md), md);
  assert.equal(round(round(md)), md);
});

test("open to-dos carry their parent, progress and next step", () => {
  const [a, b] = openTasks(parse("- [ ] a\n  - Status:\n    - x\n    - y\n  - [ ] Next: go\n  - [x] Next: went\n  - [?] b\n    - Next: look\n  - [x] c\n"));
  assert.deepEqual([a.status, a.steps.map((s) => [s.text, s.done]), a.done, a.under.length, a.within], ["x; y", [["go", false], ["went", true]], 1, 2, false]);
  assert.deepEqual([b.parent, b.steps[0].text, b.ready, b.within], ["a", "look", true, true]);
});

test("dropped to-dos and a ticked one's next steps stay behind", () => {
  const md = "- [-] dropped\n- [x] done\n  - [ ] Next: moot\n";
  assert.equal(round(md), md);
  assert.equal(takeOpen(parse(md), "moved").moved.length, 0);
  assert.equal(openTasks(parse(md)).length, 0);
});

test("a recap tells finished, updated and new to-dos apart, wherever they moved", () => {
  const tasks = (md) => allTasks(parse(md));
  const before = [...tasks("- [ ] a\n- [ ] b\n- [x] old\n- [ ] same\n")];
  const after = [...tasks("- [x] old\n"), ...tasks("- [x] a\n- [ ] b\n  - Status: going\n- [ ] same\n- [-] c\n- [ ] d\n- [x] k #keep\n")];
  const got = taskChanges(before, after);
  assert.deepEqual(Object.values(got).map((xs) => xs.map((x) => x.text)), [["a", "c"], ["b"], ["d"]]);
});

test("a folded heading hides everything up to the next heading at its level", () => {
  const blocks = parse("# One\n\na\n\n## Sub\n\nb\n\n# Two\n\nc\n");
  blocks[2].folded = true;
  assert.deepEqual([...foldedAway(blocks)], [3]);
  blocks[0].folded = true;
  assert.deepEqual([...foldedAway(blocks)], [1, 2, 3]);
});

test("a to-do ready to check keeps its mark and moves with the open ones", () => {
  assert.equal(round("- [?] a\n- [x] b\n"), "- [?] a\n- [x] b\n");
  assert.deepEqual(takeOpen(parse("- [?] a\n- [x] b\n"), "moved").moved.map((b) => b.text), ["a"]);
});

test("blocks parse to the right types, levels and text", () => {
  assert.deepEqual(shape("# H\n- a\n  - b\n\t- c\n- [X] d\n3) e\n"), [
    ["h1", 0, "H"], ["ul", 0, "a"], ["ul", 1, "b"], ["ul", 1, "c"], ["todo", 0, "d", true], ["ol", 0, "e"],
  ]);
  assert.deepEqual(shape("#### four\n###### six"), [["h3", 0, "four"], ["h3", 0, "six"]]);
  assert.deepEqual(shape("* star\n+ plus"), [["ul", 0, "star"], ["ul", 0, "plus"]]);
});

test("lines continuing an item and a paragraph stay in it", () => {
  assert.deepEqual(shape("- item\n  more of it\n- next"), [["ul", 0, "item\nmore of it"], ["ul", 0, "next"]]);
  assert.equal(round("- item\n  more of it\n"), "- item\n  more of it\n");
  assert.deepEqual(shape("one\ntwo\n# head"), [["p", 0, "one\ntwo"], ["h1", 0, "head"]]);
});

test("spacing and markers are normalized, nothing more", () => {
  assert.equal(round("#  Title  ##\n\n\n\npara\n* a\n* b\n"), "# Title\n\npara\n\n- a\n- b\n");
  assert.equal(round("1. a\n1. b\n1. c\n"), "1. a\n2. b\n3. c\n");
  assert.equal(round("~~~\nx\n~~~\n"), "```\nx\n```\n");
  assert.equal(round("***\n"), "---\n");
});

test("empty paragraphs live only in the editor", () => {
  assert.equal(serialize([block("p", "a"), block("p", ""), block("p", "  "), block("p", "b")]), "a\n\nb\n");
  assert.equal(serialize([]), "");
});

test("an unclosed code fence takes the rest of the note", () => {
  assert.deepEqual(shape("```\nnever closed\n# not a heading"), [["code", 0, "never closed\n# not a heading"]]);
});

test("markdown shortcuts", () => {
  const p = block("p");
  assert.deepEqual(shortcut(p, "# hi"), { type: "h1", text: "hi" });
  assert.deepEqual(shortcut(p, "[] x"), { type: "todo", text: "x" });
  assert.deepEqual(shortcut(p, "- [ ] x"), { type: "todo", text: "x" });
  assert.deepEqual(shortcut(p, "1. x"), { type: "ol", text: "x" });
  assert.deepEqual(shortcut(p, "---"), { type: "hr", text: "" });
  assert.equal(shortcut(p, "#hi"), null);
  assert.equal(shortcut(block("code"), "# hi"), null);
});

// ---------- merge ----------

const m3 = (base, mine, theirs) => merge3(base, mine, theirs);

test("merge: changes on different lines both land", () => {
  assert.deepEqual(m3(["a", "b", "c"], ["A", "b", "c"], ["a", "b", "C"]).items, ["A", "b", "C"]);
  assert.deepEqual(m3(["a", "b"], ["a", "x", "b"], ["a", "b", "y"]).items, ["a", "x", "b", "y"]);
  assert.deepEqual(m3(["a", "b", "c"], ["a", "c"], ["a", "b", "c", "d"]).items, ["a", "c", "d"]);
});

test("merge: one side unchanged takes the other", () => {
  assert.deepEqual(m3(["a", "b"], ["a", "b"], ["z"]).items, ["z"]);
  assert.deepEqual(m3(["a", "b"], ["z"], ["a", "b"]).items, ["z"]);
  assert.deepEqual(m3([], [], ["new"]).items, ["new"]);
});

test("merge: the same change on both sides lands once", () => {
  const r = m3(["a"], ["a", "x"], ["a", "x"]);
  assert.deepEqual(r.items, ["a", "x"]);
  assert.equal(r.conflicts, 0);
});

test("merge: an edited item and an agent's sub-item under it keep both", () => {
  const r = m3(["- [ ] item", "- next"], ["- [ ] item, edited", "- next"], ["- [ ] item", "  - finding", "- next"]);
  assert.deepEqual(r.items, ["- [ ] item, edited", "  - finding", "- next"]);
  assert.equal(r.conflicts, 1);
});

test("merge: an item ticked by the agent while you edited it keeps your text and the tick", () => {
  const r = m3(["- [ ] a"], ["- [ ] a!"], ["- [x] a"]);
  assert.deepEqual(r.items, ["- [ ] a!", "- [x] a"]);
});

test("merge keeps mine's own objects so open fields survive", () => {
  const base = parse("# T\n- a\n- b\n"), mine = parse("# T\n- a\n- b\n"), theirs = parse("# T\n- a\n- b\n- c\n");
  mine[1].text = "a typed";
  mine.splice(2, 0, block("p", ""));
  const { items } = merge3(base, mine, theirs, blockKey);
  assert.equal(items[0], mine[0]);
  assert.equal(items[1], mine[1]);
  assert.equal(items[2], mine[2]);
  assert.deepEqual(items.map((b) => b.text), ["T", "a typed", "", "b", "c"]);
  assert.equal(serialize(items), "# T\n\n- a typed\n- b\n- c\n");
});

test("open to-dos move to a new note with the lines under them; ticked ones stay", () => {
  const md = [
    "# Wed, Dec 3", "", "## Todo", "",
    "- [x] done one", "  - [ ] open under a ticked one",
    "- [ ] fix it [Fix](herdr://tab/tb1)", "  - found the cause", "    - deeper note",
    "- plain item [Fix](herdr://tab/tb1)",
    "- [ ] second open", "",
    "## Notes", "", "- [ ] open in another section", "",
  ].join("\n");
  const { kept, moved } = takeOpen(parse(md), "Moved the open to-dos to the Thu, Dec 4 note.");
  assert.equal(serialize(kept), [
    "# Wed, Dec 3", "", "## Todo", "", "- [x] done one", "",
    "Moved the open to-dos to the Thu, Dec 4 note.", "",
    "- plain item [Fix](herdr://tab/tb1)", "", "## Notes", "",
  ].join("\n"));
  assert.equal(serialize(moved), [
    "- done one", "  - [ ] open under a ticked one",
    "- [ ] fix it [Fix](herdr://tab/tb1)", "  - found the cause", "    - deeper note",
    "- [ ] second open",
    "- [ ] open in another section", "",
  ].join("\n"));
});

test("a note with no open to-dos moves nothing and gains no line", () => {
  const { kept, moved } = takeOpen(parse("# A\n\n- [x] done\n- plain\n"), "moved");
  assert.equal(moved.length, 0);
  assert.equal(serialize(kept), "# A\n\n- [x] done\n- plain\n");
});

test("#keep lines and sections are copied, open #keep to-dos don't move", () => {
  const md = [
    "# Wed, Dec 3", "", "- Links #keep", "  - [PR](https://x)", "- other", "",
    "## Standing #keep", "", "- a", "- [ ] b", "", "## Notes", "", "- [ ] daily check #keep", "- [ ] open", "",
  ].join("\n");
  assert.equal(serialize(takeKept(parse(md))), [
    "- Links #keep", "  - [PR](https://x)", "", "## Standing #keep", "", "- a", "- [ ] b", "- [ ] daily check #keep", "",
  ].join("\n"));
  assert.deepEqual(takeOpen(parse(md), "moved").moved.map((b) => b.text), ["open"]);
});

test("heading text ending in a hash survives normalization", () => {
  assert.equal(round("# C#\n\n## F# ##\n"), "# C#\n\n## F#\n");
});

test("fenced examples preserve shorter fences and non-closing marker lines", () => {
  const text = "```js\nlet n = 1;\n```\n````more";
  for (const fence of ["~~~", "````"]) {
    const md = fence + "md\n" + text + "\n" + fence + "\n";
    assert.deepEqual(shape(round(md)), [["code", 0, text]]);
    assert.equal(parse(round(md))[0].lang, "md");
  }
});

test("nested #keep items stay in the original and carry over just once", () => {
  const blocks = parse("- [ ] parent\n  - link #keep\n    - detail\n  - finding\n\n```\n#keep\n```\n");
  const { kept, moved } = takeOpen(blocks, "moved");
  assert.equal(serialize(moved), "- [ ] parent\n  - finding\n");
  assert.equal(serialize(takeKept(blocks)), "- link #keep\n  - detail\n");
  assert.equal(serialize(takeKept(kept)), serialize(takeKept(blocks)));
});

test("merge keeps the same duplicate when either alignment is possible", () => {
  const mine = parse("- left\n- right\n");
  const theirs = parse("- right\n- left\n");
  const { items } = merge3(mine, mine, theirs, blockKey);
  assert.equal(items[0], mine[1]);
  assert.equal(items[1], theirs[1]);
});

test("merge handles long notes with appended lines", () => {
  const base = Array.from({ length: 20000 }, (_, i) => i);
  assert.deepEqual(m3(base, base, [...base, "end"]).items, [...base, "end"]);
});
