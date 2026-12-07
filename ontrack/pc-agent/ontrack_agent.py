#!/usr/bin/env python3
"""OnTrack PC agent.

Runs on your computer and answers the OnTrack phone app when it asks
"is an editing app (or any app you chose) open right now?".

The phone and this agent talk through an ntfy relay channel (https://ntfy.sh by
default). Only standard-library Python is needed (Python 3.8+), on Windows,
macOS or Linux.

    python ontrack_agent.py --server https://ntfy.sh --topic ontrack-xxxxxxxx

Other commands:
    python ontrack_agent.py --list                 # show every running program name
    python ontrack_agent.py --check premiere,resolve  # test keywords locally
"""

import argparse
import json
import platform
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request

MAX_CHECK_AGE_SEC = 120
USER_AGENT = "ontrack-agent/1.0"


def list_processes():
    """Return the names of running programs (deduplicated)."""
    system = platform.system()
    names = []
    if system == "Windows":
        out = subprocess.run(
            ["tasklist", "/fo", "csv", "/nh"],
            capture_output=True, text=True, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout
        for line in out.splitlines():
            if line.startswith('"'):
                names.append(line.split('","')[0].strip('"'))
    else:
        out = subprocess.run(["ps", "-axo", "comm="], capture_output=True, text=True, check=False).stdout
        for line in out.splitlines():
            line = line.strip()
            if line:
                # macOS gives full paths like /Applications/DaVinci Resolve.app/Contents/MacOS/Resolve
                names.append(line)
    seen, result = set(), []
    for n in names:
        if n.lower() not in seen:
            seen.add(n.lower())
            result.append(n)
    return result


def pretty_name(proc):
    """Shorten macOS bundle paths to the app name ("DaVinci Resolve")."""
    if ".app/" in proc:
        return proc.split(".app/")[0].rsplit("/", 1)[-1]
    return proc.rsplit("/", 1)[-1].rsplit("\\", 1)[-1]


def match_apps(process_names, keywords):
    """Process names containing any keyword (case-insensitive). Mirrors lib.js matchApps."""
    kws = [k.lower().strip() for k in keywords if k and k.strip()]
    found = []
    for p in process_names:
        low = p.lower()
        if any(k in low for k in kws):
            name = pretty_name(p)
            if name not in found:
                found.append(name)
    return found


def build_reply(message, process_names, host, now=None):
    """Return the status reply for a phone 'check' message, or None to ignore it."""
    now = time.time() if now is None else now
    if not isinstance(message, dict) or message.get("kind") != "check":
        return None
    sent = message.get("ts")
    if isinstance(sent, (int, float)) and abs(now - sent / 1000.0) > MAX_CHECK_AGE_SEC:
        return None  # stale request replayed from the relay's cache
    keywords = message.get("apps") or []
    if not isinstance(keywords, list):
        return None
    keywords = [str(k)[:60] for k in keywords[:50]]
    return {
        "kind": "status",
        "re": str(message.get("id", ""))[:40],
        "host": host,
        "running": match_apps(process_names, keywords),
        "process_count": len(process_names),
        "ts": int(now * 1000),
    }


def parse_event(line):
    """Turn one ntfy JSON line into our message dict (or None)."""
    try:
        event = json.loads(line)
    except ValueError:
        return None
    if event.get("event") != "message":
        return None
    try:
        return json.loads(event.get("message", ""))
    except ValueError:
        return None


def publish(base, payload):
    req = urllib.request.Request(
        base, data=json.dumps(payload).encode(), method="POST",
        headers={"User-Agent": USER_AGENT},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        resp.read()


def serve(server, topic):
    base = f"{server.rstrip('/')}/{topic}"
    host = socket.gethostname()
    print(f"OnTrack agent running on {host}. Listening on {base}")
    print("Leave this window open (or set it to start with your computer). Ctrl+C to stop.")
    while True:
        try:
            req = urllib.request.Request(f"{base}/json", headers={"User-Agent": USER_AGENT})
            # ntfy sends a keepalive at least every 45 s, so a 90 s read timeout means the stream died.
            with urllib.request.urlopen(req, timeout=90) as stream:
                print(time.strftime("%H:%M:%S"), "connected")
                for raw in stream:
                    msg = parse_event(raw.decode("utf-8", "replace"))
                    reply = build_reply(msg, list_processes(), host) if msg else None
                    if reply is None:
                        continue
                    publish(base, reply)
                    shown = ", ".join(reply["running"]) or "none of the requested apps"
                    print(time.strftime("%H:%M:%S"), f"phone asked -> {shown}")
        except KeyboardInterrupt:
            print("Stopped.")
            return
        except (urllib.error.URLError, OSError, TimeoutError) as e:
            print(time.strftime("%H:%M:%S"), f"connection lost ({e}); retrying in 5 s")
            time.sleep(5)


def main(argv=None):
    ap = argparse.ArgumentParser(description="OnTrack PC agent")
    ap.add_argument("--server", default="https://ntfy.sh", help="relay server (same as in the phone app)")
    ap.add_argument("--topic", help="private channel name (copy it from the phone app)")
    ap.add_argument("--list", action="store_true", help="print running program names and exit")
    ap.add_argument("--check", metavar="KEYWORDS", help="comma separated keywords to test locally, then exit")
    args = ap.parse_args(argv)

    if args.list:
        for name in sorted(list_processes(), key=str.lower):
            print(name)
        return 0
    if args.check is not None:
        found = match_apps(list_processes(), args.check.split(","))
        print("Matched:", ", ".join(found) if found else "nothing (open the app, or try --list to see names)")
        return 0 if found else 1
    if not args.topic:
        ap.error("--topic is required (copy the command from the phone app's settings)")
    serve(args.server, args.topic)
    return 0


if __name__ == "__main__":
    sys.exit(main())
