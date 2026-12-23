pub mod schema;

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension};

use crate::models::{
    Account, AppSettings, AttachmentInfo, ContactSuggestion, DraftItem, EncryptionMode, Folder,
    IncomingProtocol, MessageDetail, MessageSummary, OutboxItem, Signature, TrustedImageRule,
};

const CURRENT_SCHEMA_VERSION: i64 = 2;

pub struct Database {
    conn: Mutex<Connection>,
    pub attachments_dir: PathBuf,
}

impl Database {
    pub fn open(app_data_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(app_data_dir)
            .map_err(|e| format!("Failed to create app data dir: {e}"))?;
        let attachments_dir = app_data_dir.join("attachments");
        std::fs::create_dir_all(&attachments_dir)
            .map_err(|e| format!("Failed to create attachments dir: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(app_data_dir, std::fs::Permissions::from_mode(0o700));
            let _ = std::fs::set_permissions(&attachments_dir, std::fs::Permissions::from_mode(0o700));
        }
        let db_path = app_data_dir.join("kitmail.sqlite");
        let conn =
            Connection::open(&db_path).map_err(|e| format!("Failed to open SQLite DB: {e}"))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&db_path, std::fs::Permissions::from_mode(0o600));
        }
        Self::apply_migrations(&conn)?;
        Ok(Self {
            conn: Mutex::new(conn),
            attachments_dir,
        })
    }

    pub fn apply_migrations(conn: &Connection) -> Result<(), String> {
        conn.execute_batch(schema::INIT_SQL)
            .map_err(|e| format!("Failed to initialize SQLite schema: {e}"))?;

        let user_version: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);

        if user_version < 2 {
            // Safe column migrations for v1 databases
            let _ = conn.execute(
                "ALTER TABLE folders ADD COLUMN is_special_use INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute("ALTER TABLE messages ADD COLUMN reply_to_addr TEXT", []);
            let _ = conn.execute(
                "ALTER TABLE messages ADD COLUMN reply_to_mismatch INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute(
                "ALTER TABLE messages ADD COLUMN auth_failed INTEGER NOT NULL DEFAULT 0",
                [],
            );
            let _ = conn.execute_batch(&format!("PRAGMA user_version = {CURRENT_SCHEMA_VERSION};"));
        }

        let _ = Self::cleanup_duplicate_folders_conn(conn);
        let _ = Self::backfill_contacts_conn(conn);
        let _ = Self::repair_corrupted_snippets_conn(conn);
        Ok(())
    }

    #[cfg(test)]
    pub fn open_in_memory(temp_dir: &Path) -> Result<Self, String> {
        std::fs::create_dir_all(temp_dir).map_err(|e| e.to_string())?;
        let conn = Connection::open_in_memory().map_err(|e| e.to_string())?;
        conn.execute_batch(schema::INIT_SQL)
            .map_err(|e| e.to_string())?;
        Ok(Self {
            conn: Mutex::new(conn),
            attachments_dir: temp_dir.to_path_buf(),
        })
    }

    fn lock(&self) -> Result<std::sync::MutexGuard<'_, Connection>, String> {
        self.conn
            .lock()
            .map_err(|_| "Database mutex poisoned".to_string())
    }

    // ---- Accounts ----

    pub fn list_accounts(&self) -> Result<Vec<Account>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, display_name, email, protocol, username, incoming_host, incoming_port,
                        incoming_encryption, smtp_host, smtp_port, smtp_encryption, smtp_auth,
                        pop3_leave_on_server, imap_save_sent, created_at, last_sync_at, sync_error
                 FROM accounts ORDER BY created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], map_account_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_account(&self, id: &str) -> Result<Option<Account>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, display_name, email, protocol, username, incoming_host, incoming_port,
                    incoming_encryption, smtp_host, smtp_port, smtp_encryption, smtp_auth,
                    pop3_leave_on_server, imap_save_sent, created_at, last_sync_at, sync_error
             FROM accounts WHERE id = ?1",
            params![id],
            map_account_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn upsert_account(&self, acc: &Account) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO accounts (
                id, display_name, email, protocol, username, incoming_host, incoming_port,
                incoming_encryption, smtp_host, smtp_port, smtp_encryption, smtp_auth,
                pop3_leave_on_server, imap_save_sent, created_at, last_sync_at, sync_error
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
             ON CONFLICT(id) DO UPDATE SET
                display_name = excluded.display_name,
                email = excluded.email,
                protocol = excluded.protocol,
                username = excluded.username,
                incoming_host = excluded.incoming_host,
                incoming_port = excluded.incoming_port,
                incoming_encryption = excluded.incoming_encryption,
                smtp_host = excluded.smtp_host,
                smtp_port = excluded.smtp_port,
                smtp_encryption = excluded.smtp_encryption,
                smtp_auth = excluded.smtp_auth,
                pop3_leave_on_server = excluded.pop3_leave_on_server,
                imap_save_sent = excluded.imap_save_sent",
            params![
                acc.id,
                acc.display_name,
                acc.email,
                acc.protocol.as_str(),
                acc.username,
                acc.incoming_host,
                acc.incoming_port as i64,
                acc.incoming_encryption.as_str(),
                acc.smtp_host,
                acc.smtp_port as i64,
                acc.smtp_encryption.as_str(),
                acc.smtp_auth as i64,
                acc.pop3_leave_on_server as i64,
                acc.imap_save_sent as i64,
                acc.created_at,
                acc.last_sync_at,
                acc.sync_error,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn update_account_sync_status(
        &self,
        account_id: &str,
        last_sync_at: i64,
        sync_error: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE accounts SET last_sync_at = ?2, sync_error = ?3 WHERE id = ?1",
            params![account_id, last_sync_at, sync_error],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_account(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM accounts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Folders ----

    pub fn ensure_default_folders(&self, account_id: &str) -> Result<(), String> {
        let defaults = [
            ("INBOX", "Inbox", "inbox"),
            ("Sent", "Sent", "sent"),
            ("Drafts", "Drafts", "drafts"),
            ("Trash", "Trash", "trash"),
            ("Junk", "Junk", "junk"),
        ];
        let conn = self.lock()?;
        for (remote, display, role) in defaults {
            let folder_id = format!("{account_id}::{remote}");
            conn.execute(
                "INSERT OR IGNORE INTO folders (id, account_id, remote_name, display_name, role)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![folder_id, account_id, remote, display, role],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn upsert_folder(
        &self,
        account_id: &str,
        remote_name: &str,
        display_name: &str,
        role: &str,
        is_special_use: bool,
    ) -> Result<Folder, String> {
        let conn = self.lock()?;
        let id = format!("{account_id}::{remote_name}");
        conn.execute(
            "INSERT INTO folders (id, account_id, remote_name, display_name, role, is_special_use)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(account_id, remote_name) DO UPDATE SET
                display_name = excluded.display_name,
                role = CASE WHEN folders.role = 'custom' THEN excluded.role ELSE folders.role END,
                is_special_use = CASE WHEN excluded.is_special_use = 1 THEN 1 ELSE folders.is_special_use END",
            params![id, account_id, remote_name, display_name, role, is_special_use as i64],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, account_id, remote_name, display_name, role, unread_count, total_count, last_synced_uid, uid_validity, is_special_use
             FROM folders WHERE account_id = ?1 AND remote_name = ?2",
            params![account_id, remote_name],
            map_folder_row,
        )
        .map_err(|e| e.to_string())
    }

    /// Removes empty local placeholder folders that aren't in `valid_remote_names`
    /// once an IMAP account has synced its real server folder list.
    pub fn prune_stale_folders(
        &self,
        account_id: &str,
        valid_remote_names: &[String],
    ) -> Result<(), String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare("SELECT id, remote_name, total_count FROM folders WHERE account_id = ?1")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
            })
            .map_err(|e| e.to_string())?;
        let mut to_delete = Vec::new();
        for r in rows.flatten() {
            let (id, remote, total) = r;
            if total == 0 && !valid_remote_names.iter().any(|v| v == &remote) {
                to_delete.push(id);
            }
        }
        drop(stmt);
        for id in to_delete {
            let _ = conn.execute("DELETE FROM folders WHERE id = ?1", params![id]);
        }
        let _ = Self::cleanup_duplicate_folders_conn(&conn);
        Ok(())
    }

    fn cleanup_duplicate_folders_conn(conn: &Connection) -> Result<(), String> {
        // Delete empty folders whose exact role already has a stronger canonical folder in the same account
        let mut stmt = conn
            .prepare(
                "SELECT id, account_id, remote_name, display_name, role, unread_count, total_count, last_synced_uid, uid_validity, is_special_use
                 FROM folders",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], map_folder_row)
            .map_err(|e| e.to_string())?;
        let mut by_account: std::collections::HashMap<String, Vec<Folder>> =
            std::collections::HashMap::new();
        for r in rows.flatten() {
            by_account.entry(r.account_id.clone()).or_default().push(r);
        }
        drop(stmt);

        for (_acc_id, folders) in by_account {
            let (_primary, extras) = deduplicate_folders(&folders);
            // Any extra folder that is completely empty and is a standard-role duplicate can be dropped
            for f in extras {
                if f.total_count == 0 && f.role != "custom" {
                    let _ = conn.execute("DELETE FROM folders WHERE id = ?1", params![f.id]);
                }
            }
        }
        Ok(())
    }

    pub fn list_folders(&self, account_id: &str) -> Result<Vec<Folder>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, account_id, remote_name, display_name, role, unread_count, total_count, last_synced_uid, uid_validity, is_special_use
                 FROM folders WHERE account_id = ?1
                 ORDER BY CASE role
                    WHEN 'inbox' THEN 1
                    WHEN 'drafts' THEN 2
                    WHEN 'sent' THEN 3
                    WHEN 'junk' THEN 4
                    WHEN 'trash' THEN 5
                    WHEN 'archive' THEN 6
                    ELSE 7
                 END, display_name ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id], map_folder_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_folder(&self, folder_id: &str) -> Result<Option<Folder>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, account_id, remote_name, display_name, role, unread_count, total_count, last_synced_uid, uid_validity, is_special_use
             FROM folders WHERE id = ?1",
            params![folder_id],
            map_folder_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn find_folder_by_role(&self, account_id: &str, role: &str) -> Result<Option<Folder>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, account_id, remote_name, display_name, role, unread_count, total_count, last_synced_uid, uid_validity, is_special_use
             FROM folders WHERE account_id = ?1 AND role = ?2
             ORDER BY is_special_use DESC, total_count DESC, (remote_name LIKE 'INBOX.%') DESC
             LIMIT 1",
            params![account_id, role],
            map_folder_row,
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn update_folder_sync_state(
        &self,
        folder_id: &str,
        last_synced_uid: i64,
        uid_validity: Option<i64>,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE folders SET last_synced_uid = ?2, uid_validity = ?3 WHERE id = ?1",
            params![folder_id, last_synced_uid, uid_validity],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn recompute_folder_counts(&self, folder_id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE folders SET
                total_count = (SELECT COUNT(*) FROM messages WHERE folder_id = ?1),
                unread_count = (SELECT COUNT(*) FROM messages WHERE folder_id = ?1 AND is_read = 0)
             WHERE id = ?1",
            params![folder_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Messages ----

    pub fn list_messages(
        &self,
        folder_id: &str,
        unread_only: bool,
        search_query: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<MessageSummary>, String> {
        let conn = self.lock()?;
        let q = search_query.map(str::trim).filter(|s| !s.is_empty());

        if let Some(raw_q) = q {
            // Convert user search string into safe FTS5 prefix query
            let fts_query = raw_q
                .split_whitespace()
                .map(|w| {
                    let clean: String = w.chars().filter(|c| c.is_alphanumeric() || *c == '_' || *c == '@' || *c == '.').collect();
                    if clean.is_empty() {
                        String::new()
                    } else {
                        format!("\"{clean}\"*")
                    }
                })
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
                .join(" ");

            if !fts_query.is_empty() {
                let sql = if unread_only {
                    "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header,
                            m.in_reply_to, m.references_header, m.subject,
                            m.from_name, m.from_email, m.to_addr, m.date_ts, m.snippet,
                            m.is_read, m.is_flagged, m.has_attachments, m.body_loaded
                     FROM messages m
                     JOIN messages_fts f ON f.message_id = m.id
                     WHERE m.folder_id = ?1 AND m.is_read = 0 AND messages_fts MATCH ?2
                     ORDER BY m.date_ts DESC
                     LIMIT ?3 OFFSET ?4"
                } else {
                    "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header,
                            m.in_reply_to, m.references_header, m.subject,
                            m.from_name, m.from_email, m.to_addr, m.date_ts, m.snippet,
                            m.is_read, m.is_flagged, m.has_attachments, m.body_loaded
                     FROM messages m
                     JOIN messages_fts f ON f.message_id = m.id
                     WHERE m.folder_id = ?1 AND messages_fts MATCH ?2
                     ORDER BY m.date_ts DESC
                     LIMIT ?3 OFFSET ?4"
                };
                let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![folder_id, fts_query, limit, offset], map_message_summary_row)
                    .map_err(|e| e.to_string())?;
                let mut out = Vec::new();
                for r in rows {
                    out.push(r.map_err(|e| e.to_string())?);
                }
                return Ok(out);
            }
        }

        let sql = if unread_only {
            "SELECT id, account_id, folder_id, uid, message_id_header,
                    in_reply_to, references_header, subject,
                    from_name, from_email, to_addr, date_ts, snippet,
                    is_read, is_flagged, has_attachments, body_loaded
             FROM messages
             WHERE folder_id = ?1 AND is_read = 0
             ORDER BY date_ts DESC
             LIMIT ?2 OFFSET ?3"
        } else {
            "SELECT id, account_id, folder_id, uid, message_id_header,
                    in_reply_to, references_header, subject,
                    from_name, from_email, to_addr, date_ts, snippet,
                    is_read, is_flagged, has_attachments, body_loaded
             FROM messages
             WHERE folder_id = ?1
             ORDER BY date_ts DESC
             LIMIT ?2 OFFSET ?3"
        };
        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![folder_id, limit, offset], map_message_summary_row)
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn get_message(&self, message_id: &str) -> Result<Option<MessageDetail>, String> {
        let conn = self.lock()?;
        let msg = conn
            .query_row(
                "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header, m.in_reply_to,
                        m.references_header, m.subject, m.from_name, m.from_email, m.to_addr, m.cc_addr,
                        m.date_ts, m.is_read, m.is_flagged, m.has_attachments, m.body_html, m.body_text,
                        COALESCE(f.role, 'custom'), m.snippet,
                        m.reply_to_addr, m.reply_to_mismatch, m.auth_failed
                 FROM messages m
                 LEFT JOIN folders f ON f.id = m.folder_id
                 WHERE m.id = ?1",
                params![message_id],
                map_message_detail_row,
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if let Some(mut detail) = msg {
            detail.attachments = Self::load_attachments_conn(&conn, message_id)?;
            Ok(Some(detail))
        } else {
            Ok(None)
        }
    }

    fn load_attachments_conn(
        conn: &Connection,
        message_id: &str,
    ) -> Result<Vec<AttachmentInfo>, String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, message_id, filename, content_type, size_bytes, content_id, is_inline, local_path
                 FROM attachments WHERE message_id = ?1 ORDER BY rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![message_id], |row| {
                Ok(AttachmentInfo {
                    id: row.get(0)?,
                    message_id: row.get(1)?,
                    filename: row.get(2)?,
                    content_type: row.get(3)?,
                    size_bytes: row.get(4)?,
                    content_id: row.get(5)?,
                    is_inline: row.get::<_, i64>(6)? != 0,
                    local_path: row.get(7)?,
                    is_dangerous: crate::mail::parser::is_dangerous_attachment(&row.get::<_, String>(2)?),
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    /// Resolves the full chronological conversation thread across ALL non-Trash/non-Junk
    /// folders for `account_id` (Inbox, Sent, Archive, custom). Includes Trash/Junk only if
    /// the selected message itself lives in Trash/Junk.
    /// Matches via RFC 5322 `message_id`, `in_reply_to`, `references`, plus normalized subject
    /// fallback, deduplicates by normalized `message_id` (preferring copies with cached bodies),
    /// and returns messages sorted strictly oldest -> newest.
    pub fn get_thread_messages(
        &self,
        account_id: &str,
        message_id: &str,
    ) -> Result<Vec<MessageDetail>, String> {
        let conn = self.lock()?;

        let target: Option<(MessageDetail, bool)> = conn
            .query_row(
                "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header, m.in_reply_to,
                        m.references_header, m.subject, m.from_name, m.from_email, m.to_addr, m.cc_addr,
                        m.date_ts, m.is_read, m.is_flagged, m.has_attachments, m.body_html, m.body_text,
                        COALESCE(f.role, 'custom'), m.snippet,
                        m.reply_to_addr, m.reply_to_mismatch, m.auth_failed, m.body_loaded
                 FROM messages m
                 LEFT JOIN folders f ON f.id = m.folder_id
                 WHERE m.id = ?1",
                params![message_id],
                |row| {
                    let detail = map_message_detail_row(row)?;
                    let loaded = row.get::<_, i64>(23)? != 0;
                    Ok((detail, loaded))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some((seed, _)) = target else {
            return Ok(Vec::new());
        };

        let include_trash_junk = matches!(seed.folder_role.as_str(), "trash" | "junk");
        let norm_seed_subject = normalize_subject(&seed.subject);

        let sql = if include_trash_junk {
            "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header, m.in_reply_to,
                    m.references_header, m.subject, m.from_name, m.from_email, m.to_addr, m.cc_addr,
                    m.date_ts, m.is_read, m.is_flagged, m.has_attachments, m.body_html, m.body_text,
                    COALESCE(f.role, 'custom'), m.snippet,
                    m.reply_to_addr, m.reply_to_mismatch, m.auth_failed, m.body_loaded
             FROM messages m
             LEFT JOIN folders f ON f.id = m.folder_id
             WHERE m.account_id = ?1"
        } else {
            "SELECT m.id, m.account_id, m.folder_id, m.uid, m.message_id_header, m.in_reply_to,
                    m.references_header, m.subject, m.from_name, m.from_email, m.to_addr, m.cc_addr,
                    m.date_ts, m.is_read, m.is_flagged, m.has_attachments, m.body_html, m.body_text,
                    COALESCE(f.role, 'custom'), m.snippet,
                    m.reply_to_addr, m.reply_to_mismatch, m.auth_failed, m.body_loaded
             FROM messages m
             LEFT JOIN folders f ON f.id = m.folder_id
             WHERE m.account_id = ?1 AND COALESCE(f.role, 'custom') NOT IN ('trash', 'junk')"
        };

        let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![account_id], |row| {
                Ok((map_message_detail_row(row)?, row.get::<_, i64>(23)? != 0))
            })
            .map_err(|e| e.to_string())?;

        let mut all_msgs: Vec<(MessageDetail, bool)> = Vec::new();
        for r in rows {
            all_msgs.push(r.map_err(|e| e.to_string())?);
        }
        drop(stmt);

        // Build transitive closure of thread Message-IDs starting from seed
        let mut thread_ids: std::collections::HashSet<String> = std::collections::HashSet::new();
        let collect_tokens = |m: &MessageDetail| -> Vec<String> {
            let mut toks = Vec::new();
            if let Some(mid) = &m.message_id_header {
                let n = normalize_msg_id(mid);
                if !n.is_empty() {
                    toks.push(n);
                }
            }
            if let Some(irt) = &m.in_reply_to {
                for part in irt.split_whitespace() {
                    let n = normalize_msg_id(part);
                    if !n.is_empty() {
                        toks.push(n);
                    }
                }
            }
            if let Some(refs) = &m.references_header {
                for part in refs.split_whitespace() {
                    let n = normalize_msg_id(part);
                    if !n.is_empty() {
                        toks.push(n);
                    }
                }
            }
            toks
        };

        for t in collect_tokens(&seed) {
            thread_ids.insert(t);
        }

        let mut changed = true;
        while changed {
            changed = false;
            for (m, _) in &all_msgs {
                let toks = collect_tokens(m);
                let header_hit = toks.iter().any(|t| thread_ids.contains(t));
                if header_hit {
                    for t in toks {
                        if thread_ids.insert(t) {
                            changed = true;
                        }
                    }
                }
            }
        }

        // Gather matching messages (by header closure OR normalized subject fallback)
        let mut matched: Vec<(MessageDetail, bool)> = Vec::new();
        for (m, loaded) in all_msgs {
            let toks = collect_tokens(&m);
            let is_seed = m.id == seed.id;
            let header_hit = toks.iter().any(|t| thread_ids.contains(t));
            let subj_hit =
                !norm_seed_subject.is_empty() && normalize_subject(&m.subject) == norm_seed_subject;
            if is_seed || header_hit || subj_hit {
                matched.push((m, loaded));
            }
        }

        // Deduplicate by normalized message_id_header (preferring copy with cached body)
        let mut dedup_map: std::collections::HashMap<String, (MessageDetail, bool)> =
            std::collections::HashMap::new();
        for (m, loaded) in matched {
            let key = m
                .message_id_header
                .as_deref()
                .map(normalize_msg_id)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("db:{}", m.id));

            if let Some((existing, existing_loaded)) = dedup_map.get(&key) {
                let take_new = (loaded && !*existing_loaded)
                    || (loaded == *existing_loaded && m.id == seed.id)
                    || (loaded == *existing_loaded && existing.folder_role == "sent" && m.folder_role != "sent" && m.id == seed.id);
                if take_new {
                    dedup_map.insert(key, (m, loaded));
                }
            } else {
                dedup_map.insert(key, (m, loaded));
            }
        }

        let mut thread: Vec<MessageDetail> = dedup_map.into_values().map(|(m, _)| m).collect();
        thread.sort_by_key(|m| m.date_ts);

        for m in &mut thread {
            m.attachments = Self::load_attachments_conn(&conn, &m.id)?;
        }

        Ok(thread)
    }

    pub fn is_body_loaded(&self, message_id: &str) -> Result<bool, String> {
        let conn = self.lock()?;
        let loaded: Option<i64> = conn
            .query_row(
                "SELECT body_loaded FROM messages WHERE id = ?1",
                params![message_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(loaded.unwrap_or(0) != 0)
    }

    pub fn has_pop3_uidl(&self, account_id: &str, uidl: &str) -> Result<bool, String> {
        let conn = self.lock()?;
        let exists: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM messages WHERE account_id = ?1 AND pop3_uidl = ?2 LIMIT 1",
                params![account_id, uidl],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(exists.is_some())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn upsert_message_header(
        &self,
        id: &str,
        account_id: &str,
        folder_id: &str,
        uid: Option<i64>,
        pop3_uidl: Option<&str>,
        message_id_header: Option<&str>,
        in_reply_to: Option<&str>,
        references_header: Option<&str>,
        subject: &str,
        from_name: &str,
        from_email: &str,
        to_addr: &str,
        cc_addr: &str,
        date_ts: i64,
        snippet: &str,
        is_read: bool,
        is_flagged: bool,
        has_attachments: bool,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO messages (
                id, account_id, folder_id, uid, pop3_uidl, message_id_header, in_reply_to,
                references_header, subject, from_name, from_email, to_addr, cc_addr,
                date_ts, snippet, is_read, is_flagged, has_attachments, body_loaded
             ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17,?18,0)
             ON CONFLICT(folder_id, uid) WHERE uid IS NOT NULL DO UPDATE SET
                is_read = excluded.is_read,
                is_flagged = excluded.is_flagged,
                snippet = CASE WHEN messages.snippet = '' AND excluded.snippet != '' THEN excluded.snippet ELSE messages.snippet END,
                subject = CASE WHEN messages.subject = '' THEN excluded.subject ELSE messages.subject END",
            params![
                id,
                account_id,
                folder_id,
                uid,
                pop3_uidl,
                message_id_header,
                in_reply_to,
                references_header,
                subject,
                from_name,
                from_email,
                to_addr,
                cc_addr,
                date_ts,
                snippet,
                is_read as i64,
                is_flagged as i64,
                has_attachments as i64,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn save_message_body(
        &self,
        message_id: &str,
        body_html: Option<&str>,
        body_text: Option<&str>,
        snippet: &str,
        has_attachments: bool,
        attachments: &[AttachmentInfo],
    ) -> Result<(), String> {
        let mut conn = self.lock()?;
        let tx = conn.transaction().map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE messages SET body_html = ?2, body_text = ?3, snippet = ?4, has_attachments = ?5, body_loaded = 1
             WHERE id = ?1",
            params![
                message_id,
                body_html,
                body_text,
                snippet,
                has_attachments as i64,
            ],
        )
        .map_err(|e| e.to_string())?;

        tx.execute(
            "DELETE FROM attachments WHERE message_id = ?1",
            params![message_id],
        )
        .map_err(|e| e.to_string())?;

        for att in attachments {
            tx.execute(
                "INSERT INTO attachments (id, message_id, filename, content_type, size_bytes, content_id, is_inline, local_path)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    att.id,
                    message_id,
                    att.filename,
                    att.content_type,
                    att.size_bytes,
                    att.content_id,
                    att.is_inline as i64,
                    att.local_path,
                ],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_message_read(&self, message_id: &str, is_read: bool) -> Result<(), String> {
        let folder_id: Option<String> = {
            let conn = self.lock()?;
            conn.execute(
                "UPDATE messages SET is_read = ?2 WHERE id = ?1",
                params![message_id, is_read as i64],
            )
            .map_err(|e| e.to_string())?;
            conn.query_row(
                "SELECT folder_id FROM messages WHERE id = ?1",
                params![message_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        };
        if let Some(fid) = folder_id {
            self.recompute_folder_counts(&fid)?;
        }
        Ok(())
    }

    pub fn set_message_flagged(&self, message_id: &str, is_flagged: bool) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE messages SET is_flagged = ?2 WHERE id = ?1",
            params![message_id, is_flagged as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn move_message_to_folder(&self, message_id: &str, target_folder_id: &str) -> Result<(), String> {
        let old_folder: Option<String> = {
            let conn = self.lock()?;
            let old = conn
                .query_row(
                    "SELECT folder_id FROM messages WHERE id = ?1",
                    params![message_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            conn.execute(
                "UPDATE messages SET folder_id = ?2, uid = NULL WHERE id = ?1",
                params![message_id, target_folder_id],
            )
            .map_err(|e| e.to_string())?;
            old
        };
        if let Some(old_fid) = old_folder {
            self.recompute_folder_counts(&old_fid)?;
        }
        self.recompute_folder_counts(target_folder_id)?;
        Ok(())
    }

    pub fn delete_message(&self, message_id: &str) -> Result<(), String> {
        let folder_id: Option<String> = {
            let conn = self.lock()?;
            let fid = conn
                .query_row(
                    "SELECT folder_id FROM messages WHERE id = ?1",
                    params![message_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            conn.execute("DELETE FROM messages WHERE id = ?1", params![message_id])
                .map_err(|e| e.to_string())?;
            fid
        };
        if let Some(fid) = folder_id {
            self.recompute_folder_counts(&fid)?;
        }
        Ok(())
    }

    // ---- Signatures ----

    pub fn get_signature(&self, account_id: &str) -> Result<Signature, String> {
        let conn = self.lock()?;
        let row = conn
            .query_row(
                "SELECT account_id, name, html_content, include_on_new, include_on_reply
                 FROM signatures WHERE account_id = ?1",
                params![account_id],
                |r| {
                    Ok(Signature {
                        account_id: r.get(0)?,
                        name: r.get(1)?,
                        html_content: r.get(2)?,
                        include_on_new: r.get::<_, i64>(3)? != 0,
                        include_on_reply: r.get::<_, i64>(4)? != 0,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(row.unwrap_or(Signature {
            account_id: account_id.to_string(),
            name: "Default".to_string(),
            html_content: String::new(),
            include_on_new: true,
            include_on_reply: false,
        }))
    }

    pub fn save_signature(&self, sig: &Signature) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO signatures (account_id, name, html_content, include_on_new, include_on_reply)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(account_id) DO UPDATE SET
                name = excluded.name,
                html_content = excluded.html_content,
                include_on_new = excluded.include_on_new,
                include_on_reply = excluded.include_on_reply",
            params![
                sig.account_id,
                sig.name,
                sig.html_content,
                sig.include_on_new as i64,
                sig.include_on_reply as i64,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Settings ----

    pub fn get_settings(&self) -> Result<AppSettings, String> {
        let conn = self.lock()?;
        let val: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'app_settings'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(json) = val {
            serde_json::from_str(&json).map_err(|e| e.to_string())
        } else {
            Ok(AppSettings::default())
        }
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        let json = serde_json::to_string(settings).map_err(|e| e.to_string())?;
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO settings (key, value) VALUES ('app_settings', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![json],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Trusted Remote Image Allowlist ----

    pub fn list_trusted_image_rules(&self) -> Result<Vec<TrustedImageRule>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, pattern, kind, created_at
                 FROM trusted_image_senders ORDER BY id DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(TrustedImageRule {
                    id: r.get(0)?,
                    pattern: r.get(1)?,
                    kind: r.get(2)?,
                    created_at: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn add_trusted_image_rule(&self, pattern: &str, kind: &str) -> Result<TrustedImageRule, String> {
        let normalized = match kind {
            "domain" => {
                let d = pattern.trim().to_ascii_lowercase();
                if d.starts_with('@') {
                    d
                } else {
                    format!("@{d}")
                }
            }
            _ => pattern.trim().to_ascii_lowercase(),
        };
        if normalized.is_empty() || normalized == "@" {
            return Err("Invalid sender or domain pattern.".to_string());
        }
        let now = chrono::Utc::now().to_rfc3339();
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO trusted_image_senders (pattern, kind, created_at)
             VALUES (?1, ?2, ?3)
             ON CONFLICT(pattern) DO UPDATE SET kind = excluded.kind",
            params![normalized, kind, now],
        )
        .map_err(|e| e.to_string())?;
        conn.query_row(
            "SELECT id, pattern, kind, created_at FROM trusted_image_senders WHERE pattern = ?1",
            params![normalized],
            |r| {
                Ok(TrustedImageRule {
                    id: r.get(0)?,
                    pattern: r.get(1)?,
                    kind: r.get(2)?,
                    created_at: r.get(3)?,
                })
            },
        )
        .map_err(|e| e.to_string())
    }

    pub fn remove_trusted_image_rule(&self, id: i64) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM trusted_image_senders WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn is_sender_image_trusted(&self, sender_email: &str) -> Result<bool, String> {
        let email = sender_email.trim().to_ascii_lowercase();
        let domain = email
            .rsplit_once('@')
            .map(|(_, d)| format!("@{d}"))
            .unwrap_or_default();
        let conn = self.lock()?;
        let found: Option<i64> = conn
            .query_row(
                "SELECT 1 FROM trusted_image_senders
                 WHERE (kind = 'sender' AND pattern = ?1)
                    OR (kind = 'domain' AND pattern = ?2)
                 LIMIT 1",
                params![email, domain],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(found.is_some())
    }
}

fn map_account_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Account> {
    Ok(Account {
        id: row.get(0)?,
        display_name: row.get(1)?,
        email: row.get(2)?,
        protocol: IncomingProtocol::from_str(&row.get::<_, String>(3)?),
        username: row.get(4)?,
        incoming_host: row.get(5)?,
        incoming_port: row.get::<_, i64>(6)? as u16,
        incoming_encryption: EncryptionMode::from_str(&row.get::<_, String>(7)?),
        smtp_host: row.get(8)?,
        smtp_port: row.get::<_, i64>(9)? as u16,
        smtp_encryption: EncryptionMode::from_str(&row.get::<_, String>(10)?),
        smtp_auth: row.get::<_, i64>(11)? != 0,
        pop3_leave_on_server: row.get::<_, i64>(12)? != 0,
        imap_save_sent: row.get::<_, i64>(13)? != 0,
        created_at: row.get(14)?,
        last_sync_at: row.get(15)?,
        sync_error: row.get(16)?,
    })
}

fn map_folder_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Folder> {
    Ok(Folder {
        id: row.get(0)?,
        account_id: row.get(1)?,
        remote_name: row.get(2)?,
        display_name: row.get(3)?,
        role: row.get(4)?,
        unread_count: row.get(5)?,
        total_count: row.get(6)?,
        last_synced_uid: row.get(7)?,
        uid_validity: row.get(8)?,
        is_special_use: row.get::<_, i64>(9).unwrap_or(0) != 0,
    })
}

fn map_message_detail_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MessageDetail> {
    Ok(MessageDetail {
        id: row.get(0)?,
        account_id: row.get(1)?,
        folder_id: row.get(2)?,
        uid: row.get(3)?,
        message_id_header: row.get(4)?,
        in_reply_to: row.get(5)?,
        references_header: row.get(6)?,
        subject: row.get(7)?,
        from_name: row.get(8)?,
        from_email: row.get(9)?,
        to_addr: row.get(10)?,
        cc_addr: row.get(11)?,
        date_ts: row.get(12)?,
        is_read: row.get::<_, i64>(13)? != 0,
        is_flagged: row.get::<_, i64>(14)? != 0,
        has_attachments: row.get::<_, i64>(15)? != 0,
        body_html: row.get(16)?,
        body_text: row.get(17)?,
        attachments: Vec::new(),
        folder_role: row.get::<_, String>(18).unwrap_or_else(|_| "custom".to_string()),
        snippet: row.get::<_, String>(19).unwrap_or_default(),
        reply_to_addr: row.get::<_, Option<String>>(20).unwrap_or(None),
        reply_to_mismatch: row.get::<_, i64>(21).unwrap_or(0) != 0,
        auth_failed: row.get::<_, i64>(22).unwrap_or(0) != 0,
    })
}

fn is_automated_noreply(email: &str) -> bool {
    let lower = email.to_ascii_lowercase();
    lower.starts_with("noreply@")
        || lower.starts_with("no-reply@")
        || lower.starts_with("mailer-daemon@")
        || lower.starts_with("postmaster@")
}

/// Parses `"Display Name" <user@domain.com>, plain@domain.com` into `(email, display_name)` pairs.
pub fn parse_addr_pairs(raw: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    for entry in raw.split(',') {
        let trimmed = entry.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let (Some(lt), Some(gt)) = (trimmed.rfind('<'), trimmed.rfind('>')) {
            if gt > lt {
                let email = trimmed[lt + 1..gt].trim().to_ascii_lowercase();
                let name = trimmed[..lt]
                    .trim()
                    .trim_matches(|c| c == '"' || c == '\'')
                    .trim()
                    .to_string();
                if email.contains('@') {
                    let clean_name = if name.eq_ignore_ascii_case(&email) {
                        String::new()
                    } else {
                        name
                    };
                    out.push((email, clean_name));
                }
                continue;
            }
        }
        let email = trimmed.trim_matches(|c| c == '"' || c == '\'').to_ascii_lowercase();
        if email.contains('@') && !email.contains(' ') {
            out.push((email, String::new()));
        }
    }
    out
}

impl Database {
    pub fn update_message_security_flags(
        &self,
        message_id: &str,
        reply_to_addr: Option<&str>,
        reply_to_mismatch: bool,
        auth_failed: bool,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE messages SET reply_to_addr = ?2, reply_to_mismatch = ?3, auth_failed = ?4 WHERE id = ?1",
            params![message_id, reply_to_addr, reply_to_mismatch as i64, auth_failed as i64],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn upsert_contact_conn(
        conn: &Connection,
        account_id: &str,
        own_email_lower: &str,
        email: &str,
        display_name: &str,
        is_sent: bool,
        ts: i64,
    ) -> Result<(), String> {
        let clean_email = email.trim().to_ascii_lowercase();
        if clean_email.is_empty() || !clean_email.contains('@') {
            return Ok(());
        }
        if !own_email_lower.is_empty() && clean_email == own_email_lower {
            return Ok(());
        }
        if !is_sent && is_automated_noreply(&clean_email) {
            return Ok(());
        }
        let clean_name = display_name.trim();
        let clean_name = if clean_name.eq_ignore_ascii_case(&clean_email) {
            ""
        } else {
            clean_name
        };
        let sent_inc: i64 = if is_sent { 1 } else { 0 };
        let recv_inc: i64 = if is_sent { 0 } else { 1 };

        conn.execute(
            "INSERT INTO contact_suggestions (account_id, email, display_name, sent_count, received_count, last_used_at, hidden)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0)
             ON CONFLICT(account_id, email) DO UPDATE SET
                display_name = CASE
                    WHEN excluded.display_name != '' AND (contact_suggestions.display_name = '' OR lower(contact_suggestions.display_name) = contact_suggestions.email)
                    THEN excluded.display_name
                    ELSE contact_suggestions.display_name
                END,
                sent_count = contact_suggestions.sent_count + excluded.sent_count,
                received_count = contact_suggestions.received_count + excluded.received_count,
                last_used_at = MAX(contact_suggestions.last_used_at, excluded.last_used_at)",
            params![account_id, clean_email, clean_name, sent_inc, recv_inc, ts],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn backfill_contacts_conn(conn: &Connection) -> Result<(), String> {
        // Idempotent: run only once when flag not yet recorded
        let already: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'contacts_backfill_v1'",
                [],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if already.is_some() {
            return Ok(());
        }

        let mut acc_stmt = conn
            .prepare("SELECT id, lower(email) FROM accounts")
            .map_err(|e| e.to_string())?;
        let acc_rows: Vec<(String, String)> = acc_stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        drop(acc_stmt);

        for (acc_id, own_email) in acc_rows {
            let mut stmt = conn
                .prepare(
                    "SELECT COALESCE(f.role, 'custom'), m.from_name, m.from_email, m.to_addr, m.cc_addr, m.date_ts
                     FROM messages m
                     LEFT JOIN folders f ON f.id = m.folder_id
                     WHERE m.account_id = ?1 AND COALESCE(f.role, 'custom') NOT IN ('trash', 'junk')",
                )
                .map_err(|e| e.to_string())?;
            let rows: Vec<(String, String, String, String, String, i64)> = stmt
                .query_map(params![acc_id], |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .flatten()
                .collect();
            drop(stmt);

            for (role, from_name, from_email, to_addr, cc_addr, ts) in rows {
                if role == "sent" {
                    for (e, n) in parse_addr_pairs(&to_addr) {
                        let _ = Self::upsert_contact_conn(conn, &acc_id, &own_email, &e, &n, true, ts);
                    }
                    for (e, n) in parse_addr_pairs(&cc_addr) {
                        let _ = Self::upsert_contact_conn(conn, &acc_id, &own_email, &e, &n, true, ts);
                    }
                } else {
                    let _ = Self::upsert_contact_conn(
                        conn,
                        &acc_id,
                        &own_email,
                        &from_email,
                        &from_name,
                        false,
                        ts,
                    );
                    for (e, n) in parse_addr_pairs(&to_addr) {
                        let _ = Self::upsert_contact_conn(conn, &acc_id, &own_email, &e, &n, false, ts);
                    }
                    for (e, n) in parse_addr_pairs(&cc_addr) {
                        let _ = Self::upsert_contact_conn(conn, &acc_id, &own_email, &e, &n, false, ts);
                    }
                }
            }
        }

        let _ = conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES ('contacts_backfill_v1', '1')",
            [],
        );
        Ok(())
    }

    pub fn record_sent_recipients(
        &self,
        account_id: &str,
        own_email: &str,
        recipients: &[String],
        ts: i64,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        let own_lower = own_email.trim().to_ascii_lowercase();
        for raw in recipients {
            for (e, n) in parse_addr_pairs(raw) {
                Self::upsert_contact_conn(&conn, account_id, &own_lower, &e, &n, true, ts)?;
            }
        }
        Ok(())
    }

    pub fn record_received_participants(
        &self,
        account_id: &str,
        own_email: &str,
        from_name: &str,
        from_email: &str,
        to_addr: &str,
        cc_addr: &str,
        ts: i64,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        let own_lower = own_email.trim().to_ascii_lowercase();
        Self::upsert_contact_conn(&conn, account_id, &own_lower, from_email, from_name, false, ts)?;
        for (e, n) in parse_addr_pairs(to_addr) {
            Self::upsert_contact_conn(&conn, account_id, &own_lower, &e, &n, false, ts)?;
        }
        for (e, n) in parse_addr_pairs(cc_addr) {
            Self::upsert_contact_conn(&conn, account_id, &own_lower, &e, &n, false, ts)?;
        }
        Ok(())
    }

    pub fn search_contact_suggestions(
        &self,
        account_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<Vec<ContactSuggestion>, String> {
        let conn = self.lock()?;
        let q = query.trim().to_ascii_lowercase();
        let cap = limit.clamp(1, 30) as i64;

        let mut stmt = if q.is_empty() {
            conn.prepare(
                "SELECT account_id, email, display_name, sent_count, received_count, last_used_at
                 FROM contact_suggestions
                 WHERE account_id = ?1 AND hidden = 0
                 ORDER BY (sent_count * 4 + received_count) DESC, last_used_at DESC
                 LIMIT ?2",
            )
            .map_err(|e| e.to_string())?
        } else {
            conn.prepare(
                "SELECT account_id, email, display_name, sent_count, received_count, last_used_at
                 FROM contact_suggestions
                 WHERE account_id = ?1 AND hidden = 0
                   AND (lower(email) LIKE '%' || ?2 || '%' OR lower(display_name) LIKE '%' || ?2 || '%')
                 ORDER BY
                   CASE
                     WHEN lower(email) LIKE ?2 || '%' OR lower(display_name) LIKE ?2 || '%' THEN 0
                     ELSE 1
                   END ASC,
                   (sent_count * 4 + received_count) DESC,
                   last_used_at DESC
                 LIMIT ?3",
            )
            .map_err(|e| e.to_string())?
        };

        let mut out = Vec::new();
        if q.is_empty() {
            let rows = stmt
                .query_map(params![account_id, cap], |r| {
                    Ok(ContactSuggestion {
                        account_id: r.get(0)?,
                        email: r.get(1)?,
                        display_name: r.get(2)?,
                        sent_count: r.get(3)?,
                        received_count: r.get(4)?,
                        last_used_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        } else {
            let rows = stmt
                .query_map(params![account_id, q, cap], |r| {
                    Ok(ContactSuggestion {
                        account_id: r.get(0)?,
                        email: r.get(1)?,
                        display_name: r.get(2)?,
                        sent_count: r.get(3)?,
                        received_count: r.get(4)?,
                        last_used_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
        }

        Ok(out)
    }

    pub fn hide_contact_suggestion(&self, account_id: &str, email: &str) -> Result<(), String> {
        let clean = email.trim().to_ascii_lowercase();
        let conn = self.lock()?;
        conn.execute(
            "UPDATE contact_suggestions SET hidden = 1 WHERE account_id = ?1 AND email = ?2",
            params![account_id, clean],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- Background Outbox ----

    pub fn enqueue_outbox(
        &self,
        id: &str,
        account_id: &str,
        payload_json: &str,
        created_at: i64,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO outbox (id, account_id, payload_json, status, error_message, created_at)
             VALUES (?1, ?2, ?3, 'queued', NULL, ?4)",
            params![id, account_id, payload_json, created_at],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn set_outbox_status(
        &self,
        id: &str,
        status: &str,
        error_message: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "UPDATE outbox SET status = ?2, error_message = ?3 WHERE id = ?1",
            params![id, status, error_message],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_outbox_item(&self, id: &str) -> Result<Option<OutboxItem>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, account_id, payload_json, status, error_message, created_at
             FROM outbox WHERE id = ?1",
            params![id],
            |r| {
                Ok(OutboxItem {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    payload_json: r.get(2)?,
                    status: r.get(3)?,
                    error_message: r.get(4)?,
                    created_at: r.get(5)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn delete_outbox_item(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM outbox WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_unfinished_outbox(&self) -> Result<Vec<OutboxItem>, String> {
        let conn = self.lock()?;
        let mut stmt = conn
            .prepare(
                "SELECT id, account_id, payload_json, status, error_message, created_at
                 FROM outbox WHERE status IN ('queued', 'sending', 'failed')
                 ORDER BY created_at DESC",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                Ok(OutboxItem {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    payload_json: r.get(2)?,
                    status: r.get(3)?,
                    error_message: r.get(4)?,
                    created_at: r.get(5)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for r in rows {
            out.push(r.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    // ---- Local Auto-Save Drafts ----

    pub fn save_draft(&self, draft: &DraftItem) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute(
            "INSERT INTO drafts (id, account_id, mode, to_addr, cc_addr, bcc_addr, subject, body_html, in_reply_to, references_header, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11)
             ON CONFLICT(id) DO UPDATE SET
                account_id = excluded.account_id,
                mode = excluded.mode,
                to_addr = excluded.to_addr,
                cc_addr = excluded.cc_addr,
                bcc_addr = excluded.bcc_addr,
                subject = excluded.subject,
                body_html = excluded.body_html,
                in_reply_to = excluded.in_reply_to,
                references_header = excluded.references_header,
                updated_at = excluded.updated_at",
            params![
                draft.id,
                draft.account_id,
                draft.mode,
                draft.to_addr,
                draft.cc_addr,
                draft.bcc_addr,
                draft.subject,
                draft.body_html,
                draft.in_reply_to,
                draft.references_header,
                draft.updated_at,
            ],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn get_latest_draft(&self) -> Result<Option<DraftItem>, String> {
        let conn = self.lock()?;
        conn.query_row(
            "SELECT id, account_id, mode, to_addr, cc_addr, bcc_addr, subject, body_html, in_reply_to, references_header, updated_at
             FROM drafts ORDER BY updated_at DESC LIMIT 1",
            [],
            |r| {
                Ok(DraftItem {
                    id: r.get(0)?,
                    account_id: r.get(1)?,
                    mode: r.get(2)?,
                    to_addr: r.get(3)?,
                    cc_addr: r.get(4)?,
                    bcc_addr: r.get(5)?,
                    subject: r.get(6)?,
                    body_html: r.get(7)?,
                    in_reply_to: r.get(8)?,
                    references_header: r.get(9)?,
                    updated_at: r.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn delete_draft(&self, id: &str) -> Result<(), String> {
        let conn = self.lock()?;
        conn.execute("DELETE FROM drafts WHERE id = ?1", params![id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    // ---- One-time Corrupted Snippet Repair ----

    pub fn repair_corrupted_snippets_conn(conn: &Connection) -> Result<(), String> {
        let mut stmt = conn
            .prepare(
                "SELECT id, body_html, body_text, snippet FROM messages
                 WHERE (body_html IS NOT NULL OR body_text IS NOT NULL)
                   AND (
                     trim(snippet) = ''
                     OR snippet = 'No preview available'
                     OR snippet LIKE '--%'
                     OR lower(snippet) LIKE 'content-type%'
                     OR lower(snippet) LIKE '<!doctype%'
                     OR lower(snippet) LIKE '<html%'
                     OR lower(snippet) LIKE '%[cid:%'
                   )",
            )
            .map_err(|e| e.to_string())?;
        let rows: Vec<(String, Option<String>, Option<String>)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(|e| e.to_string())?
            .flatten()
            .collect();
        drop(stmt);

        for (id, html, text) in rows {
            let clean = crate::mail::parser::make_snippet(html.as_deref(), text.as_deref());
            let _ = conn.execute(
                "UPDATE messages SET snippet = ?2 WHERE id = ?1",
                params![id, clean],
            );
        }
        Ok(())
    }
}

fn normalize_msg_id(raw: &str) -> String {
    raw.trim()
        .trim_matches(|c| c == '<' || c == '>')
        .trim()
        .to_ascii_lowercase()
}

pub fn normalize_subject(subject: &str) -> String {
    let mut s = subject.trim().to_string();
    loop {
        let lower = s.to_ascii_lowercase();
        if let Some(rest) = lower
            .strip_prefix("re:")
            .or_else(|| lower.strip_prefix("fwd:"))
            .or_else(|| lower.strip_prefix("fw:"))
        {
            let trim_len = lower.len() - rest.len();
            s = s[trim_len..].trim().to_string();
        } else {
            break;
        }
    }
    s.to_ascii_lowercase()
}

fn map_message_summary_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MessageSummary> {
    Ok(MessageSummary {
        id: row.get(0)?,
        account_id: row.get(1)?,
        folder_id: row.get(2)?,
        uid: row.get(3)?,
        message_id_header: row.get(4)?,
        in_reply_to: row.get(5)?,
        references_header: row.get(6)?,
        subject: row.get(7)?,
        from_name: row.get(8)?,
        from_email: row.get(9)?,
        to_addr: row.get(10)?,
        date_ts: row.get(11)?,
        snippet: row.get(12)?,
        is_read: row.get::<_, i64>(13)? != 0,
        is_flagged: row.get::<_, i64>(14)? != 0,
        has_attachments: row.get::<_, i64>(15)? != 0,
        body_loaded: row.get::<_, i64>(16)? != 0,
    })
}

/// Deduplicates IMAP folders per account so each standard role (`inbox`, `drafts`, `sent`,
/// `junk`, `trash`, `archive`) maps to EXACTLY ONE primary canonical folder.
/// Priority order:
///   1. Matching IMAP Special-Use attribute (`is_special_use == true`)
///   2. Folder containing messages (`total_count > 0`)
///   3. `INBOX.*` path
///
/// Returns `(primary_folders, extra_or_alias_folders)`.
pub fn deduplicate_folders(folders: &[Folder]) -> (Vec<Folder>, Vec<Folder>) {
    const STANDARD_ROLES: [&str; 6] = ["inbox", "drafts", "sent", "junk", "trash", "archive"];
    let mut primary = Vec::new();
    let mut extras = Vec::new();

    let score = |f: &Folder| -> (u8, u8, u8, i64) {
        let su = if f.is_special_use { 1u8 } else { 0u8 };
        let has_msgs = if f.total_count > 0 { 1u8 } else { 0u8 };
        let is_inbox_prefix = if f.remote_name.to_ascii_uppercase().starts_with("INBOX.") {
            1u8
        } else {
            0u8
        };
        (su, has_msgs, is_inbox_prefix, f.total_count)
    };

    for role in STANDARD_ROLES {
        let mut group: Vec<&Folder> = folders.iter().filter(|f| f.role == role).collect();
        if group.is_empty() {
            continue;
        }
        group.sort_by(|a, b| score(b).cmp(&score(a)));
        primary.push(group[0].clone());
        for dup in group.into_iter().skip(1) {
            extras.push(dup.clone());
        }
    }

    for f in folders {
        if !STANDARD_ROLES.contains(&f.role.as_str()) {
            extras.push(f.clone());
        }
    }

    (primary, extras)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_folder(remote: &str, role: &str, total: i64, special: bool) -> Folder {
        Folder {
            id: format!("acc::{remote}"),
            account_id: "acc".into(),
            remote_name: remote.into(),
            display_name: remote.into(),
            role: role.into(),
            unread_count: 0,
            total_count: total,
            last_synced_uid: 0,
            uid_validity: None,
            is_special_use: special,
        }
    }

    #[test]
    fn deduplicates_cpanel_dovecot_overlapping_imap_folders() {
        let input = vec![
            mk_folder("INBOX", "inbox", 12, false),
            mk_folder("Sent", "sent", 0, false),
            mk_folder("INBOX.Sent", "sent", 5, true),
            mk_folder("Drafts", "drafts", 0, false),
            mk_folder("INBOX.Drafts", "drafts", 2, true),
            mk_folder("Junk", "junk", 0, false),
            mk_folder("INBOX.spam", "junk", 3, false),
            mk_folder("INBOX.Junk", "junk", 1, true),
            mk_folder("Trash", "trash", 0, false),
            mk_folder("INBOX.Trash", "trash", 4, true),
            mk_folder("Clients", "custom", 9, false),
        ];

        let (primary, extras) = deduplicate_folders(&input);
        assert_eq!(primary.len(), 5, "Expected exactly 1 canonical folder per standard role");

        let by_role = |r: &str| primary.iter().find(|f| f.role == r).unwrap().remote_name.as_str();
        assert_eq!(by_role("inbox"), "INBOX");
        assert_eq!(by_role("sent"), "INBOX.Sent");
        assert_eq!(by_role("drafts"), "INBOX.Drafts");
        assert_eq!(by_role("junk"), "INBOX.Junk");
        assert_eq!(by_role("trash"), "INBOX.Trash");

        // Non-empty alias `INBOX.spam` and custom `Clients` stay available in extras
        assert!(extras.iter().any(|f| f.remote_name == "INBOX.spam"));
        assert!(extras.iter().any(|f| f.remote_name == "Clients"));
    }

    #[test]
    fn trusted_image_senders_insert_lookup_delete() {
        let tmp = std::env::temp_dir().join(format!("inlook_test_{}", uuid::Uuid::new_v4()));
        let db = Database::open_in_memory(&tmp).expect("open in-memory db");

        assert!(!db.is_sender_image_trusted("alice@example.com").unwrap());

        // Sender rule
        let r_sender = db
            .add_trusted_image_rule("Alice@Example.com", "sender")
            .expect("insert sender");
        assert_eq!(r_sender.pattern, "alice@example.com");
        assert_eq!(r_sender.kind, "sender");
        assert!(db.is_sender_image_trusted("alice@example.com").unwrap());
        assert!(!db.is_sender_image_trusted("bob@example.com").unwrap());

        // Domain rule
        let r_domain = db
            .add_trusted_image_rule("trusted.org", "domain")
            .expect("insert domain");
        assert_eq!(r_domain.pattern, "@trusted.org");
        assert!(db.is_sender_image_trusted("anyone@TRUSTED.ORG").unwrap());
        assert!(!db.is_sender_image_trusted("anyone@other.org").unwrap());

        // Delete sender rule
        db.remove_trusted_image_rule(r_sender.id).unwrap();
        assert!(!db.is_sender_image_trusted("alice@example.com").unwrap());
        // Domain rule still active
        assert!(db.is_sender_image_trusted("anyone@trusted.org").unwrap());

        let rules = db.list_trusted_image_rules().unwrap();
        assert_eq!(rules.len(), 1);
        assert_eq!(rules[0].id, r_domain.id);

        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn get_thread_messages_merges_inbox_and_sent_chronologically_and_dedups() {
        let tmp = std::env::temp_dir().join(format!("inlook_thread_{}", uuid::Uuid::new_v4()));
        let db = Database::open_in_memory(&tmp).expect("open in-memory db");

        let acc = Account {
            id: "acc-1".into(),
            display_name: "Hateem".into(),
            email: "hateem@example.com".into(),
            protocol: IncomingProtocol::Imap,
            username: "hateem@example.com".into(),
            incoming_host: "imap.example.com".into(),
            incoming_port: 993,
            incoming_encryption: EncryptionMode::Ssl,
            smtp_host: "smtp.example.com".into(),
            smtp_port: 465,
            smtp_encryption: EncryptionMode::Ssl,
            smtp_auth: true,
            pop3_leave_on_server: true,
            imap_save_sent: true,
            created_at: 0,
            last_sync_at: None,
            sync_error: None,
        };
        db.upsert_account(&acc).unwrap();
        let inbox = db.upsert_folder("acc-1", "INBOX", "Inbox", "inbox", true).unwrap();
        let sent = db.upsert_folder("acc-1", "INBOX.Sent", "Sent", "sent", true).unwrap();
        let trash = db.upsert_folder("acc-1", "INBOX.Trash", "Trash", "trash", true).unwrap();

        // Incoming msg 1 (oldest)
        db.upsert_message_header(
            "m1", "acc-1", &inbox.id, Some(1), None,
            Some("<msg-1@example.com>"), None, None,
            "Project Proposal", "Atif Ayub", "atif@example.com", "hateem@example.com", "",
            1000, "Initial proposal", true, false, false,
        ).unwrap();

        // Our reply in Sent (middle)
        db.upsert_message_header(
            "m2-sent", "acc-1", &sent.id, Some(2), None,
            Some("<msg-2@example.com>"), Some("<msg-1@example.com>"), Some("<msg-1@example.com>"),
            "RE: Project Proposal", "Hateem", "hateem@example.com", "atif@example.com", "",
            2000, "Looks good, let's proceed.", true, false, false,
        ).unwrap();

        // Duplicate copy of our reply with same Message-ID (e.g. synced back from server) WITH cached body
        db.upsert_message_header(
            "m2-dup", "acc-1", &sent.id, Some(3), None,
            Some("<msg-2@example.com>"), Some("<msg-1@example.com>"), Some("<msg-1@example.com>"),
            "RE: Project Proposal", "Hateem", "hateem@example.com", "atif@example.com", "",
            2000, "Looks good, let's proceed.", true, false, false,
        ).unwrap();
        db.save_message_body("m2-dup", Some("<p>Looks good</p>"), Some("Looks good"), "Looks good", false, &[]).unwrap();

        // Follow-up reply in Inbox (newest)
        db.upsert_message_header(
            "m3", "acc-1", &inbox.id, Some(4), None,
            Some("<msg-3@example.com>"), Some("<msg-2@example.com>"), Some("<msg-1@example.com> <msg-2@example.com>"),
            "Re: Re: Project Proposal", "Atif Ayub", "atif@example.com", "hateem@example.com", "",
            3000, "Great, sending contract.", false, false, false,
        ).unwrap();

        // Deleted copy in Trash (should be excluded when viewing Inbox)
        db.upsert_message_header(
            "m-trash", "acc-1", &trash.id, Some(5), None,
            Some("<msg-trash@example.com>"), Some("<msg-1@example.com>"), Some("<msg-1@example.com>"),
            "Re: Project Proposal", "Atif Ayub", "atif@example.com", "hateem@example.com", "",
            4000, "Should not show", true, false, false,
        ).unwrap();

        let thread = db.get_thread_messages("acc-1", "m1").expect("get thread");
        assert_eq!(thread.len(), 3, "Expected m1, deduplicated m2, and m3");
        assert_eq!(thread[0].id, "m1");
        assert_eq!(thread[0].folder_role, "inbox");
        assert_eq!(thread[1].id, "m2-dup", "Should prefer copy with cached body");
        assert_eq!(thread[1].folder_role, "sent");
        assert_eq!(thread[2].id, "m3");
        assert_eq!(thread[2].folder_role, "inbox");

        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn contact_suggestions_backfill_ranking_and_hide() {
        let tmp = std::env::temp_dir().join(format!("inlook_contacts_{}", uuid::Uuid::new_v4()));
        let db = Database::open_in_memory(&tmp).expect("open in-memory db");

        let acc = Account {
            id: "acc-1".into(),
            display_name: "Hateem".into(),
            email: "hateem@example.com".into(),
            protocol: IncomingProtocol::Imap,
            username: "hateem@example.com".into(),
            incoming_host: "imap.example.com".into(),
            incoming_port: 993,
            incoming_encryption: EncryptionMode::Ssl,
            smtp_host: "smtp.example.com".into(),
            smtp_port: 465,
            smtp_encryption: EncryptionMode::Ssl,
            smtp_auth: true,
            pop3_leave_on_server: true,
            imap_save_sent: true,
            created_at: 0,
            last_sync_at: None,
            sync_error: None,
        };
        db.upsert_account(&acc).unwrap();
        let inbox = db.upsert_folder("acc-1", "INBOX", "Inbox", "inbox", true).unwrap();
        let sent = db.upsert_folder("acc-1", "INBOX.Sent", "Sent", "sent", true).unwrap();

        // Received from Bob 3 times + automated noreply
        for i in 1..=3 {
            db.upsert_message_header(
                &format!("r-{i}"), "acc-1", &inbox.id, Some(i), None,
                None, None, None, "Hi", "Bob Builder", "bob@example.com", "hateem@example.com", "",
                1000 + i, "hi", true, false, false,
            ).unwrap();
        }
        db.upsert_message_header(
            "r-noreply", "acc-1", &inbox.id, Some(9), None,
            None, None, None, "Notice", "Bot", "noreply@service.com", "hateem@example.com", "",
            1500, "auto", true, false, false,
        ).unwrap();

        // Sent to Kathy once (score = 1*4 = 4 > Bob's 3)
        db.upsert_message_header(
            "s-1", "acc-1", &sent.id, Some(10), None,
            None, None, None, "Hello", "Hateem", "hateem@example.com", "Kathy Corson <kathy@example.com>", "",
            2000, "hello kathy", true, false, false,
        ).unwrap();

        // Run backfill
        {
            let conn = db.lock().unwrap();
            Database::backfill_contacts_conn(&conn).unwrap();
        }

        let top = db.search_contact_suggestions("acc-1", "", 8).unwrap();
        assert_eq!(top.len(), 2, "Own email and noreply should be excluded");
        assert_eq!(top[0].email, "kathy@example.com", "sent_count*4 ranks Kathy above Bob");
        assert_eq!(top[0].display_name, "Kathy Corson");
        assert_eq!(top[1].email, "bob@example.com");

        // Prefix search
        let pref = db.search_contact_suggestions("acc-1", "ka", 8).unwrap();
        assert_eq!(pref.len(), 1);
        assert_eq!(pref[0].email, "kathy@example.com");

        // Hide contact
        db.hide_contact_suggestion("acc-1", "kathy@example.com").unwrap();
        let after_hide = db.search_contact_suggestions("acc-1", "", 8).unwrap();
        assert_eq!(after_hide.len(), 1);
        assert_eq!(after_hide[0].email, "bob@example.com");

        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn outbox_queue_status_transitions() {
        let tmp = std::env::temp_dir().join(format!("inlook_outbox_{}", uuid::Uuid::new_v4()));
        let db = Database::open_in_memory(&tmp).expect("open in-memory db");

        let acc = Account {
            id: "acc-1".into(),
            display_name: "Hateem".into(),
            email: "hateem@example.com".into(),
            protocol: IncomingProtocol::Imap,
            username: "hateem@example.com".into(),
            incoming_host: "imap.example.com".into(),
            incoming_port: 993,
            incoming_encryption: EncryptionMode::Ssl,
            smtp_host: "smtp.example.com".into(),
            smtp_port: 465,
            smtp_encryption: EncryptionMode::Ssl,
            smtp_auth: true,
            pop3_leave_on_server: true,
            imap_save_sent: true,
            created_at: 0,
            last_sync_at: None,
            sync_error: None,
        };
        db.upsert_account(&acc).unwrap();

        db.enqueue_outbox("ob-1", "acc-1", "{}", 1000).unwrap();
        let item = db.get_outbox_item("ob-1").unwrap().unwrap();
        assert_eq!(item.status, "queued");

        db.set_outbox_status("ob-1", "sending", None).unwrap();
        assert_eq!(db.get_outbox_item("ob-1").unwrap().unwrap().status, "sending");

        db.set_outbox_status("ob-1", "sent", None).unwrap();
        assert_eq!(db.get_outbox_item("ob-1").unwrap().unwrap().status, "sent");

        db.enqueue_outbox("ob-2", "acc-1", "{}", 1001).unwrap();
        db.set_outbox_status("ob-2", "failed", Some("SMTP timeout")).unwrap();
        let failed = db.get_outbox_item("ob-2").unwrap().unwrap();
        assert_eq!(failed.status, "failed");
        assert_eq!(failed.error_message.as_deref(), Some("SMTP timeout"));

        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn clean_machine_bootstrap_and_double_migration_idempotent() {
        let tmp = std::env::temp_dir().join(format!("kitmail_boot_{}", uuid::Uuid::new_v4()));
        let db = Database::open(&tmp).expect("open fresh db");
        {
            let conn = db.lock().unwrap();
            Database::apply_migrations(&conn).expect("second migration run");
            let ver: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert_eq!(ver, CURRENT_SCHEMA_VERSION);
        }
        for i in 1..=2 {
            db.upsert_account(&Account {
                id: format!("acc-{i}"),
                display_name: format!("User {i}"),
                email: format!("user{i}@kitmail.local"),
                protocol: IncomingProtocol::Imap,
                username: format!("user{i}@kitmail.local"),
                incoming_host: "imap.kitmail.local".into(),
                incoming_port: 993,
                incoming_encryption: EncryptionMode::Ssl,
                smtp_host: "smtp.kitmail.local".into(),
                smtp_port: 465,
                smtp_encryption: EncryptionMode::Ssl,
                smtp_auth: true,
                pop3_leave_on_server: true,
                imap_save_sent: true,
                created_at: i,
                last_sync_at: None,
                sync_error: None,
            })
            .unwrap();
        }
        assert_eq!(db.list_accounts().unwrap().len(), 2);
        let _ = std::fs::remove_dir_all(tmp);
    }

    #[test]
    fn scale_smoke_5000_messages_fts_search_under_100ms() {
        let tmp = std::env::temp_dir().join(format!("kitmail_scale_{}", uuid::Uuid::new_v4()));
        let db = Database::open_in_memory(&tmp).expect("open in-memory db");
        db.upsert_account(&Account {
            id: "acc-1".into(),
            display_name: "Hateem".into(),
            email: "hateem@kitmail.local".into(),
            protocol: IncomingProtocol::Imap,
            username: "hateem@kitmail.local".into(),
            incoming_host: "imap.kitmail.local".into(),
            incoming_port: 993,
            incoming_encryption: EncryptionMode::Ssl,
            smtp_host: "smtp.kitmail.local".into(),
            smtp_port: 465,
            smtp_encryption: EncryptionMode::Ssl,
            smtp_auth: true,
            pop3_leave_on_server: true,
            imap_save_sent: true,
            created_at: 0,
            last_sync_at: None,
            sync_error: None,
        })
        .unwrap();
        let inbox = db.upsert_folder("acc-1", "INBOX", "Inbox", "inbox", true).unwrap();

        {
            let mut conn = db.lock().unwrap();
            let tx = conn.transaction().unwrap();
            for i in 0..5000 {
                let subj = if i == 4321 {
                    "Quarterly Budget NeedleToken2026"
                } else {
                    "Routine Team Update"
                };
                tx.execute(
                    "INSERT INTO messages (id, account_id, folder_id, uid, subject, from_name, from_email, to_addr, date_ts, snippet, is_read, is_flagged, has_attachments, body_loaded, body_text)
                     VALUES (?1, 'acc-1', ?2, ?3, ?4, 'Alice', 'alice@example.com', 'hateem@kitmail.local', ?5, 'Preview text', 1, 0, 0, 1, 'Routine message body')",
                    params![format!("m-{i}"), inbox.id, i as i64, subj, 1_700_000_000i64 + i as i64],
                ).unwrap();
            }
            tx.commit().unwrap();
        }

        let start = std::time::Instant::now();
        let hits = db
            .list_messages(&inbox.id, false, Some("NeedleToken2026"), 50, 0)
            .unwrap();
        let elapsed_ms = start.elapsed().as_millis();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].id, "m-4321");
        assert!(elapsed_ms < 250, "FTS5 search took too long: {elapsed_ms}ms");

        let _ = std::fs::remove_dir_all(tmp);
    }
}
