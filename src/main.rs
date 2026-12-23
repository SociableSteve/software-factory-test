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
    use std::{net::TcpListener, sync::{Mutex, OnceLock}};

    static ENV_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

    fn sample() -> Report {
        Report { csv_export: true, columns: COLUMNS.map(str::to_owned).to_vec(), rows: vec![
            ("Ada".into(),42), ("Grace, Jr.".into(),17),
            ("Dorian, III".into(),25), ("Piper \"PJ\"".into(),13),
        ] }
    }
    fn start(_directory: &Path) -> (u16, thread::JoinHandle<()>) {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                thread::spawn(move || handle(stream, port));
            }
        });
        (port, server)
    }
    fn request(port: u16, target: &str) -> (u16, String, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
        let mut data=String::new(); stream.read_to_string(&mut data).unwrap();
        let (headers, body)=data.split_once("\r\n\r\n").unwrap();
        let status=headers.lines().next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, headers.to_owned(), body.to_owned())
    }
    fn setup(report: &Report, release_name: Option<&str>) -> (PathBuf, PathBuf) {
        let root=env::temp_dir().join(format!("report-test-{}-{}", std::process::id(),
            std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap();
        let release=if let Some(name)=release_name { let p=root.join(name); fs::create_dir_all(&p).unwrap(); p } else { root.clone() };
        fs::write(release.join("report.json"), serde_json::to_vec(report).unwrap()).unwrap();
        if release_name.is_some() { #[cfg(unix)] std::os::unix::fs::symlink(&release, root.join("current")).unwrap(); }
        (root, release)
    }
    fn with_directory<T>(directory: &Path, action: impl FnOnce() -> T) -> T {
        let _lock = ENV_LOCK.get_or_init(|| Mutex::new(())).lock().unwrap();
        let old = env::var_os("FACTORY_TEST_REPORT_DIR");
        env::set_var("FACTORY_TEST_REPORT_DIR", directory);
        struct Restore(Option<std::ffi::OsString>);
        impl Drop for Restore {
            fn drop(&mut self) {
                if let Some(value) = self.0.take() {
                    env::set_var("FACTORY_TEST_REPORT_DIR", value);
                } else {
                    env::remove_var("FACTORY_TEST_REPORT_DIR");
                }
            }
        }
        let _restore = Restore(old);
        action()
    }
    #[test] fn validation_preserves_seed_and_types() {
        let mut r=sample(); assert!(valid_report(&r)); r.rows[0].1=43; assert!(!valid_report(&r));
        let mut malformed=sample(); malformed.rows[2].1=1; assert!(valid_report(&malformed));
    }
    #[test] fn csv_format_escaping_and_validation() {
        let r=sample(); let out=download(&r).unwrap();
        assert!(out.starts_with("Customer,Total\r\nAda,42\r\n"));
        assert!(out.contains("\"Dorian, III\",25\r\n"));
        assert!(out.contains("\"Piper \"\"PJ\"\"\",13\r\n"));
        assert!(valid_csv(&r,&out)); assert!(!valid_csv(&r,&out.replace("25","26")));
        assert!(!valid_csv(&r,&out.replace("\"Grace, Jr.\"", "Grace, Jr.")));
    }
    #[test] fn report_endpoint_returns_report_json() {
        let report=sample(); let (dir,_)=setup(&report,None);
        with_directory(&dir, || { let (port,_server)=start(&dir); let (status,_,body)=request(port,"/report");
            assert_eq!(status,200); let got:Report=serde_json::from_str(&body).unwrap(); assert_eq!(got.columns,report.columns); assert_eq!(got.rows,report.rows); assert!(got.csv_export); });
        let _=fs::remove_dir_all(dir);
    }
    #[test] fn smoke_checks_matching_and_nonmatching_revision_and_release_symlink() {
        let report=sample(); let sha="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"; let (dir,release)=setup(&report,Some(sha));
        with_directory(&dir, || { let (port,_server)=start(&dir);
            let (status,_,body)=request(port,&format!("/factory/smoke?sha={sha}&environment=test"));
            assert_eq!(status,200); let ok:serde_json::Value=serde_json::from_str(&body).unwrap(); assert_eq!(ok["sha"],sha); assert_eq!(ok["state"],"pass");
            let (_,_,body)=request(port,&format!("/factory/smoke?sha={}&environment=test", "b".repeat(40)));
            let stale:serde_json::Value=serde_json::from_str(&body).unwrap(); assert_eq!(stale["state"],"pending"); assert_eq!(stale["sha"],sha);
            let (_,_,body)=request(port,&format!("/factory/smoke?sha={sha}&environment=production"));
            let wrong_environment:serde_json::Value=serde_json::from_str(&body).unwrap(); assert_eq!(wrong_environment["state"],"pending");
            let (status,headers,csv)=request(port,"/report.csv"); assert_eq!(status,200); assert!(headers.contains(&format!("X-Report-Revision: {sha}"))); assert_eq!(csv,download(&report).unwrap());
        }); let _=fs::remove_dir_all(dir); let _=release;
    }
    #[test] fn disabled_export_returns_not_found_over_http() {
        let mut report=sample(); report.csv_export=false; let (dir,_)=setup(&report,None);
        with_directory(&dir, || { let (port,_server)=start(&dir);
            let (status,headers,body)=request(port,"/report.csv");
            assert_eq!(status,404); assert!(headers.contains("Content-Type: text/csv")); assert!(body.is_empty());
            let revision=load_release().unwrap().0;
            let (status,_,body)=request(port,&format!("/factory/smoke?sha={revision}&environment=test"));
            assert_eq!(status,200); let smoke:serde_json::Value=serde_json::from_str(&body).unwrap(); assert_eq!(smoke["state"],"fail");
        });
        let _=fs::remove_dir_all(dir);
    }
}
