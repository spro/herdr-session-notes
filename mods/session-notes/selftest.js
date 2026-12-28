// Test hooks for the notes mod, driven from a shell:
//   herdr-app do session-notes.dump      writes the panel's live state to data/session-notes-test/state.json
//   herdr-app do session-notes.selftest  runs scripted edits through the real fields of a scratch note
//                                and writes data/session-notes-test/results.json
// The self-test only runs on a note whose file name has "session-notes-selftest" in it.
import { appHome, notify, readTextFile, writeTextFile, spaces } from "herdr";
import * as fs from "fs/promises";
import { block, parse } from "./blocks.js";
import { haikuName } from "./main.js";

const DIR = () => `${appHome()}/data/session-notes-test`;
const wait = (cx, ms) => new Promise((done) => cx.timer.after(ms, () => done()));
const until = async (cx, ok, ms = 5000) => { for (let t = 0; t < ms && !ok(); t += 50) await wait(cx, 50); };

export function snapshot(view) {
  const i = view.indexOf(view.focusId), st = view.states.get(view.focusId);
  return {
    at: new Date().toISOString(),
    path: view.path,
    body: view.body,
    dirty: view.dirty,
    blocks: view.blocks.map((b) => ({ type: b.type, text: b.text, indent: b.indent ?? 0, checked: b.checked ?? undefined })),
    focus: st ? { index: i, caret: st.selected_range(), value: st.value(), tokens: (st.content().tokens ?? []).map((s) => ({ range: s.range, text: s.token.text })) } : null,
    mention: view.mention ? { ...view.mention, items: view.mentionItems().map((it) => `${it.kind}:${it.name}`), menu: view.menuAt ?? null } : null,
    docW: view.docW ?? null,
  };
}

export async function dump(view) {
  await fs.mkdir(DIR(), { recursive: true });
  await fs.writeFile(`${DIR()}/state.json`, JSON.stringify(snapshot(view), null, 2));
}

