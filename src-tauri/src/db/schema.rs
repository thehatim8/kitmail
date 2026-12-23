pub const INIT_SQL: &str = r#"
PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL,
    protocol TEXT NOT NULL CHECK(protocol IN ('IMAP', 'POP3')),
    username TEXT NOT NULL,
    incoming_host TEXT NOT NULL,
    incoming_port INTEGER NOT NULL,
    incoming_encryption TEXT NOT NULL CHECK(incoming_encryption IN ('SSL', 'STARTTLS', 'NONE')),
    smtp_host TEXT NOT NULL,
    smtp_port INTEGER NOT NULL,
    smtp_encryption TEXT NOT NULL CHECK(smtp_encryption IN ('SSL', 'STARTTLS', 'NONE')),
    smtp_auth INTEGER NOT NULL DEFAULT 1,
    pop3_leave_on_server INTEGER NOT NULL DEFAULT 1,
    imap_save_sent INTEGER NOT NULL DEFAULT 1,
    created_at INTEGER NOT NULL,
    last_sync_at INTEGER,
    sync_error TEXT
);

CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    remote_name TEXT NOT NULL,
    display_name TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'custom',
    unread_count INTEGER NOT NULL DEFAULT 0,
    total_count INTEGER NOT NULL DEFAULT 0,
    last_synced_uid INTEGER NOT NULL DEFAULT 0,
    uid_validity INTEGER,
    is_special_use INTEGER NOT NULL DEFAULT 0,
    UNIQUE(account_id, remote_name),
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    folder_id TEXT NOT NULL,
    uid INTEGER,
    pop3_uidl TEXT,
    message_id_header TEXT,
    in_reply_to TEXT,
    references_header TEXT,
    subject TEXT NOT NULL DEFAULT '',
    from_name TEXT NOT NULL DEFAULT '',
    from_email TEXT NOT NULL DEFAULT '',
    to_addr TEXT NOT NULL DEFAULT '',
    cc_addr TEXT NOT NULL DEFAULT '',
    date_ts INTEGER NOT NULL DEFAULT 0,
    snippet TEXT NOT NULL DEFAULT '',
    is_read INTEGER NOT NULL DEFAULT 0,
    is_flagged INTEGER NOT NULL DEFAULT 0,
    has_attachments INTEGER NOT NULL DEFAULT 0,
    body_loaded INTEGER NOT NULL DEFAULT 0,
    body_html TEXT,
    body_text TEXT,
    reply_to_addr TEXT,
    reply_to_mismatch INTEGER NOT NULL DEFAULT 0,
    auth_failed INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE,
    FOREIGN KEY(folder_id) REFERENCES folders(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_folder_date ON messages(folder_id, date_ts DESC);
CREATE INDEX IF NOT EXISTS idx_messages_account_uid ON messages(account_id, folder_id, uid);
CREATE INDEX IF NOT EXISTS idx_messages_pop3_uidl ON messages(account_id, pop3_uidl);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_folder_uid_unique
    ON messages(folder_id, uid) WHERE uid IS NOT NULL;

CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    content_id TEXT,
    is_inline INTEGER NOT NULL DEFAULT 0,
    local_path TEXT NOT NULL,
    FOREIGN KEY(message_id) REFERENCES messages(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);

CREATE TABLE IF NOT EXISTS signatures (
    account_id TEXT PRIMARY KEY,
    name TEXT NOT NULL DEFAULT 'Default',
    html_content TEXT NOT NULL DEFAULT '',
    include_on_new INTEGER NOT NULL DEFAULT 1,
    include_on_reply INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS trusted_image_senders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pattern TEXT UNIQUE NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('sender', 'domain')),
    created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contact_suggestions (
    account_id TEXT NOT NULL,
    email TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    sent_count INTEGER NOT NULL DEFAULT 0,
    received_count INTEGER NOT NULL DEFAULT 0,
    last_used_at INTEGER NOT NULL DEFAULT 0,
    hidden INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY(account_id, email),
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_contacts_acc_email ON contact_suggestions(account_id, hidden, email);
CREATE INDEX IF NOT EXISTS idx_contacts_acc_name ON contact_suggestions(account_id, hidden, display_name);

CREATE TABLE IF NOT EXISTS outbox (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('queued', 'sending', 'sent', 'failed')),
    error_message TEXT,
    created_at INTEGER NOT NULL,
    FOREIGN KEY(account_id) REFERENCES accounts(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_outbox_status ON outbox(status, created_at);

CREATE TABLE IF NOT EXISTS drafts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'new',
    to_addr TEXT NOT NULL DEFAULT '',
    cc_addr TEXT NOT NULL DEFAULT '',
    bcc_addr TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    in_reply_to TEXT,
    references_header TEXT,
    updated_at INTEGER NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
    message_id UNINDEXED,
    subject,
    from_name,
    from_email,
    to_addr,
    body_text
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
    INSERT INTO messages_fts(message_id, subject, from_name, from_email, to_addr, body_text)
    VALUES (new.id, new.subject, new.from_name, new.from_email, new.to_addr, COALESCE(new.body_text, ''));
END;

CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE OF subject, from_name, from_email, to_addr, body_text ON messages BEGIN
    DELETE FROM messages_fts WHERE message_id = old.id;
    INSERT INTO messages_fts(message_id, subject, from_name, from_email, to_addr, body_text)
    VALUES (new.id, new.subject, new.from_name, new.from_email, new.to_addr, COALESCE(new.body_text, ''));
END;

CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
    DELETE FROM messages_fts WHERE message_id = old.id;
END;
"#;
