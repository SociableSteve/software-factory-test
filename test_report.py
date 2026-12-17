import copy
import unittest

from report_server import download, load_release, valid_csv, valid_report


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


if __name__ == "__main__":
    unittest.main()
