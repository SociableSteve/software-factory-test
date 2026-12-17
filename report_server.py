"""Small read-only test product for the autonomous factory."""
import csv
import io
import json
import os
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

DIRECTORY = Path(os.environ.get("FACTORY_TEST_REPORT_DIR", "."))
ENVIRONMENT = "test"


def load_release():
    pointer = DIRECTORY / "current"
    release = pointer.resolve() if pointer.exists() else DIRECTORY
    return release.name, json.loads((release / "report.json").read_text())


def download(report):
    if not report["csvExport"]:
        return None
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(report["columns"])
    writer.writerows(report["rows"])
    return output.getvalue()


class Handler(BaseHTTPRequestHandler):
    def send(self, code, mime, body):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        request = urlsplit(self.path)
        sha, report = load_release()
        export = download(report)
        if request.path == "/report":
            self.send(200, "application/json", json.dumps(report))
        elif request.path == "/report.csv":
            self.send(200 if export else 404, "text/csv", export or "")
        elif request.path == "/factory/smoke":
            query = parse_qs(request.query)
            expected = 'Customer,Total\r\nAda,42\r\n"Grace, Jr.",17\r\n'
            current = query.get("sha") == [sha] and query.get("environment") == [ENVIRONMENT]
            self.send(200, "application/json", json.dumps({
                "sha": sha, "environment": ENVIRONMENT,
                "state": ("pass" if export == expected else "fail") if current else "pending",
                "evidence": "VPS report service rendered CSV with headers, intact rows and escaped comma"
                    if export == expected else "VPS export did not match the expected CSV",
            }))
        else:
            self.send(404, "text/plain", "")


if __name__ == "__main__":
    HTTPServer(("127.0.0.1", int(os.environ.get("FACTORY_TEST_REPORT_PORT", "18761"))), Handler).serve_forever()
