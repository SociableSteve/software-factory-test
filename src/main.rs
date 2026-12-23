use serde_json::Value;
use std::{env, fs, io::{Read, Write}, net::{TcpListener, TcpStream}, path::PathBuf, thread, time::Duration};

const COLUMNS: [&str; 2] = ["Customer", "Total"];
const SEED_ROWS: [(&str, i64); 2] = [("Ada", 42), ("Grace, Jr.", 17)];
const ENVIRONMENT: &str = "test";

fn directory() -> PathBuf {
    env::var_os("FACTORY_TEST_REPORT_DIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("."))
}
fn load_release() -> Result<(String, Value), String> {
    let dir = directory();
    let pointer = dir.join("current");
    let release = if pointer.exists() { fs::canonicalize(&pointer).map_err(|e| e.to_string())? } else { dir };
    let revision = release.file_name().and_then(|x| x.to_str()).unwrap_or("").to_owned();
    let report = serde_json::from_slice(&fs::read(release.join("report.json")).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    Ok((revision, report))
}
fn valid_report(report: &Value) -> bool {
    let Some(object) = report.as_object() else { return false; };
    if !object.get("csvExport").is_some_and(Value::is_boolean) { return false; }
    if object.get("columns") != Some(&serde_json::json!(COLUMNS)) { return false; }
    let Some(rows) = object.get("rows").and_then(Value::as_array) else { return false; };
    if rows.len() < SEED_ROWS.len() { return false; }
    rows.iter().enumerate().all(|(i, row)| {
        let Some(pair) = row.as_array() else { return false; };
        if pair.len() != 2 { return false; }
        let Some(name) = pair[0].as_str() else { return false; };
        let Some(total) = pair[1].as_i64() else { return false; };
        if name.trim().is_empty() { return false; }
        i >= SEED_ROWS.len() || (name == SEED_ROWS[i].0 && total == SEED_ROWS[i].1)
    })
}
fn csv_quote(value: &str) -> String {
    if value.contains([',', '"', '\r', '\n']) { format!("\"{}\"", value.replace('"', "\"\"")) } else { value.to_owned() }
}
fn download(report: &Value) -> Option<String> {
    if !report.get("csvExport")?.as_bool()? { return None; }
    let columns = report.get("columns")?.as_array()?;
    let rows = report.get("rows")?.as_array()?;
    let mut output = format!("{},{}\r\n", csv_quote(columns.first()?.as_str()?), csv_quote(columns.get(1)?.as_str()?));
    for row in rows {
        let pair = row.as_array()?;
        let name = pair.first()?.as_str()?;
        let total = pair.get(1)?.as_i64()?;
        output.push_str(&format!("{},{}\r\n", csv_quote(name), total));
    }
    Some(output)
}
fn parse_csv_rows(input: &str) -> Option<Vec<Vec<String>>> {
    let bytes = input.as_bytes();
    let mut rows = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut i = 0;
    let mut quoted = false;
    let mut after_quote = false;
    while i < bytes.len() {
        let b = bytes[i];
        if quoted {
            if b == b'"' {
                if bytes.get(i + 1) == Some(&b'"') { field.push('"'); i += 2; continue; }
                quoted = false;
                after_quote = true;
            } else {
                let ch = input[i..].chars().next()?;
                field.push(ch);
                i += ch.len_utf8();
                continue;
            }
        } else if after_quote {
            match b {
                b',' => { row.push(std::mem::take(&mut field)); after_quote = false; },
                b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                    row.push(std::mem::take(&mut field)); rows.push(std::mem::take(&mut row)); after_quote = false; i += 2; continue;
                }
                _ => return None,
            }
        } else {
            match b {
                b'"' if field.is_empty() => quoted = true,
                b'"' => return None,
                b',' => row.push(std::mem::take(&mut field)),
                b'\n' => {
                    row.push(std::mem::take(&mut field)); rows.push(std::mem::take(&mut row));
                },
                b'\r' if bytes.get(i + 1) == Some(&b'\n') => {
                    row.push(std::mem::take(&mut field)); rows.push(std::mem::take(&mut row)); i += 2; continue;
                }
                _ => {
                    let ch = input[i..].chars().next()?;
                    if ch == '\n' || ch == '\r' { return None; }
                    field.push(ch);
                    i += ch.len_utf8();
                    continue;
                }
            }
        }
        i += 1;
    }
    if quoted { return None; }
    if after_quote || !field.is_empty() || !row.is_empty() {
        row.push(field);
        rows.push(row);
    }
    Some(rows)
}
fn valid_csv(report: &Value, export: &str) -> bool {
    if report.get("csvExport").and_then(Value::as_bool) != Some(true) { return false; }
    let Some(columns) = report.get("columns").and_then(Value::as_array) else { return false; };
    let Some(rows) = report.get("rows").and_then(Value::as_array) else { return false; };
    if columns.len() != 2 || rows.iter().any(|r| r.as_array().is_none_or(|pair| pair.len() != 2)) { return false; }
    let Some(parsed) = parse_csv_rows(export) else { return false; };
    let Some(expected_columns) = columns.iter().map(|v| v.as_str().map(str::to_owned)).collect::<Option<Vec<_>>>() else { return false; };
    let mut expected = vec![expected_columns];
    for row in rows {
        let Some(pair) = row.as_array() else { return false; };
        let Some(name) = pair.first().and_then(Value::as_str) else { return false; };
        let Some(total) = pair.get(1).and_then(Value::as_i64) else { return false; };
        expected.push(vec![name.to_owned(), total.to_string()]);
    }
    parsed == expected
}
fn response(stream: &mut TcpStream, status: u16, mime: &str, body: &str, revision: Option<&str>) {
    let reason = match status { 200 => "OK", 404 => "Not Found", _ => "Internal Server Error" };
    let mut headers = format!("HTTP/1.1 {status} {reason}\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n", body.as_bytes().len());
    if let Some(sha) = revision { headers.push_str(&format!("X-Report-Revision: {sha}\r\n")); }
    headers.push_str("\r\n");
    let _ = stream.write_all(headers.as_bytes()); let _ = stream.write_all(body.as_bytes());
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
        "/report" => response(&mut stream, 200, "application/json", &report.to_string(), None),
        "/report.csv" => match download(&report) { Some(csv) => response(&mut stream, 200, "text/csv", &csv, Some(&sha)), None => response(&mut stream, 404, "text/csv", "", Some(&sha)) },
        "/factory/smoke" => {
            let revision_matches = query_value(query, "sha").as_deref() == Some(&sha);
            let environment_matches = query_value(query, "environment").as_deref() == Some(ENVIRONMENT);
            let current = revision_matches && environment_matches;
            let mut healthy = false;
            if current {
                if let Ok(mut check) = TcpStream::connect(("127.0.0.1", port)) {
                    let _ = check.set_read_timeout(Some(Duration::from_secs(3)));
                    let _ = write!(check, "GET /report.csv HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n");
                    let mut data = Vec::new();
                    if check.read_to_end(&mut data).is_ok() {
                        let raw = String::from_utf8_lossy(&data);
                        if let Some((headers, body)) = raw.split_once("\r\n\r\n") { healthy = headers.contains(&format!("X-Report-Revision: {sha}")) && valid_csv(&report, body); }
                    }
                }
            }
            let state = if healthy { "pass" } else if revision_matches { "fail" } else { "pending" };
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
    use std::{path::PathBuf, net::TcpListener, sync::{Mutex, OnceLock}};
    static ENV_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    fn sample() -> Value { serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],["Dorian, III",25],["Piper \"PJ\"",13]]}) }
    fn start() -> u16 {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap(); let port = listener.local_addr().unwrap().port();
        thread::spawn(move || { for stream in listener.incoming().flatten() { thread::spawn(move || handle(stream, port)); } }); port
    }
    fn request(port: u16, target: &str) -> (u16, String, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n").unwrap();
        let mut data=String::new(); stream.read_to_string(&mut data).unwrap();
        let (headers, body)=data.split_once("\r\n\r\n").unwrap();
        let status=headers.lines().next().unwrap().split_whitespace().nth(1).unwrap().parse().unwrap(); (status,headers.to_owned(),body.to_owned())
    }
    fn setup(report: &Value, name: Option<&str>) -> PathBuf {
        let root=env::temp_dir().join(format!("report-test-{}-{}",std::process::id(),std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        fs::create_dir_all(&root).unwrap(); let release=if let Some(n)=name {let p=root.join(n);fs::create_dir_all(&p).unwrap();p}else{root.clone()};
        fs::write(release.join("report.json"),report.to_string()).unwrap();
        if name.is_some() { #[cfg(unix)] std::os::unix::fs::symlink(&release,root.join("current")).unwrap(); }
        root
    }
    fn with_directory<T>(dir:&PathBuf, action:impl FnOnce()->T)->T {
        let _lock=ENV_LOCK.get_or_init(||Mutex::new(())).lock().unwrap_or_else(|e|e.into_inner()); let old=env::var_os("FACTORY_TEST_REPORT_DIR"); env::set_var("FACTORY_TEST_REPORT_DIR",dir);
        struct Restore(Option<std::ffi::OsString>); impl Drop for Restore {fn drop(&mut self){if let Some(v)=self.0.take(){env::set_var("FACTORY_TEST_REPORT_DIR",v)}else{env::remove_var("FACTORY_TEST_REPORT_DIR")}}}
        let _restore=Restore(old); action()
    }
    #[test] fn validation_rejects_malformed_rows_and_types() {
        assert!(valid_report(&sample()));
        for bad in [
            serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],"bad"]}),
            serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],["Piper"]]}),
            serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],["Piper",true]]}),
            serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],[" ",4]]}),
            serde_json::json!({"csvExport":1,"columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17]]}),
        ] { assert!(!valid_report(&bad)); assert!(!valid_csv(&bad,"")); }
        let invalid_seed=serde_json::json!({"csvExport":true,"columns":["Customer","Total"],"rows":[["Ada",true],["Grace, Jr.",17]]});
        assert!(!valid_report(&invalid_seed));
    }
    #[test] fn malformed_json_is_served_raw_and_rejected_by_validators() {
        let raw=r#"{"csvExport":"yes","columns":["Customer","Total"],"rows":[["Ada",42],["Grace, Jr.",17],["wrong"]]}"#;
        let sha="dddddddddddddddddddddddddddddddddddddddd";
        let root=env::temp_dir().join(format!("report-raw-{}",std::process::id())); let release=root.join(sha); fs::create_dir_all(&release).unwrap(); fs::write(release.join("report.json"),raw).unwrap();
        #[cfg(unix)] std::os::unix::fs::symlink(&release,root.join("current")).unwrap();
        with_directory(&root,||{let port=start();let(status,_,body)=request(port,"/report");assert_eq!(status,200);assert_eq!(serde_json::from_str::<Value>(&body).unwrap(),serde_json::from_str::<Value>(raw).unwrap());
            let (_,_,body)=request(port,&format!("/factory/smoke?sha={sha}&environment=test"));assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["state"],"fail");}); let _=fs::remove_dir_all(root);
    }
    #[test] fn csv_format_and_escaping() {
        let r=sample();let out=download(&r).unwrap();assert!(out.starts_with("Customer,Total\r\nAda,42\r\n"));assert!(out.contains("\"Dorian, III\",25\r\n"));assert!(out.contains("\"Piper \"\"PJ\"\"\",13\r\n"));
        assert!(valid_csv(&r,&out));
        let equivalent = "Customer,Total\nAda,42\n\"Grace, Jr.\",17\n\"Dorian, III\",25\n\"Piper \"\"PJ\"\"\",13\n";
        assert!(valid_csv(&r,equivalent));
        assert!(!valid_csv(&r,&out.replace("25","26")));assert!(!valid_csv(&r,&out.replace("\"Grace, Jr.\"","Grace, Jr.")));
    }
    #[test] fn report_csv_and_smoke_endpoints() {
        let sha="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";let root=setup(&sample(),Some(sha));
        with_directory(&root,||{let port=start();let(status,_,body)=request(port,"/report");assert_eq!(status,200);assert_eq!(serde_json::from_str::<Value>(&body).unwrap(),sample());
            let(status,headers,csv)=request(port,"/report.csv");assert_eq!(status,200);assert!(headers.contains(&format!("X-Report-Revision: {sha}")));assert_eq!(csv,download(&sample()).unwrap());
            let(_,_,body)=request(port,&format!("/factory/smoke?sha={sha}&environment=test"));assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["state"],"pass");
            let(_,_,body)=request(port,&format!("/factory/smoke?sha={}&environment=test","b".repeat(40)));assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["state"],"pending");});let _=fs::remove_dir_all(root);
    }
    #[test] fn disabled_csv_returns_404_and_smoke_fails() {
        let mut r=sample();r["csvExport"]=Value::Bool(false);let root=setup(&r,None);
        with_directory(&root,||{let port=start();let(status,_,body)=request(port,"/report.csv");assert_eq!(status,404);assert!(body.is_empty());let sha=load_release().unwrap().0;
            let(_,_,body)=request(port,&format!("/factory/smoke?sha={sha}&environment=test"));assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["state"],"fail");});let _=fs::remove_dir_all(root);
    }
}
