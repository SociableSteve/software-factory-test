# Factory integration test report

`report.json` provides test-only reporting data. The read-only Node.js service exposes the active report at `/report`, serves `/report.csv` when `csvExport` is true, and provides the revision smoke check at `/factory/smoke`.

The service binds to `127.0.0.1`. `FACTORY_TEST_REPORT_DIR` selects the report directory (default `.`); when it contains a `current` symlink, that release's `report.json` is used and its directory name is the revision. `FACTORY_TEST_REPORT_PORT` selects the listening port (default `18761`).

Run with `npm start` and run automated tests with `npm test` (Node.js 18 or newer; no dependencies required).

View recent smoke-check outcomes at `/factory/smoke/recent`; the bounded list shows status, revision, check time, and available failure evidence. JSON remains available at `/factory/smoke/recent?format=json` (or with an `Accept: application/json` header). The service retains up to 20 results in `smoke-results.json` within `FACTORY_TEST_REPORT_DIR`; each existing `/factory/smoke` request records its status, checked revision, timestamp, and evidence. Missing/unreadable history is returned as an empty results list.
