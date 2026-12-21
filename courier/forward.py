#!/usr/bin/env python3
"""Пересылает один запрос на API Teksher. Пароли Teksher не хранит."""

import base64
import json
import os
import urllib.error
import urllib.request
from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


OPENER = urllib.request.build_opener(NoRedirect)

ORIGINS = (
    "https://label.teksher.kg",
    "https://mzkm-facade.teksher.kg",
)
SECRET = os.environ["COURIER_SECRET"]
PORT = int(os.environ.get("COURIER_PORT", "8787"))
MAX_BODY = 20_000_000
SKIP = {"host", "content-length", "connection", "transfer-encoding", "accept-encoding"}


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_GET(self):
        if self.path == "/health":
            self._send(200, "text/plain", b"ok")
            return
        self._send(404, "text/plain", b"not found")

    def do_POST(self):
        if self.path != "/forward":
            self._send(404, "text/plain", b"not found")
            return
        got = self.headers.get("x-courier-secret", "")
        if not SECRET or not compare_digest(got, SECRET):
            self._send(401, "text/plain", b"unauthorized")
            return
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length < 0 or length > MAX_BODY:
            self._send(413, "text/plain", b"too large")
            return
        try:
            job = json.loads(self.rfile.read(length) or b"{}")
        except (json.JSONDecodeError, ValueError):
            self._send(400, "text/plain", b"bad json")
            return
        url = str(job.get("url") or "")
        if not any(url == origin or url.startswith(origin + "/") for origin in ORIGINS):
            self._send(403, "text/plain", b"forbidden")
            return
        method = str(job.get("method") or "GET").upper()
        headers = {
            str(key): str(value)
            for key, value in (job.get("headers") or {}).items()
            if str(key).lower() not in SKIP
        }
        raw = job.get("body")
        raw_b64 = job.get("body_base64")
        if isinstance(raw_b64, str) and raw_b64:
            try:
                data = base64.b64decode(raw_b64, validate=True)
            except (ValueError, TypeError):
                self._send(400, "text/plain", b"bad body")
                return
        elif isinstance(raw, str):
            data = raw.encode()
        else:
            data = None
        request = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with OPENER.open(request, timeout=120) as response:
                payload = response.read()
                status = response.status
                ctype = response.headers.get("Content-Type", "application/octet-stream")
        except urllib.error.HTTPError as error:
            payload = error.read()
            status = error.code
            ctype = error.headers.get("Content-Type", "text/plain") if error.headers else "text/plain"
        except Exception as error:
            payload = f"Курьер не дошёл до Teksher: {error}".encode()
            status = 502
            ctype = "text/plain; charset=utf-8"
        self._send(status, ctype, payload)

    def _send(self, status, ctype, payload):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        return


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
