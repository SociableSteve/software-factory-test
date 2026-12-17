# Factory integration test report

`report.json` provides test-only reporting data. The read-only report service
always exposes the same report at `/report`. Setting `csvExport` to true makes
a CSV download available at `/report.csv`. The column names, order, and rows
belong to the existing report.

Run `python3 -m unittest -v test_report` to check the report and CSV escaping.
