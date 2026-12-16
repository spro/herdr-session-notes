"""Move a whole tab between spaces on one machine. Herdr's tab.move only reorders."""
import json
import subprocess
import sys


def terminals(node):
    terminal = node.get("content", {}).get("terminal")
    if terminal:
        yield terminal
    for child in node.get("children", []):
        yield from terminals(child)


def move(call, source, target, tab, machine):
    prefix = machine + "/" if machine else ""
    if source == target or any(x.rpartition("/")[0] != machine for x in (source, target, tab)):
        raise ValueError("Choose another space on the same machine.")
    source, target, tab = (x[len(prefix):] for x in (source, target, tab))
    doc = {"name": "herdr-app"}
    if machine:
        doc["on"] = machine
    snapshot = call("doc.get", **doc)
    spaces = snapshot["value"]["spaces"]
    origin = next((s for s in spaces if s["id"] == source), None)
    dest = next((s for s in spaces if s["id"] == target), None)
    item = next((t for t in origin["tabs"] if t["id"] == tab), None) if origin else None
    if not item or not dest:
        raise ValueError("The tab or space has changed. Try dragging again.")
    addresses = list(terminals(item["root"]))
    origin["tabs"].remove(item)
    dest["tabs"].append(item)
    if not origin["tabs"]:
        spaces.remove(origin)
    # Core rejects a stale version. Never relabel terminals before the move commits.
    call("doc.set", **doc, **snapshot)
    failed = []
    for address in addresses:
        try:
            call("terminal.label", terminal=prefix + address, labels={"herdr.space": target})
        except RuntimeError:
            failed.append(address)
    if failed:
        raise RuntimeError("Tab moved, but couldn't update space labels for " + ", ".join(failed))


def main():
    with subprocess.Popen(["hc", "connect"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as core:
        def call(method, **params):
            request = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params}
            core.stdin.write(json.dumps(request).encode() + b"\n")
            core.stdin.flush()
            reply = json.loads(core.stdout.readline())
            if "error" in reply:
                raise RuntimeError(reply["error"]["message"])
            return reply["result"]

        move(call, *sys.argv[1:])


if __name__ == "__main__":
    try:
        main()
    except (OSError, RuntimeError, ValueError, KeyError, TypeError) as error:
        sys.exit(str(error))
