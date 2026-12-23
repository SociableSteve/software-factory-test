use serde::{Deserialize, Serialize};
use std::{env, fs, io::{Read, Write}, net::{TcpListener, TcpStream}, path::{Path, PathBuf}, thread, time::Duration};

const COLUMNS: [&str; 2] = ["Customer", "Total"];
const SEED_ROWS: [(&str, i64); 2] = [("Ada", 42), ("Grace, Jr.", 17)];
const ENVIRONMENT: &str = "test";

#[derive(Clone, Debug, Serialize, Deserialize)]
struct Report {
    #[serde(rename = "csvExport")]
    csv_export: bool,
    columns: Vec<String>,
    rows: Vec<(String, i64)>,
}

fn directory() -> PathBuf {
    env::var_os("FACTORY_TEST_REPORT_DIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}
fn load_release() -> Result<(String, Report), String> {
    let dir = directory();
    let pointer = dir.join("current");
    let release = if pointer.exists() { fs::canonicalize(&pointer).map_err(|e| e.to_string())? } else { dir };
    let revision = release.file_name().and_then(|x| x.to_str()).unwrap_or("").to_owned();
    let report: Report = serde_json::from_slice(&fs::read(release.join("report.json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok((revision, report))
}
fn valid_report(report: &Report) -> bool {
    report.columns == COLUMNS.map(str::to_owned)
        && report.rows.len() >= SEED_ROWS.len()
        && report.rows.iter().zip(SEED_ROWS).all(|(row, seed)| row == &(seed.0.to_owned(), seed.1))
        && report.rows.iter().all(|(name, _)| !name.trim().is_empty())
}
fn csv_quote(value: &str) -> String {
    if value.contains([',', '"', '\r', '\n']) { format!("\"{}\"", value.replace('"', "\"\"")) } else { value.to_owned() }
}
fn download(report: &Report) -> Option<String> {
    if !report.csv_export { return None; }
    let mut output = format!("{},{}\r\n", csv_quote(&report.columns[0]), csv_quote(&report.columns[1]));
    for (name, total) in &report.rows { output.push_str(&format!("{},{}\r\n", csv_quote(name), total)); }
    Some(output)
}
fn valid_csv(report: &Report, export: &str) -> bool {
    if !valid_report(report) || !report.csv_export { return false; }
    download(report).as_deref() == Some(export)
}
fn response(stream: &mut TcpStream, status: u16, mime: &str, body: &str, revision: Option<&str>) {
    let reason = match status { 200 => "OK", 404 => "Not Found", _ => "Internal Server Error" };
    let mut headers = format!("HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n", body.as_bytes().len());
    if let Some(sha) = revision { headers.push_str(&format!("X-Report-Revision: {sha}\r\n")); }
    headers.push_str("\r\n");
    let _ = stream.write_all(headers.as_bytes());
    let _ = stream.write_all(body.as_bytes());
}
fn query_value(query: &str, key: &str) -> Option<String> {
    query.split('&').filter_map(|part| part.split_once('=')).find_map(|(k,v)| if k == key { Some(v.replace('+', " ")) } else { None })
}
fn handle(mut stream: TcpStream, port: u16) {
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let mut bytes = [0u8; 8192];
    let n = match stream.read(&mut bytes) { Ok(n) => n, Err(_) => return };
    let request = String::from_utf8_lossy(&bytes[..n]);
    let target = request.lines().next().and_then(|line| line.split_whitespace().nth(1)).unwrap_or("/");
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    let (sha, report) = match load_release() { Ok(v) => v, Err(_) => { response(&mut stream, 500, "text/plain", "", None); return; } };
    match path {
        "/report" => response(&mut stream, 200, "application/json", &serde_json::to_string(&report).unwrap(), None),
        "/report.csv" => match download(&report) { Some(csv) => response(&mut stream, 200, "text/csv", &csv, Some(&sha)), None => response(&mut stream, 404, "text/csv", "", Some(&sha)) },
        "/factory/smoke" => {
            let current = query_value(query, "sha").as_deref() == Some(&sha) && query_value(query, "environment").as_deref() == Some(ENVIRONMENT);
            let mut healthy = false;
            if current {
                if let Ok(mut check) = TcpStream::connect(("127.0.0.1", port)) {
                    let _ = check.set_read_timeout(Some(Duration::from_secs(3)));
                    let _ = write!(check, "GET /report.csv HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
                    let mut data = Vec::new();
                    if check.read_to_end(&mut data).is_ok() {
                        let raw = String::from_utf8_lossy(&data);
                        if let Some((headers, body)) = raw.split_once("\r\n\r\n") {
                            healthy = headers.contains(&format!("X-Report-Revision: {sha}")) && valid_csv(&report, body);
                        }
                    }
                }
            }
            let state = if !current { "pending" } else if healthy { "pass" } else { "fail" };
            let evidence = if healthy { format!("GET /report.csv returned all report rows with headers and CSV escaping for {sha} in {ENVIRONMENT}") } else { "CSV endpoint did not match the report at the requested revision".to_owned() };
            let body = serde_json::json!({"sha":sha,"environment":ENVIRONMENT,"state":state,"evidence":evidence}).to_string();
            response(&mut stream, 200, "application/json", &body, None);
        }
        _ => response(&mut stream, 404, "text/plain", "", None),
    }
}
fn main() {
    let port = env::var("FACTORY_TEST_REPORT_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(18761);
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("bind report server");
    for stream in listener.incoming().flatten() { thread::spawn(move || handle(stream, port)); }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Report { Report { csv_export: true, columns: COLUMNS.map(str::to_owned).to_vec(), rows: vec![("Ada".into(),42),("Grace, Jr.".into(),17),("Dorian, III".into(),25),("Piper \"PJ\"".into(),13)] } }
    #[test] fn validation_preserves_seed_and_types() { let mut r=sample(); assert!(valid_report(&r)); r.rows[0].1=43; assert!(!valid_report(&r)); }
    #[test] fn csv_format_escaping_and_validation() { let r=sample(); let out=download(&r).unwrap(); assert!(out.contains("\"Dorian, III\",25\r\n")); assert!(out.contains("\"Piper \"\"PJ\"\"\",13\r\n")); assert!(valid_csv(&r,&out)); assert!(!valid_csv(&r,&out.replace("25","26"))); }
    #[test] fn export_disabled() { let mut r=sample(); r.csv_export=false; assert!(download(&r).is_none()); assert!(!valid_csv(&r,"")); }
}
