import json
import os
import sys
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "pc-agent"))
import ontrack_agent as agent  # noqa: E402


class AgentTests(unittest.TestCase):
    procs = [
        "/Applications/DaVinci Resolve.app/Contents/MacOS/Resolve",
        "Adobe Premiere Pro.exe",
        "chrome.exe",
    ]

    def test_match_apps(self):
        self.assertEqual(agent.match_apps(self.procs, ["resolve"]), ["DaVinci Resolve"])
        self.assertEqual(agent.match_apps(self.procs, ["PREMIERE"]), ["Adobe Premiere Pro.exe"])
        self.assertEqual(agent.match_apps(self.procs, ["capcut"]), [])
        self.assertEqual(agent.match_apps(self.procs, ["", "  "]), [])

    def test_build_reply(self):
        now = time.time()
        msg = {"kind": "check", "id": "abc", "apps": ["premiere"], "ts": int(now * 1000)}
        reply = agent.build_reply(msg, self.procs, "DESK", now)
        self.assertEqual(reply["re"], "abc")
        self.assertEqual(reply["running"], ["Adobe Premiere Pro.exe"])
        self.assertEqual(reply["host"], "DESK")

    def test_ignores_own_status_and_stale_checks(self):
        now = time.time()
        self.assertIsNone(agent.build_reply({"kind": "status"}, self.procs, "h", now))
        old = {"kind": "check", "id": "x", "apps": [], "ts": int((now - 600) * 1000)}
        self.assertIsNone(agent.build_reply(old, self.procs, "h", now))
        self.assertIsNone(agent.build_reply({"kind": "check", "apps": "bad"}, self.procs, "h", now))

    def test_parse_event(self):
        line = json.dumps({"event": "message", "message": json.dumps({"kind": "check"})})
        self.assertEqual(agent.parse_event(line), {"kind": "check"})
        self.assertIsNone(agent.parse_event(json.dumps({"event": "keepalive"})))
        self.assertIsNone(agent.parse_event("nope"))

    def test_list_processes_runs(self):
        procs = agent.list_processes()
        self.assertTrue(any("python" in p.lower() for p in procs))


if __name__ == "__main__":
    unittest.main()
