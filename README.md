# Factory integration test report

`report.json` provides test-only reporting data. The read-only Node.js service exposes the active report as JSON at `/report` and as an HTML dashboard at `/dashboard`. The dashboard lists the report rows and lets you filter them by typing into the search field; matching is case-insensitive and checks the first column. It shows a **Download CSV** link only when CSV export is enabled by `csvExport: true` in the active report and its CSV data is valid. The CSV is served at `/report.csv`. The service also provides the revision smoke check at `/factory/smoke`.

The service binds to `127.0.0.1`. `FACTORY_TEST_REPORT_DIR` selects the report directory (default `.`); when it contains a `current` symlink, that release's `report.json` is used and its directory name is the revision. `FACTORY_TEST_REPORT_PORT` selects the listening port (default `18761`).

Run with `npm start` and run automated tests with `npm test` (Node.js 18 or newer; no dependencies required).

On the dashboard, choose **Sort order** to sort by a report column; choosing a column starts in ascending order. You can also activate a column's header button: the first activation sorts ascending and repeated activation toggles ascending/descending. Sorting is stable, so equal values retain their original report order. Choose **Original order** in the selector to restore the report's original row order. Filtering applies to the currently sorted rows without changing their sort order; clearing the search reveals the sorted rows again. The **Row density** controls only change the table cell padding (compact or spacious), and do not affect sorting or filtering.

To run just one dashboard test by its name, use Node's test-name pattern through npm:

```sh
npm test -- --test-name-pattern="dashboard renders escaped report, filters by first column, and honors CSV availability"
```

This runs the matching test in `test/service.test.js`; `npm test` without the pattern runs the full test suite.

Verify the service endpoints (default port `18761`):

```sh
curl http://127.0.0.1:18761/report
```

Expect HTTP 200 with a JSON report containing `csvExport`, `columns`, and `rows` (the default report includes `Customer` and `Total` columns).

```sh
curl http://127.0.0.1:18761/factory/smoke
```

Expect HTTP 200 with a JSON smoke-check result containing `sha`, `environment`, `state`, and `evidence`.
