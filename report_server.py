"""Small read-only test product for the autonomous factory."""
import csv
import io
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit
from urllib.request import urlopen

DIRECTORY = Path(os.environ.get("FACTORY_TEST_REPORT_DIR", "."))
ENVIRONMENT = "test"
COLUMNS = ["Customer", "Total"]
SEED_ROWS = [["Ada", 42], ["Grace, Jr.", 17]]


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


def valid_report(report):
    rows = report.get("rows")
    return (
        type(report.get("csvExport")) is bool
        and report.get("columns") == COLUMNS
        and isinstance(rows, list)
        and rows[:len(SEED_ROWS)] == SEED_ROWS
        and all(isinstance(row, list) and len(row) == 2
                and isinstance(row[0], str) and bool(row[0].strip())
                and type(row[1]) is int for row in rows)
    )


def valid_csv(report, export):
    if not valid_report(report) or not export:
        return False
    expected = [COLUMNS] + [[name, str(total)] for name, total in report["rows"]]
    try:
        parsed = list(csv.reader(io.StringIO(export, newline=""), strict=True))
    except csv.Error:
        return False
    return parsed == expected


class Handler(BaseHTTPRequestHandler):
    def send(self, code, mime, body, revision=None):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        if revision is not None:
            self.send_header("X-Report-Revision", revision)
        self.end_headers()
        self.wfile.write(body.encode())

    def do_GET(self):
        request = urlsplit(self.path)
        sha, report = load_release()
        if request.path == "/report":
            self.send(200, "application/json", json.dumps(report))
        elif request.path == "/report.csv":
            export = download(report)
            self.send(200 if export else 404, "text/csv", export or "", sha)
        elif request.path == "/factory/smoke":
            query = parse_qs(request.query)
            current = query.get("sha") == [sha] and query.get("environment") == [ENVIRONMENT]
            healthy = False
            if current:
                try:
                    with urlopen(f"http://127.0.0.1:{self.server.server_port}/report.csv", timeout=3) as response:
                        healthy = (response.headers.get("X-Report-Revision") == sha
                                   and valid_csv(report, response.read().decode()))
                except (OSError, UnicodeError):
                    pass
            self.send(200, "application/json", json.dumps({
                "sha": sha, "environment": ENVIRONMENT,
                "state": ("pass" if healthy else "fail") if current else "pending",
                "evidence": f"GET /report.csv returned all report rows with headers and CSV escaping for {sha} in {ENVIRONMENT}"
                    if healthy else "CSV endpoint did not match the report at the requested revision",
            }))
        else:
            self.send(404, "text/plain", "")


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("FACTORY_TEST_REPORT_PORT", "18761"))), Handler).serve_forever()
