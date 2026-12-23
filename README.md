# Factory integration test report

`report.json` provides test-only reporting data. The Rust read-only service
exposes the active report at `/report`, serves `/report.csv` when `csvExport`
is true, and provides the revision smoke check at `/factory/smoke`.
The service honors `FACTORY_TEST_REPORT_DIR` (including its optional `current`
release symlink) and `FACTORY_TEST_REPORT_PORT` (default `18761`).

Build with `cargo build --release`, run with `cargo run --release`, and test
with `cargo test`. The listener binds to `127.0.0.1`.
