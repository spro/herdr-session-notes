"""Read Codex and Claude's last reported account limits without sending session text to the UI."""
import heapq
import json
import os
import time
from datetime import datetime
from pathlib import Path


def latest(sessions):
    # A resumed session can live under an old date. Bound reads even for long chats.
    def files():
        for path in sessions.glob("*/*/*/rollout-*.jsonl"):
            try:
                yield path.stat().st_mtime, path
            except OSError:
                continue

    newest, limits = "", {}
    for _, path in heapq.nlargest(6, files()):
        try:
            with path.open("rb") as f:
                f.seek(max(0, os.fstat(f.fileno()).st_size - 512 * 1024))
                lines = f.read(512 * 1024).splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            if b'"token_count"' not in line:
                continue
            try:
                event = json.loads(line)
            except (ValueError, UnicodeError):
                continue
            if not isinstance(event, dict) or event.get("type") != "event_msg":
                continue
            payload = event.get("payload")
            if not isinstance(payload, dict) or payload.get("type") != "token_count":
                continue
            rates = payload.get("rate_limits")
            if not isinstance(rates, dict) or rates.get("limit_id", "codex") != "codex":
                continue
            stamp = event.get("timestamp")
            if isinstance(stamp, str) and stamp > newest:
                newest, limits = stamp, rates
            break
    return limits


def rows(limits, now):
    result = []
    for key in ("primary", "secondary"):
        window = limits.get(key)
        if not isinstance(window, dict):
            continue
        minutes, used, reset = (window.get(k) for k in ("window_minutes", "used_percent", "resets_at"))
        if type(minutes) is not int or minutes <= 0 or type(used) not in (int, float) or not 0 <= used <= 100:
            continue
        if type(reset) is not int or not now < reset < 253402300800:
            continue
        label = {1440: "Daily", 10080: "Weekly"}.get(minutes, f"{minutes // 60}h" if minutes % 60 == 0 else f"{minutes}m")
        result.append({"label": label, "used": used, "reset": datetime.fromtimestamp(reset).strftime("%a %b %d, %H:%M")})
    return result


def claude_limits(home):
    try:
        limits = json.loads((home / "herdr-usage.json").read_text())
        return limits if isinstance(limits, dict) else {}
    except (OSError, ValueError):
        return {}


if __name__ == "__main__":
    codex = Path(os.environ.get("CODEX_HOME") or "~/.codex").expanduser()
    claude = Path(os.environ.get("CLAUDE_CONFIG_DIR") or "~/.claude").expanduser()
    now = time.time()
    print(json.dumps({"Codex": rows(latest(codex / "sessions"), now),
                      "Claude": rows(claude_limits(claude), now)}))
