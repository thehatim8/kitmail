use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

const MAX_LOG_BYTES: u64 = 3 * 1024 * 1024; // 3 MB per file, max 2 files (kitmail.log + kitmail.log.1)

pub struct AppLogger {
    logs_dir: PathBuf,
    lock: Mutex<()>,
}

/// Strictly redacts secrets, passwords, auth headers, and bearer tokens before writing to disk.
pub fn redact_sensitive(input: &str) -> String {
    let mut out = input.to_string();
    let lower = out.to_ascii_lowercase();

    // Redact common credential / auth command patterns
    for marker in ["pass ", "password=", "password:", "authorization:", "bearer "] {
        if let Some(idx) = lower.find(marker) {
            let start = idx + marker.len();
            let rest = &out[start..];
            let end_rel = rest
                .find(|c: char| c == '\n' || c == '\r' || c == '&' || c == ';' || c == '"')
                .unwrap_or(rest.len());
            out.replace_range(start..start + end_rel, "[REDACTED]");
            break;
        }
    }
    out
}

impl AppLogger {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        let logs_dir = app_data_dir.join("logs");
        fs::create_dir_all(&logs_dir)
            .map_err(|e| format!("Failed to create logs directory: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&logs_dir, fs::Permissions::from_mode(0o700));
        }
        Ok(Self {
            logs_dir,
            lock: Mutex::new(()),
        })
    }

    pub fn logs_dir(&self) -> &Path {
        &self.logs_dir
    }

    pub fn log_path(&self) -> PathBuf {
        self.logs_dir.join("kitmail.log")
    }

    pub fn log(&self, level: &str, scope: &str, message: &str) {
        let Ok(_guard) = self.lock.lock() else {
            return;
        };
        let path = self.log_path();
        if let Ok(meta) = fs::metadata(&path) {
            if meta.len() >= MAX_LOG_BYTES {
                let backup = self.logs_dir.join("kitmail.log.1");
                let _ = fs::remove_file(&backup);
                let _ = fs::rename(&path, &backup);
            }
        }
        let redacted = redact_sensitive(message);
        let ts = chrono::Utc::now().to_rfc3339();
        let line = format!("[{ts}] [{level}] [{scope}] {redacted}\n");
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = file.write_all(line.as_bytes());
        }
    }

    pub fn read_recent_logs(&self, max_bytes: usize) -> Result<String, String> {
        let path = self.log_path();
        if !path.exists() {
            return Ok("No diagnostic logs recorded yet.".to_string());
        }
        let data = fs::read_to_string(&path).map_err(|e| format!("Failed to read log file: {e}"))?;
        if data.len() <= max_bytes {
            return Ok(data);
        }
        let mut start = data.len() - max_bytes;
        while !data.is_char_boundary(start) && start < data.len() {
            start += 1;
        }
        Ok(data[start..].to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_secrets_in_diagnostic_logs() {
        let s1 = redact_sensitive("POP3 command failed: PASS supersecret123\r\n");
        assert!(!s1.contains("supersecret123"));
        assert!(s1.contains("[REDACTED]"));

        let s2 = redact_sensitive("header Authorization: Bearer tok_abc123\n");
        assert!(!s2.contains("tok_abc123"));
    }
}
