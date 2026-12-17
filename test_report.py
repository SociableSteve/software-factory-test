import copy
import unittest

from report_server import download, load_release


class ReportTest(unittest.TestCase):
    def test_existing_data_and_output(self):
        _, report = load_release()
        self.assertEqual(report["columns"], ["Customer", "Total"])
        self.assertEqual(report["rows"], [["Ada", 42], ["Grace, Jr.", 17]])
        self.assertIs(type(report["csvExport"]), bool)
        if report["csvExport"]:
            self.assertEqual(download(report), 'Customer,Total\r\nAda,42\r\n"Grace, Jr.",17\r\n')
        else:
            candidate = copy.deepcopy(report)
            candidate["csvExport"] = True
            self.assertIsNone(download(report))
            self.assertIn('"Grace, Jr."', download(candidate))


if __name__ == "__main__":
    unittest.main()