export async function selftest(view, cx) {
  const results = [];
  const finish = async () => {
    await fs.mkdir(DIR(), { recursive: true });
    await fs.writeFile(`${DIR()}/results.json`, JSON.stringify(results, null, 2));
    const failed = results.filter((r) => !r.ok).length;
    notify({ title: `Session notes self-test: ${results.length - failed}/${results.length} passed`, level: failed ? "error" : "info" });
  };
  if (!view.path?.includes("session-notes-selftest")) {
    results.push({ step: "guard", ok: false, got: `refusing to run on ${view.path}` });
    return finish();
  }
  const st = () => view.states.get(view.focusId);
  const type = async (text) => { for (const ch of text) { st().replace(ch); await wait(cx, 15); } await wait(cx, 60); };
  const key = async (action) => { view.act(view.focusId, action, cx); await wait(cx, 80); };
  const check = (step, ok, got) => results.push({ step, ok: Boolean(ok), got });
  const body = () => view.body;

  try {
    // A clean page with one empty paragraph.
    view.blocks = [block("p")];
    view.syncFields();
    view.focusBlock(0, 0, cx);
    view.changed(cx);
    await wait(cx, 100);

    await type("# Heading");
    check("'# ' makes a heading", body() === "# Heading\n", body());

    await key("enter"); await type("- one"); await key("enter"); await type("two");
    check("Enter after heading, '- ' list, Enter continues it", body() === "# Heading\n\n- one\n- two\n", body());

    await key("tab");
    check("Tab indents a list item", body().includes("\n  - two"), body());
    await key("outdent");

    await key("enter"); await key("enter");
    check("Enter on an empty item leaves the list", view.blocks.at(-1).type === "p", view.blocks.at(-1));

    await key("enter"); await key("enter");
    const hints = view.blocks.slice(-3).map((b) => Boolean(view.hint(b, view.states.get(b.id))));
    check("only the line you're on shows the empty-line hint", hints.join() === "false,false,true", hints);
    await key("backspace"); await key("backspace");

    await type("[] task");
    await key("check");
    check("'[] ' makes a to-do, Cmd-Enter ticks it", body().includes("- [x] task"), body());

    await type(" `code`");
    const codeTokens = (st().content().tokens ?? []).filter((s) => s.token.text === "`code`").length;
    check("`code` becomes a chip and saves as backticks", codeTokens === 1 && body().includes("task `code`"), { codeTokens, body: body() });

    await type(" **bold** and *it*");
    const kinds = (st().content().tokens ?? []).map((s) => s.token.text);
    check("**bold** and *italic* become tokens", kinds.includes("**bold**") && kinds.includes("*it*"), kinds);
    await key("backspace");
    check("Backspace opens a format back up", st().value().endsWith("*it") && !(st().content().tokens ?? []).some((s) => s.token.text === "*it*"), st().value());
    await type("*");
    check("retyping the marker closes it again", (st().content().tokens ?? []).some((s) => s.token.text === "*it*"), st().value());
    const v = st().value();
    st().set_selected_range({ start: v.length - 4, end: v.length });
    await key("bold");
    check("Cmd-B wraps the selection", body().includes("***it***") || body().includes("**") && (st().content().tokens ?? []).some((s) => s.token.text.startsWith("**")), body());
    st().set_selected_range({ start: st().value().length, end: st().value().length });

    await type(" @");
    check("@ opens the menu", Boolean(view.mention), view.mention);
    await wait(cx, 300); // the agents to start load in the background
    check("with no name typed, an unnamed New tab is on top for Enter", view.mention?.sel === 0 && view.mentionItems()[0]?.kind === "new" && !view.mentionItems()[0].name, view.mentionItems());
    check("the menu stays short: two agents and four tabs at most", view.mentionItems().filter((it) => it.kind === "new").length <= 2 && view.mentionItems().filter((it) => it.kind === "tab" || it.kind === "space").length <= 4, view.mentionItems().map((it) => `${it.kind}:${it.name}`));
    const more = view.mentionItems().find((it) => it.kind === "more");
    if (more) {
      view.pickMention(more, cx);
      check("More agents shows every agent, menu still open", view.mention && view.mentionItems().filter((it) => it.kind === "new").length === view.agentChoices.length, view.mentionItems().map((it) => `${it.kind}:${it.name}`));
    }
    const target = view.mentionItems().find((it) => it.kind === "tab")?.name ?? "";
    await type(target.slice(0, 3));
    const items = view.mentionItems();
    check("the query narrows the menu", items.some((it) => it.name === target), { target, items: items.map((it) => it.name) });
    await key("enter");
    await wait(cx, 100);
    check("Enter links the tab as a chip", !view.mention && body().includes(`](herdr://tab/`), body());

    await type(" @zzzqqq");
    check("with no match, New tab is chosen for Enter", view.mention?.sel === 0 && view.mentionItems()[0]?.kind === "new", view.mention);
    await key("escape");
    check("Esc closes the menu", !view.mention, view.mention);

    // Arrows across blocks.
    const before = view.indexOf(view.focusId);
    st().set_selected_range({ start: 0, end: 0 }); // the first line, however the block wraps
    await key("up");
    check("Up from a block's first line goes to the block above", view.indexOf(view.focusId) < before, { before, now: view.indexOf(view.focusId) });
    await key("down");
    check("Down comes back", view.indexOf(view.focusId) === before, { before, now: view.indexOf(view.focusId) });

    // Backspace inside text and at a block's start.
    const len = st().value().length;
    st().set_selected_range({ start: len, end: len });
    await key("backspace");
    check("Backspace deletes one character", st().value().length === len - 1 || st().value().length < len, { len, now: st().value().length });

    view.focusBlock(0, 0, cx);
    await wait(cx, 50);
    await key("enter");
    check("Enter at the start of the heading opens a block above", view.blocks[0].type === "p" && view.blocks[1].type === "h1", view.blocks.slice(0, 2));

    view.focusBlock(1, 0, cx);
    await wait(cx, 50);
    await key("backspace");
    check("Backspace at a heading's start makes it a paragraph", view.blocks[1].type === "p", view.blocks[1]);

    // The @ menu on the last line of a long note opens upward, inside the view.
    view.blocks = parse(Array.from({ length: 80 }, (_, k) => `line ${k}`).join("\n\n"));
    view.syncFields();
    view.focusBlock(view.blocks.length - 1, null, cx);
    view.scroll.scroll_to_item(view.blocks.length - 1);
    await wait(cx, 150);
    await type(" @");
    await wait(cx, 150);
    cx.notify();
    await wait(cx, 100);
    const y = view.scroll.offset().y, viewH = view.scroll.viewport_size().height, at = view.menuAt;
    check("@ on the last line opens the menu above it, inside the view",
      at && at.top < at.lineTop && at.top >= y && at.top + at.height <= y + viewH, { y, viewH, at });
    await key("escape");

    // Selecting across blocks and copying them as markdown.
    view.blocks = parse("# Title\n\n- one\n- two\n\nlast\n");
    view.syncFields();
    view.focusBlock(1, 0, cx);
    await wait(cx, 50);
    await key("seldown");
    await key("seldown");
    let copied = null;
    const wcx = Object.create(cx); wcx.write_to_clipboard = (t) => { copied = t; };
    view.act(view.focusId, "copy", wcx);
    check("Shift-Down selects blocks, Cmd-C copies them as markdown", view.selRange().join() === "1,2" && copied === "- one\n- two", { sel: view.sel, copied });
    await key("backspace");
    check("Backspace deletes the selected blocks", !view.sel && view.blocks.length === 2, view.blocks.map((b) => b.text));

    // Folding a heading hides its section, which stays in the note.
    const outline = "# One\n\n- a\n\n## Sub\n\n- b\n\n# Two\n\nlast\n";
    view.blocks = parse(outline);
    view.changed(cx);
    view.focusBlock(0, 0, cx);
    await wait(cx, 50);
    await key("check");
    check("Cmd-Enter folds a heading and the note keeps its section", view.blocks[0].folded && body() === outline, body());
    await key("down");
    check("Down skips a folded section", view.indexOf(view.focusId) === 4, view.indexOf(view.focusId));
    view.focusBlock(3, 0, cx);
    check("moving the caret into a folded section unfolds it", !view.blocks[0].folded, view.blocks[0]);

    // Web links: a bare address becomes a link once you type past it, a [label](url) at once.
    view.blocks = [block("p")];
    view.syncFields();
    view.focusBlock(0, 0, cx);
    await wait(cx, 50);
    await type("see https://herdr.dev/docs");
    check("a bare address being typed stays text", !(st().content().tokens ?? []).length, st().content().tokens);
    await type(" and [the site](https://herdr.dev) and file:///tmp/a.txt and [b](file:///tmp/b.txt) and ~/Work/c.html. ");
    const urls = (st().content().tokens ?? []).map((s) => s.token.text);
    check("web links become link tokens", urls.includes("https://herdr.dev/docs") && urls.includes("[the site](https://herdr.dev)"), urls);
    check("file links become link tokens", urls.includes("file:///tmp/a.txt") && urls.includes("[b](file:///tmp/b.txt)") && urls.includes("~/Work/c.html"), urls);

    // The file changing while you type (an agent's edit) merges into yours.
    view.blocks = parse("# Merge\n\n- [ ] item\n- other\n");
    view.syncFields();
    view.changed(cx);
    view.saveTask?.cancel();
    await view.save(cx);
    const item = view.blocks[1];
    view.focusBlock(1, null, cx);
    await wait(cx, 50);
    await type(" edited");
    const disk = view.disk;
    await writeTextFile(view.path, disk.replace("- [ ] item\n", "- [ ] item\n  - an agent's finding\n").replace("- other\n", "- other\n- [ ] agent's new item\n"), disk);
    await wait(cx, 2000);
    check("an agent's edit while you type merges with yours", !view.conflict
      && view.body === "# Merge\n\n- [ ] item edited\n  - an agent's finding\n- other\n- [ ] agent's new item\n", { conflict: view.conflict, body: view.body });
    check("the block you're typing in keeps its field and caret", view.blocks[1] === item && view.focusId === item.id
      && st().selected_range().start === st().value().length, { focus: view.focusId, item: item.id });
    const onDisk = await readTextFile(view.path);
    check("the merged note is saved", onDisk.endsWith(view.body), onDisk);

    // The brief a new agent gets when started from a nested to-do.
    view.blocks = parse([
      "# Checkout revamp", "", "## Payments", "",
      "- [ ] Support Apple Pay",
      "  - [ ] fix the redirect after 3DS",
      "    - happens only on Safari",
      "    - see the sandbox logs",
      "- [ ] refunds", "",
    ].join("\n"));
    view.syncFields();
    const nested = view.blocks.findIndex((b) => b.text.startsWith("fix the redirect"));
    const brief = view.brief(nested, "fix the redirect after 3DS");
    check("a new agent's brief has the line, its section, its parent and what's under it",
      brief.startsWith("fix the redirect after 3DS") && brief.includes("Section: Checkout revamp › Payments")
      && brief.includes("Part of: Support Apple Pay") && brief.includes("- happens only on Safari")
      && !brief.includes("refunds"), brief);

    // An unnamed new tab gets a few words from Haiku, and its links in the note take them.
    const named = await haikuName("fix the redirect after 3DS on Safari").catch((e) => `error: ${e}`);
    check("Haiku names a tab in a few lowercase words", /^[\p{Ll}\p{N}][\p{Ll}\p{N} ']*$/u.test(named) && named.split(" ").length <= 4, named);
    view.blocks = parse("- [ ] fix it [Claude Code](herdr://tab/tbSELFTEST) and more\n");
    view.syncFields();
    view.focusBlock(0, view.blocks[0].text.length, cx);
    await wait(cx, 50);
    view.relink("tbSELFTEST", "Safari Redirect Fix", cx);
    check("a named tab's links take its name, caret kept at the end", view.body.includes("[Safari Redirect Fix](herdr://tab/tbSELFTEST) and more")
      && st().selected_range().start === st().value().length, { body: view.body, caret: st().selected_range(), len: st().value().length });

    // Dated notes: + Note starts today's note and, with the box ticked, moves this one's open to-dos,
    // which leaves the ticked ones and a line saying where they went; an older note stays open for its space.
    const space = spaces().find((s) => s.active);
    const first = view.path;
    view.blocks = parse(["# Old", "", "- [x] shipped", "- [ ] fix rounding", "  - found it", "- [ ] tax export", ""].join("\n"));
    view.changed(cx);
    view.saveTask?.cancel();
    await view.save(cx);
    await view.scan();
    const ticked = view.moveTodos;
    view.moveTodos = true;
    view.create(space, cx);
    await until(cx, () => view.path !== first && !view.loading);
    const created = view.path;
    check("+ Note opens a note named for today", /session-notes-selftest-\d{4}-\d{2}-\d{2}\.md$/.test(created ?? ""), created);
    await until(cx, () => view.body.includes("fix rounding"));
    view.moveTodos = ticked;
    await wait(cx, 900);
    check("...and brings the open to-dos, with the line under one", view.body.includes("- [ ] fix rounding\n  - found it\n- [ ] tax export"), view.body);
    const old = await readTextFile(first);
    check("the old note keeps the ticked one and says where the rest went",
      old.includes("- [x] shipped") && !old.includes("fix rounding") && old.includes("Moved the open to-dos"), old);
    check("the new note is the newest", view.index.get(space.id) === created, view.index.get(space.id));
    view.openNote(first, cx);
    await until(cx, () => view.path === first);
    view.switchTo(space, cx);
    await until(cx, () => !view.loading);
    check("an older note you opened stays open for its space", view.path === first, view.path);
    view.openNote(created, cx);
    await until(cx, () => view.path === created);
    check("opening the newest forgets the older choice", !view.chosen.has(space.id), [...view.chosen]);
  } catch (e) {
    results.push({ step: "crash", ok: false, got: `${e}\n${e?.stack ?? ""}` });
  }
  // Save now, so a test that rewrites the file next doesn't meet unsaved edits.
  view.saveTask?.cancel();
  await view.save(cx);
  cx.notify();
  await finish();
}
