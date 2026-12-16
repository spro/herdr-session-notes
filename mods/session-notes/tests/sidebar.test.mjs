import { register } from "node:module";
import { test } from "node:test";
import assert from "node:assert/strict";
register("./fixtures/loader.mjs", import.meta.url);
const { default: Notes } = await import("../main.js");

const first = { id: "a" }, last = { id: "c" };
const space = { id: "s", tabs: [first, { id: "b", settled: true }, last] };

test("sidebar drops use full tab positions and show the landing edge", () => {
  const view = new Notes();
  view.press = { id: space.id, tab: first.id };
  assert.deepEqual(view.tabDrop(space, last), { index: 3, below: true });
  view.press.tab = last.id;
  assert.deepEqual(view.tabDrop(space, first), { index: 1, below: false });
});

test("only a different tab in the same space triggers a reorder", () => {
  const view = new Notes();
  view.press = { id: space.id, tab: first.id };
  assert.equal(view.tabDrop(space, first), null);
  assert.equal(view.tabDrop({ ...space, id: "other" }, last), null);
  assert.equal(view.tabDrop({ ...space, tabs: [last] }, last), null);
  view.press = { id: space.id };
  assert.equal(view.tabDrop(space, last), null);
});
