import json
import runpy
import os
import subprocess
import shutil
import tempfile
import unittest
from pathlib import Path

usage = runpy.run_path(str(Path(__file__).resolve().parents[2] / "mods/session-notes/usage.py"))
latest, rows = usage["latest"], usage["rows"]


def window(minutes):
    return dict(window_minutes=minutes, used_percent=4.5, resets_at=2000)


class UsageTests(unittest.TestCase):
    def test_windows(self):
        limits = dict(primary=window(300), secondary=window(10080))
        self.assertEqual([r["label"] for r in rows(limits, 1000)], ["5h", "Weekly"])
        self.assertEqual(rows(dict(primary=window(1440)), 1000)[0]["label"], "Daily")
        self.assertEqual(rows(limits, 2000), [])
        self.assertEqual(rows(dict(primary={}, secondary=None), 1000), [])

    @unittest.skipUnless(shutil.which("jq"), "Claude status line requires jq")
    def test_claude_status_line(self):
        script = Path(__file__).resolve().parents[1] / "claude-usage.sh"
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            def send(payload):
                subprocess.run(["sh", script], input=json.dumps(payload), text=True,
                               env=dict(os.environ, CLAUDE_CONFIG_DIR=root), check=True)

            self.assertEqual(usage["claude_limits"](home), {})
            send({"cwd": "private", "rate_limits": {
                "five_hour": {"used_percentage": 0, "resets_at": 1500},
                "seven_day": {"used_percentage": 4.5, "resets_at": 2000}}})
            send({})  # A new session may not have a report yet.
            limits = usage["claude_limits"](home)
            self.assertEqual(limits, dict(primary=dict(window(300), used_percent=0, resets_at=1500),
                                          secondary=window(10080)))
            self.assertEqual([r["label"] for r in rows(limits, 1600)], ["Weekly"])
            (home / "herdr-usage.json").write_text("{")
            self.assertEqual(usage["claude_limits"](home), {})

    def test_latest_report_across_sessions(self):
        def event(day, kind="codex"):
            return json.dumps(dict(type="event_msg", timestamp=f"2026-12-{day}T00:00:00Z",
                payload=dict(type="token_count", rate_limits=dict(limit_id=kind, primary=window(day))))) + "\n"

        with tempfile.TemporaryDirectory() as root:
            sessions = Path(root)
            self.assertEqual(latest(sessions), {})
            day = sessions / "2026/12/10"
            day.mkdir(parents=True)
            (day / "rollout-a.jsonl").write_text(event(12) + event(13, "other") + '{"type":"token_count"')
            (day / "rollout-b.jsonl").write_text(event(10) + event(11))
            self.assertEqual(latest(sessions)["primary"], window(12))
