import copy
import json
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
from unittest.mock import patch
from urllib.request import urlopen

from report_server import Handler, download, load_release, valid_csv, valid_report


class ReportTest(unittest.TestCase):
    def test_existing_data_and_output(self):
        _, report = load_release()
        self.assertTrue(valid_report(report))
        enabled = copy.deepcopy(report)
        enabled["csvExport"] = True
        self.assertTrue(valid_csv(enabled, download(enabled)))
        if not report["csvExport"]:
            self.assertIsNone(download(report))

    def test_added_rows_are_checked_too(self):
        _, report = load_release()
        report["csvExport"] = True
        report["rows"] += [["Dorian, III", 25], ['Piper "PJ"', 13]]
        export = download(report)
        self.assertTrue(valid_csv(report, export))
        self.assertIn('"Dorian, III",25\r\n', export)
        self.assertIn('"Piper ""PJ""",13\r\n', export)
        self.assertFalse(valid_csv(report, export.replace("25", "26")))
        self.assertFalse(valid_csv(report, export.replace('"Grace, Jr."', "Grace, Jr.")))

    def test_changed_seed_data_and_invalid_new_rows_fail(self):
        _, report = load_release()
        report["rows"] = [["Ada", 43], ["Grace, Jr.", 17]]
        self.assertFalse(valid_report(report))
        report["rows"] = [["Ada", 42], ["Grace, Jr.", 17], ["Piper", True]]
        self.assertFalse(valid_report(report))


    def test_smoke_verifies_the_download_on_the_expected_revision(self):
        with TemporaryDirectory() as directory:
            release = Path(directory) / ("a" * 40)
            release.mkdir()
            _, report = load_release()
            report["csvExport"] = True
            report["rows"].append(["Dorian, III", 25])
            (release / "report.json").write_text(json.dumps(report))
            (Path(directory) / "current").symlink_to(release)
            with patch("report_server.DIRECTORY", Path(directory)):
                with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server:
                    thread = Thread(target=server.serve_forever)
                    thread.start()
                    try:
                        for sha, state in [(release.name, "pass"), ("b" * 40, "pending")]:
                            url = f"http://127.0.0.1:{server.server_port}/factory/smoke?sha={sha}&environment=test"
                            with urlopen(url, timeout=3) as response:
                                smoke = json.load(response)
                            self.assertEqual(smoke["state"], state)
                            self.assertEqual(smoke["sha"], release.name)
                    finally:
                        server.shutdown()
                        thread.join()


if __name__ == "__main__":
    unittest.main()
