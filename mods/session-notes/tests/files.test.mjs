import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
import { openTasks, parse } from "../blocks.js";
import { io } from "./fixtures/native.mjs";
register("./fixtures/loader.mjs", import.meta.url);
const { default: Notes } = await import("../main.js");

function editor() {
  const files = new Map([["today", "# Today\n"], ["yesterday", "- [ ] todo\n"]]);
  io.messages = [];
  io.read = (path) => files.get(path);
  io.write = (path, text, expected) => {
    if (files.get(path) !== expected) throw new Error("stale");
    files.set(path, text);
  };
  const cx = {
    notify() {},
    spawn(fn) { this.pending = fn(this); },
    timer: { after() { return { cancel() {} }; } },
  };
  const view = Object.assign(new Notes(), {
    path: "today", spaceId: "a", drafts: new Map(), notes: [], dirty: false,
    syncFields() {}, releaseFields() {}, scan() {}, follow() {},
  });
  view.setText(files.get("today"));
  return { view, files, cx };
}

test("ready counts ignore older #keep copies but retain ordinary tasks", () => {
  const { view } = editor();
  view.index = new Map([["a", "today"]]);
  const ready = (path, body) => view.currentTasks({ path, space: "a", tasks: openTasks(parse(body)) })
    .filter((x) => x.ready).map((x) => x.text);
  assert.deepEqual(ready("yesterday", "- [?] older\n- [?] review #keep\n"), ["older"]);
  assert.deepEqual(ready("today", "- [?] review #keep\n"), ["review #keep"]);
  assert.deepEqual(ready("today", "- [x] review #keep\n"), []);
});

test("typing during a save leaves newer edits pending", async () => {
  const { view, cx } = editor();
  const write = Promise.withResolvers();
  io.write = () => write.promise;
  view.body = "first";
  view.dirty = true;
  const saving = view.save(cx);
  view.body = "second";
  write.resolve();
  await saving;
  assert.equal(view.disk, "first");
  assert.equal(view.dirty, true);
  assert.ok(view.saveTask);
});

test("a delayed write cannot reset a different note", async () => {
  const { view, cx } = editor();
  const write = Promise.withResolvers();
  io.write = () => write.promise;
  view.dirty = true;
  const saving = view.save(cx);
  await view.load("yesterday");
  view.dirty = true;
  write.resolve();
  await saving;
  assert.equal(view.disk, "- [ ] todo\n");
  assert.equal(view.dirty, true);
});

test("moving to-dos saves the new copy before removing the old one", async () => {
  const { view, files, cx } = editor();
  const write = io.write;
  io.write = (path, ...args) => {
    if (path === "yesterday") assert.match(files.get("today"), /- \[ \] todo/);
    write(path, ...args);
  };
  await view.moveOpen({ path: "yesterday" }, cx);
  assert.match(files.get("today"), /- \[ \] todo/);
  assert.doesNotMatch(files.get("yesterday"), /- \[ \] todo/);
});

test("failed destination write leaves the original intact", async () => {
  const { view, files, cx } = editor();
  const write = io.write;
  io.write = (path, ...args) => {
    if (path === "today") throw new Error("disk full");
    write(path, ...args);
  };
  await view.moveOpen({ path: "yesterday" }, cx);
  assert.equal(files.get("yesterday"), "- [ ] todo\n");
  assert.equal(view.saveError, "disk full");
  assert.equal(view.dirty, true);
  assert.equal(io.messages.length, 1);
});

test("failed saves survive switching spaces and returning to the note", async () => {
  const { view, cx } = editor();
  io.write = () => { throw new Error("disk full"); };
  view.body = "draft";
  view.dirty = true;
  view.pathFor = () => "yesterday";
  view.switchTo({ id: "b" }, cx);
  await cx.pending;
  assert.equal(view.body, "- [ ] todo\n");
  await view.load("today");
  assert.equal(view.body, "draft");
  assert.equal(view.conflict, "# Today\n");
  assert.equal(view.dirty, true);
});
