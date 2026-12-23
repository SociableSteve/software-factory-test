# Factory integration test report

`report.json` provides test-only reporting data. The read-only Node.js service exposes the active report as JSON at `/report` and as an HTML dashboard at `/dashboard`. The dashboard lists the report rows and lets you filter them by typing into the search field; matching is case-insensitive and checks the first column. It shows a **Download CSV** link only when CSV export is enabled by `csvExport: true` in the active report and its CSV data is valid. The CSV is served at `/report.csv`. The service also provides the revision smoke check at `/factory/smoke`.

The service binds to `127.0.0.1`. `FACTORY_TEST_REPORT_DIR` selects the report directory (default `.`); when it contains a `current` symlink, that release's `report.json` is used and its directory name is the revision. `FACTORY_TEST_REPORT_PORT` selects the listening port (default `18761`).

Run with `npm start` and run automated tests with `npm test` (Node.js 18 or newer; no dependencies required).
