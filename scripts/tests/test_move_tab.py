import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, call

move = runpy.run_path(str(Path(__file__).resolve().parents[2] / "mods/session-notes/move_tab.py"))["move"]


class MoveTab(unittest.TestCase):
    def setUp(self):
        self.tab = {"id": "tab", "name": "work", "root": {"children": [
            {"content": {"terminal": "t1"}},
            {"children": [{"content": {"terminal": "t2"}}, {"content": {"mod": "files"}}]},
        ]}}
        self.spaces = [{"id": "a", "tabs": [self.tab]}, {"id": "b", "tabs": [{"id": "other"}]}]
        self.snapshot = {"version": 17, "value": {"spaces": self.spaces}}
        self.rpc = Mock(return_value=self.snapshot)

    def test_move_split_and_keep_other_tabs(self):
        self.spaces[0]["tabs"].append({"id": "stay"})
        move(self.rpc, "a", "b", "tab", "")
        self.assertEqual(self.spaces[0]["tabs"], [{"id": "stay"}])
        self.assertEqual(self.spaces[1]["tabs"], [{"id": "other"}, self.tab])
        self.assertEqual(self.rpc.call_args_list, [
            call("doc.get", name="herdr-app"),
            call("doc.set", name="herdr-app", **self.snapshot),
            call("terminal.label", terminal="t1", labels={"herdr.space": "b"}),
            call("terminal.label", terminal="t2", labels={"herdr.space": "b"}),
        ])

    def test_last_tab_on_remote(self):
        move(self.rpc, "dev/a", "dev/b", "dev/tab", "dev")
        self.assertEqual([s["id"] for s in self.spaces], ["b"])
        self.rpc.assert_any_call("doc.set", name="herdr-app", on="dev", **self.snapshot)
        self.rpc.assert_any_call("terminal.label", terminal="dev/t2", labels={"herdr.space": "b"})

    def test_reject_invalid_drops(self):
        for dest in ["a", "dev/b", "missing"]:
            with self.assertRaises(ValueError):
                move(self.rpc, "a", dest, "tab", "")
        self.assertEqual(self.rpc.call_args_list, [call("doc.get", name="herdr-app")])

    def test_conflict_leaves_labels_alone(self):
        self.rpc.side_effect = [self.snapshot, RuntimeError("conflict")]
        with self.assertRaisesRegex(RuntimeError, "conflict"):
            move(self.rpc, "a", "b", "tab", "")
        self.assertEqual(self.rpc.call_count, 2)
