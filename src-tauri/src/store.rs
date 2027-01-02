//! Settings and hosts, kept as two JSON files so that settings can be shared without the hosts.

use serde_json::Value;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

pub fn config_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("KSQ_HOME") {
        return PathBuf::from(d);
    }
    dirs::config_dir().unwrap_or_else(|| PathBuf::from(".")).join("ksq-terminal")
}

pub fn default_log_dir() -> PathBuf {
    if let Some(d) = std::env::var_os("KSQ_HOME") {
        return PathBuf::from(d).join("logs");
    }
    dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("TerminalLogs")
}

/// Reads a file. One that is damaged is set aside, never overwritten.
pub fn load(dir: &Path, name: &str, notices: &mut Vec<String>) -> Value {
    let path = dir.join(name);
    let text = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Value::Null,
        Err(e) => {
            notices.push(format!("Could not read {name}: {e}"));
            return Value::Null;
        }
    };
    match serde_json::from_str(text.trim_start_matches('\u{feff}')) {
        Ok(v) => v,
        Err(e) => {
            let bad = dir.join(format!("{name}.damaged-{}", chrono::Local::now().format("%Y%m%d-%H%M%S")));
            let _ = fs::rename(&path, &bad);
            notices.push(format!("{name} has an error ({e}). It was kept as {} and defaults were used.", bad.display()));
            Value::Null
        }
    }
}

/// Every JSON file in a folder.
pub fn load_all(dir: &Path, notices: &mut Vec<String>) -> Vec<Value> {
    let names = fs::read_dir(dir).into_iter().flatten().flatten().map(|f| f.file_name().to_string_lossy().into_owned());
    names.filter(|n| n.ends_with(".json")).map(|n| load(dir, &n, notices)).filter(|v| !v.is_null()).collect()
}

/// Writes to a second file first, so that a crash can't leave half a file.
pub fn save(path: &Path, value: &Value) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let mut f = fs::File::create(&tmp)?;
    f.write_all(serde_json::to_string_pretty(value)?.as_bytes())?;
    f.write_all(b"\n")?;
    f.sync_all()?;
    drop(f);
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saves_and_survives_damage() {
        let d = tempfile::tempdir().unwrap();
        let mut n = vec![];
        assert_eq!(load(d.path(), "hosts.json", &mut n), Value::Null);
        assert!(n.is_empty());
        let v = serde_json::json!([{"name": "nas"}]);
        save(&d.path().join("hosts.json"), &v).unwrap();
        save(&d.path().join("hosts.json"), &v).unwrap();
        assert_eq!(load(d.path(), "hosts.json", &mut n), v);
        fs::write(d.path().join("hosts.json"), "{oops").unwrap();
        assert_eq!(load(d.path(), "hosts.json", &mut n), Value::Null);
        assert_eq!(n.len(), 1);
        assert_eq!(load_all(d.path(), &mut n).len(), 0);
        save(&d.path().join("a.json"), &v).unwrap();
        assert_eq!(load_all(d.path(), &mut n), [v]);
        assert!(load_all(&d.path().join("none"), &mut n).is_empty());
        assert!(fs::read_dir(d.path()).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().contains("damaged")));
    }
}
