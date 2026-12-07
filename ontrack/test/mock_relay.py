"""Tiny stand-in for an ntfy server, for local testing without internet.

    python test/mock_relay.py 8090
Then use http://localhost:8090 as the relay server in the app and the agent.
Supports: POST /<topic>, GET /<topic>/json?poll=1&since=<unix>, and streaming GET /<topic>/json.
"""
import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

messages = []  # (topic, time, body)
cond = threading.Condition()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a):
        pass

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "*")

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_POST(self):
        topic = urlparse(self.path).path.strip("/")
        body = self.rfile.read(int(self.headers.get("Content-Length", 0))).decode()
        with cond:
            messages.append((topic, time.time(), body))
            cond.notify_all()
        out = json.dumps({"event": "message", "message": body}).encode()
        self.send_response(200)
        self.cors()
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_GET(self):
        url = urlparse(self.path)
        topic = url.path.strip("/").removesuffix("/json")
        qs = parse_qs(url.query)
        line = lambda body: (json.dumps({"event": "message", "message": body}) + "\n").encode()
        if "poll" in qs:
            since = float(qs.get("since", ["0"])[0])
            data = b"".join(line(b) for t, ts, b in messages if t == topic and ts >= since)
            self.send_response(200)
            self.cors()
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_response(200)
        self.cors()
        self.send_header("Transfer-Encoding", "identity")
        self.end_headers()
        seen = len(messages)
        try:
            while True:
                with cond:
                    cond.wait(timeout=30)
                    new = messages[seen:]
                    seen = len(messages)
                for t, _, b in new:
                    if t == topic:
                        self.wfile.write(line(b))
                self.wfile.write((json.dumps({"event": "keepalive"}) + "\n").encode())
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
    print(f"mock relay on http://localhost:{port}")
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
