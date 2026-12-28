"""session-note with dated notes, outside the app: python3 -m unittest discover scripts/tests

Each test gets its own notes folder and stand-in `hc` / `herdr-app` commands that say this
terminal is tab tbME in space spA, so nothing touches the real app or ~/notes.
"""
import os, subprocess, tempfile, textwrap, time, unittest

SCRIPT = os.path.join(os.path.dirname(__file__), "..", "session-note")
ME = "[me](herdr://tab/tbME)"


class SessionNote(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = self.tmp.name
        self.notes = os.path.join(root, "notes")
        self.dir = os.path.join(self.notes, "repo")
        os.makedirs(self.dir)
        bin_ = os.path.join(root, "bin")
        os.makedirs(bin_)
        fake = {
            "hc": '[ "$1" = get ] && echo \'{"labels":{"herdr.space":"spA","herdr.tab":"tbME"},"title":"me"}\'',
            "herdr-app": 'echo \'{"spaces":[{"id":"spA","name":"acme","tabs":[{"id":"tbME","name":"me"}]}]}\'',
        }
        for name, body in fake.items():
            p = os.path.join(bin_, name)
            with open(p, "w") as fh:
                fh.write(f"#!/bin/sh\n{body}\n")
            os.chmod(p, 0o755)
        self.env = {**os.environ, "PATH": f"{bin_}:{os.environ['PATH']}", "SESSION_NOTES_DIR": self.notes,
                    "HC_TERMINAL_ID": "t1", "HOME": root}

    def tearDown(self):
        self.tmp.cleanup()

    def note(self, name, body, space="spA", mtime=None):
        p = os.path.join(self.dir, name)
        with open(p, "w") as fh:
            fh.write(f"---\nherdr-space: {space}\n---\n" + textwrap.dedent(body).lstrip("\n"))
        if mtime:
            os.utime(p, (mtime, mtime))
        return p

    def body(self, name):
        with open(os.path.join(self.dir, name)) as fh:
            return fh.read().split("---\n", 2)[2]

    def run_(self, *args, ok=True):
        r = subprocess.run([SCRIPT, *args], capture_output=True, text=True, env=self.env)
        if ok:
            self.assertEqual(r.returncode, 0, r.stderr)
        return r

    def test_newest_note_is_by_date_then_number_not_file_time(self):
        self.note("acme-2026-12-03-2.md", "# second\n", mtime=time.time() - 9000)
        self.note("acme-2026-12-03.md", "# first\n")
        self.note("acme-2026-12-01.md", "# older\n")
        self.note("acme.md", "# undated\n", mtime=time.time() - 30 * 86400)
        self.note("other-2026-12-09.md", "# other space\n", space="spB")
        self.assertTrue(self.run_("path").stdout.strip().endswith("acme-2026-12-03-2.md"))
        self.assertIn("# second", self.run_("show").stdout)

    def test_mine_shows_this_tabs_parts_from_every_note_newest_first(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [x] old work {ME}\n  - what I found\n- [ ] someone else's\n")
        self.note("acme-2026-12-03.md", f"# Wed\n\n- [ ] new work {ME}\n")
        self.note("acme-2026-12-04.md", "# Thu\n\n- [ ] unrelated\n")
        out = self.run_("mine").stdout
        self.assertLess(out.index("new work"), out.index("old work"))
        self.assertIn("what I found", out)
        self.assertNotIn("someone else's", out)
        self.assertNotIn("unrelated", out)
        self.assertIn("acme-2026-12-01.md (version", out)

    def test_check_finds_its_todo_in_an_older_note(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", "# Thu\n")
        self.run_("check", "fix rounding")
        self.assertIn("- [?] fix rounding", self.body("acme-2026-12-01.md"))

    def test_check_refuses_text_found_in_two_notes(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", f"# Thu\n\n- [ ] fix rounding again {ME}\n")
        r = self.run_("check", "fix rounding", ok=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("2 notes", r.stderr)
        self.run_("check", "fix rounding again")
        self.assertIn("- [?] fix rounding again", self.body("acme-2026-12-04.md"))

    def test_lines_in_older_notes_that_dont_link_the_tab_are_left_alone(self):
        self.note("acme-2026-12-01.md", "# Mon\n\n- [ ] someone else's\n")
        self.note("acme-2026-12-04.md", "# Thu\n")
        r = self.run_("check", "someone else's", ok=False)
        self.assertIn("no line contains", r.stderr)

    def test_add_goes_to_the_newest_note_or_under_its_item(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", "# Thu\n")
        self.run_("add", "- found it", "--under", "fix rounding")
        self.assertIn("- [ ] fix rounding", self.body("acme-2026-12-01.md"))
        self.assertIn("  - found it", self.body("acme-2026-12-01.md"))
        self.run_("add", "- [ ] next thing")
        self.assertIn("- [ ] next thing — [me](herdr://tab/tbME)", self.body("acme-2026-12-04.md"))

    def test_status_replaces_the_last_one_and_leaves_other_lines(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n  - only on Safari\n- [ ] other\n")
        self.run_("status", "fix rounding", "found it\n- in tax.ts\n- and cart.ts", "--next", "Sean picks a fix")
        self.assertIn(f"{ME}\n  - Status: found it\n    - in tax.ts\n    - and cart.ts\n  - [ ] Next: Sean picks a fix\n"
                      "  - only on Safari\n- [ ] other\n", self.body("acme-2026-12-01.md"))
        self.run_("status", "fix rounding", "- pushed\n- deployed")
        self.assertIn(f"{ME}\n  - Status:\n    - pushed\n    - deployed\n  - only on Safari\n- [ ] other\n",
                      self.body("acme-2026-12-01.md"))

    def test_a_next_step_keeps_its_tick_when_given_again(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.run_("status", "fix rounding", "found it", "--next", "fix it", "--next", "deploy")
        self.run_("check", "Next: fix it")
        self.run_("status", "fix rounding", "fixed", "--next", "fix it", "--next", "deploy")
        self.assertIn("  - [x] Next: fix it\n  - [ ] Next: deploy\n", self.body("acme-2026-12-01.md"))

    def test_a_keep_line_copied_across_notes_means_the_newest(self):
        for day in ("01", "04"):
            self.note(f"acme-2026-12-{day}.md", f"# Links #keep\n\n- PRs {ME}\n\n# Day {day}\n")
        self.run_("replace", "- PRs", "- Merged PRs")
        self.assertIn("- Merged PRs", self.body("acme-2026-12-04.md"))
        self.assertIn("- PRs", self.body("acme-2026-12-01.md"))

    def test_mine_says_what_a_nested_todo_is_part_of(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] checkout\n  - [ ] fix rounding {ME}\n")
        self.assertIn("(part of: checkout)\n  - [ ] fix rounding", self.run_("mine").stdout)

    def test_undo_restores_the_note_edited_last(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", "# Thu\n")
        self.run_("check", "fix rounding")
        self.run_("add", "- [ ] later")
        self.run_("undo")
        self.assertNotIn("later", self.body("acme-2026-12-04.md"))
        self.assertIn("- [?] fix rounding", self.body("acme-2026-12-01.md"))

    def test_repeated_undo_walks_back_through_rapid_edits(self):
        name = "acme-2026-12-04.md"
        self.note(name, "# Original\n")
        self.run_("add", "one")
        self.run_("add", "two")
        self.run_("undo")
        self.assertEqual(self.body(name), "# Original\n\none\n")
        self.run_("undo")
        self.assertEqual(self.body(name), "# Original\n")
        self.assertNotEqual(self.run_("undo", ok=False).returncode, 0)
        self.assertEqual(self.run_("history").stdout.count("-undo.md"), 2)

    def test_history_distinguishes_notes_with_the_same_filename(self):
        name = "acme-2026-12-04.md"
        self.note(name, "# First\n")
        os.mkdir(os.path.join(self.dir, "second"))
        self.note("second/" + name, "# Second\n" + ME + "\n")
        self.run_("replace", "First", "Updated")
        self.run_("undo")
        self.assertEqual(self.body(name), "# First\n")
        self.assertEqual(self.body("second/" + name), "# Second\n" + ME + "\n")

    def test_legacy_history_excludes_another_space(self):
        name = "acme-2026-12-04.md"
        self.note(name, "# Current\n")
        folder = "../.history/acme-2026-12-04"
        os.makedirs(os.path.join(self.dir, folder))
        self.note(folder + "/old.md", "# Before\n")
        self.note(folder + "/wrong.md", "# Other\n", space="spB")
        self.assertNotIn("wrong.md", self.run_("history").stdout)
        self.run_("undo")
        self.assertEqual(self.body(name), "# Before\n")

    def test_partial_tab_and_terminal_ids_never_match(self):
        self.note("acme-2026-12-01.md", "- [ ] private [other](herdr://tab/tbME2) [term](herdr://terminal/t10)\n")
        self.note("acme-2026-12-04.md", "# New\n")
        self.assertNotIn("private", self.run_("mine").stdout)
        self.assertNotEqual(self.run_("check", "private", ok=False).returncode, 0)

    def test_stale_edits_preserve_contents_and_history(self):
        name = "acme-2026-12-04.md"
        self.note(name, "- [ ] original\n")
        old = self.run_("show").stdout.split("version ")[1].split(")")[0]
        self.run_("add", "new", "--version", old)
        r = self.run_("check", "original", "--version", old, ok=False)
        self.assertEqual(r.returncode, 2)
        self.assertEqual(self.body(name), "- [ ] original\n\nnew\n")
        self.assertEqual(len(self.run_("history").stdout.splitlines()), 1)

    def test_failed_add_under_does_not_create_a_note(self):
        r = self.run_("add", "detail", "--under", "missing", ok=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertNotEqual(self.run_("path", ok=False).returncode, 0)

    def test_concurrent_edits_with_one_version_have_one_winner(self):
        name = "acme-2026-12-04.md"
        self.note(name, "# Original\n")
        version = self.run_("show").stdout.split("version ")[1].split(")")[0]
        workers = [subprocess.Popen([SCRIPT, "add", f"change {i}", "--version", version],
                                   stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=self.env)
                   for i in range(5)]
        for worker in workers:
            worker.communicate(timeout=10)
        self.assertEqual(sorted(w.returncode for w in workers), [0, 2, 2, 2, 2])
        self.assertEqual(self.body(name).count("change"), 1)
        self.assertEqual(len(self.run_("history").stdout.splitlines()), 1)

    def test_missing_option_values_report_an_error_without_writing(self):
        for args in [("check", "todo", "--version"), ("replace", "a", "b", "--version"),
                     ("add", "item", "--under"), ("add", "item", "--version", "")]:
            with self.subTest(args=args):
                result = self.run_(*args, ok=False)
                self.assertIn("needs a value", result.stderr)
                self.assertNotIn("Traceback", result.stderr)
        self.assertNotEqual(self.run_("path", ok=False).returncode, 0)


if __name__ == "__main__":
    unittest.main()
