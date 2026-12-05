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
        self.assertIn("- [x] fix rounding", self.body("acme-2026-12-01.md"))

    def test_check_refuses_text_found_in_two_notes(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", f"# Thu\n\n- [ ] fix rounding again {ME}\n")
        r = self.run_("check", "fix rounding", ok=False)
        self.assertNotEqual(r.returncode, 0)
        self.assertIn("2 notes", r.stderr)
        self.run_("check", "fix rounding again")
        self.assertIn("- [x] fix rounding again", self.body("acme-2026-12-04.md"))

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

    def test_undo_restores_the_note_edited_last(self):
        self.note("acme-2026-12-01.md", f"# Mon\n\n- [ ] fix rounding {ME}\n")
        self.note("acme-2026-12-04.md", "# Thu\n")
        self.run_("check", "fix rounding")
        time.sleep(1.1)  # copies are named by the second
        self.run_("add", "- [ ] later")
        self.run_("undo")
        self.assertNotIn("later", self.body("acme-2026-12-04.md"))
        self.assertIn("- [x] fix rounding", self.body("acme-2026-12-01.md"))


if __name__ == "__main__":
    unittest.main()
