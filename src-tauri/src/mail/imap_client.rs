use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use async_imap::types::Flag;
use async_imap::{Client, Session};
use futures::StreamExt;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
use tokio::net::TcpStream;
use tokio_native_tls::{TlsConnector, TlsStream};

use crate::db::Database;
use crate::mail::parser::parse_raw_message;
use crate::models::{Account, EncryptionMode, MessageDetail};

#[derive(Debug)]
pub enum MaybeTlsStream {
    Plain(TcpStream),
    Tls(TlsStream<TcpStream>),
}

impl AsyncRead for MaybeTlsStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for MaybeTlsStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            MaybeTlsStream::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_flush(cx),
            MaybeTlsStream::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            MaybeTlsStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            MaybeTlsStream::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

impl Unpin for MaybeTlsStream {}

pub type ImapSession = Session<MaybeTlsStream>;

async fn connect_and_login(account: &Account, password: &str) -> Result<ImapSession, String> {
    let host = account.incoming_host.trim();
    if host.is_empty() {
        return Err("IMAP host is empty.".to_string());
    }
    let addr = format!("{host}:{}", account.incoming_port);

    let tcp = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("IMAP connection to {addr} timed out."))?
        .map_err(|e| format!("IMAP TCP connect to {addr} failed: {e}"))?;

    let stream = match account.incoming_encryption {
        EncryptionMode::Ssl => {
            let native = native_tls::TlsConnector::new()
                .map_err(|e| format!("IMAP TLS init error: {e}"))?;
            let connector = TlsConnector::from(native);
            let tls = tokio::time::timeout(Duration::from_secs(15), connector.connect(host, tcp))
                .await
                .map_err(|_| format!("IMAP TLS handshake with {host} timed out."))?
                .map_err(|e| format!("IMAP TLS handshake failed: {e}"))?;
            MaybeTlsStream::Tls(tls)
        }
        EncryptionMode::Starttls => {
            let mut reader = BufReader::new(tcp);
            let mut greeting = String::new();
            reader
                .read_line(&mut greeting)
                .await
                .map_err(|e| format!("IMAP greeting read failed: {e}"))?;
            reader
                .get_mut()
                .write_all(b"a001 STARTTLS\r\n")
                .await
                .map_err(|e| format!("IMAP STARTTLS send failed: {e}"))?;
            reader
                .get_mut()
                .flush()
                .await
                .map_err(|e| format!("IMAP STARTTLS flush failed: {e}"))?;
            let mut resp = String::new();
            loop {
                resp.clear();
                let n = reader
                    .read_line(&mut resp)
                    .await
                    .map_err(|e| format!("IMAP STARTTLS read failed: {e}"))?;
                if n == 0 {
                    return Err("IMAP server closed connection during STARTTLS.".to_string());
                }
                if resp.starts_with("a001 OK") {
                    break;
                }
                if resp.starts_with("a001 NO") || resp.starts_with("a001 BAD") {
                    return Err(format!("IMAP STARTTLS rejected: {}", resp.trim()));
                }
            }
            let tcp_inner = reader.into_inner();
            let native = native_tls::TlsConnector::new()
                .map_err(|e| format!("IMAP TLS init error: {e}"))?;
            let connector = TlsConnector::from(native);
            let tls = connector
                .connect(host, tcp_inner)
                .await
                .map_err(|e| format!("IMAP STARTTLS handshake failed: {e}"))?;
            // After STARTTLS we must not expect a greeting, so use Client::new directly below
            let client = Client::new(MaybeTlsStream::Tls(tls));
            return client
                .login(account.username.trim(), password)
                .await
                .map_err(|(e, _)| format!("IMAP authentication failed: {e}"));
        }
        EncryptionMode::None => MaybeTlsStream::Plain(tcp),
    };

    let mut client = Client::new(stream);
    client
        .read_response()
        .await
        .map_err(|e| format!("IMAP greeting error: {e}"))?
        .ok_or_else(|| "IMAP server closed connection before greeting.".to_string())?;

    client
        .login(account.username.trim(), password)
        .await
        .map_err(|(e, _)| format!("IMAP authentication failed: {e}"))
}

pub async fn test_connection(account: &Account, password: &str) -> Result<String, String> {
    let mut session = connect_and_login(account, password).await?;
    let _ = session.logout().await;
    Ok(format!(
        "IMAP OK ({}:{} via {})",
        account.incoming_host,
        account.incoming_port,
        account.incoming_encryption.as_str()
    ))
}

fn infer_folder_role(
    remote_name: &str,
    attrs: &[async_imap::types::NameAttribute<'_>],
) -> (&'static str, bool) {
    for attr in attrs {
        let s = format!("{attr:?}").to_ascii_lowercase();
        if s.contains("inbox") {
            return ("inbox", true);
        }
        if s.contains("sent") {
            return ("sent", true);
        }
        if s.contains("draft") {
            return ("drafts", true);
        }
        if s.contains("trash") || s.contains("bin") {
            return ("trash", true);
        }
        if s.contains("junk") || s.contains("spam") {
            return ("junk", true);
        }
        if s.contains("archive") {
            return ("archive", true);
        }
    }

    let lower = remote_name.to_ascii_lowercase();
    let role = if lower == "inbox" {
        "inbox"
    } else if lower.contains("sent") {
        "sent"
    } else if lower.contains("draft") {
        "drafts"
    } else if lower.contains("trash") || lower.contains("deleted") || lower.contains("bin") {
        "trash"
    } else if lower.contains("junk") || lower.contains("spam") {
        "junk"
    } else if lower.contains("archive") {
        "archive"
    } else {
        "custom"
    };
    (role, false)
}

fn friendly_folder_name(remote_name: &str, role: &str) -> String {
    match role {
        "inbox" => "Inbox".to_string(),
        "sent" => "Sent".to_string(),
        "drafts" => "Drafts".to_string(),
        "trash" => "Trash".to_string(),
        "junk" => "Junk".to_string(),
        "archive" => "Archive".to_string(),
        _ => remote_name
            .rsplit('/')
            .next()
            .unwrap_or(remote_name)
            .rsplit('.')
            .next()
            .unwrap_or(remote_name)
            .to_string(),
    }
}

pub async fn sync_account(
    db: &Database,
    account: &Account,
    password: &str,
) -> Result<(usize, usize), String> {
    sync_account_with_guard(db, account, password, None).await
}

/// Sync all folders + incremental UID header fetch for an IMAP account.
/// When `coordinator` is provided, skips UIDs with in-flight delete/move ops so
/// deleted emails never flicker back during concurrent sync.
pub async fn sync_account_with_guard(
    db: &Database,
    account: &Account,
    password: &str,
    coordinator: Option<&crate::sync_worker::SyncCoordinator>,
) -> Result<(usize, usize), String> {
    let mut session = connect_and_login(account, password).await?;

    let mut folder_entries = Vec::new();
    {
        let mut mailboxes = session
            .list(None, Some("*"))
            .await
            .map_err(|e| format!("IMAP LIST failed: {e}"))?;
        while let Some(item) = mailboxes.next().await {
            if let Ok(name) = item {
                let remote = name.name().to_string();
                let attrs: Vec<_> = name.attributes().to_vec();
                let is_noselect = attrs
                    .iter()
                    .any(|a| format!("{a:?}").to_ascii_lowercase().contains("noselect"));
                if !is_noselect {
                    let (role, is_special_use) = infer_folder_role(&remote, &attrs);
                    let display = friendly_folder_name(&remote, role);
                    folder_entries.push((remote, display, role.to_string(), is_special_use));
                }
            }
        }
    }

    let valid_remote_names: Vec<String> = folder_entries
        .iter()
        .map(|(remote, _, _, _)| remote.clone())
        .collect();

    let mut folders = Vec::new();
    for (remote, display, role, is_special_use) in folder_entries {
        if let Ok(f) = db.upsert_folder(&account.id, &remote, &display, &role, is_special_use) {
            folders.push(f);
        }
    }

    // Remove any seeded local placeholder folders that aren't on the IMAP server
    if !valid_remote_names.is_empty() {
        let _ = db.prune_stale_folders(&account.id, &valid_remote_names);
    }

    // Prioritize Inbox and Sent first so cross-folder threads are immediately complete
    folders.sort_by_key(|f| match f.role.as_str() {
        "inbox" => 0,
        "sent" => 1,
        "drafts" => 2,
        "archive" => 3,
        "custom" => 4,
        "junk" => 5,
        "trash" => 6,
        _ => 7,
    });

    let mut total_new = 0usize;
    let folders_synced = folders.len();

    for folder in &folders {
        let mailbox = match session.select(&folder.remote_name).await {
            Ok(mb) => mb,
            Err(_) => continue,
        };

        let remote_uid_validity = mailbox.uid_validity.map(|v| v as i64);
        let mut last_uid = folder.last_synced_uid;
        if folder.uid_validity.is_some()
            && remote_uid_validity.is_some()
            && folder.uid_validity != remote_uid_validity
        {
            last_uid = 0;
        }

        // Incremental fetch: UIDs > last_uid (capped to most recent 150 on initial sync for speed)
        let uid_range = if last_uid > 0 {
            format!("{}:*", last_uid + 1)
        } else {
            "1:*".to_string()
        };

        let mut new_uids: Vec<u32> = Vec::new();
        {
            if let Ok(uid_set) = session.uid_search(format!("UID {uid_range}")).await {
                let mut sorted: Vec<u32> = uid_set
                    .into_iter()
                    .filter(|u| (*u as i64) > last_uid)
                    .collect();
                sorted.sort_unstable();
                if last_uid == 0 && sorted.len() > 150 {
                    let skip = sorted.len() - 150;
                    new_uids = sorted.into_iter().skip(skip).collect();
                } else {
                    new_uids = sorted;
                }
            }
        }

        if !new_uids.is_empty() {
            let mut max_uid = last_uid;
            let recent_threshold = new_uids.len().saturating_sub(50);
            let recent_set: std::collections::HashSet<u32> =
                new_uids[recent_threshold..].iter().copied().collect();

            for chunk in new_uids.chunks(40) {
                let set = chunk
                    .iter()
                    .map(|u| u.to_string())
                    .collect::<Vec<_>>()
                    .join(",");
                let mut fetches = match session
                    .uid_fetch(
                        set,
                        "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO CC REPLY-TO SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES CONTENT-TYPE AUTHENTICATION-RESULTS)])",
                    )
                    .await
                {
                    Ok(f) => f,
                    Err(_) => continue,
                };

                while let Some(item) = fetches.next().await {
                    let Ok(fetch) = item else { continue };
                    let Some(uid) = fetch.uid else { continue };
                    if (uid as i64) > max_uid {
                        max_uid = uid as i64;
                    }

                    let mut is_read = false;
                    let mut is_flagged = false;
                    for flag in fetch.flags() {
                        match flag {
                            Flag::Seen => is_read = true,
                            Flag::Flagged => is_flagged = true,
                            _ => {}
                        }
                    }

                    let header_bytes = fetch.header().unwrap_or(&[]);
                    // Skip UIDs with an in-flight delete/move so they never flicker back
                    if coordinator
                        .map(|c| c.is_pending_uid(&account.id, &folder.id, uid as i64))
                        .unwrap_or(false)
                    {
                        continue;
                    }
                    let msg_db_id = format!("{}::{}", folder.id, uid);
                    if let Ok(parsed) = parse_raw_message(header_bytes, &msg_db_id, &db.attachments_dir) {
                        let _ = db.upsert_message_header(
                            &msg_db_id,
                            &account.id,
                            &folder.id,
                            Some(uid as i64),
                            None,
                            parsed.message_id_header.as_deref(),
                            parsed.in_reply_to.as_deref(),
                            parsed.references_header.as_deref(),
                            &parsed.subject,
                            &parsed.from_name,
                            &parsed.from_email,
                            &parsed.to_addr,
                            &parsed.cc_addr,
                            parsed.date_ts,
                            "",
                            is_read,
                            is_flagged,
                            false,
                        );
                        let _ = db.update_message_security_flags(
                            &msg_db_id,
                            parsed.reply_to_addr.as_deref(),
                            parsed.reply_to_mismatch,
                            parsed.auth_failed,
                        );
                        if folder.role == "sent" {
                            let recips: Vec<String> = vec![parsed.to_addr.clone(), parsed.cc_addr.clone()];
                            let _ = db.record_sent_recipients(&account.id, &account.email, &recips, parsed.date_ts);
                        } else if !matches!(folder.role.as_str(), "trash" | "junk") {
                            let _ = db.record_received_participants(
                                &account.id,
                                &account.email,
                                &parsed.from_name,
                                &parsed.from_email,
                                &parsed.to_addr,
                                &parsed.cc_addr,
                                parsed.date_ts,
                            );
                        }
                        total_new += 1;
                    }
                }
                drop(fetches);

                // For the latest 50 messages per folder, parse full body with mail-parser so snippets are crisp
                for &uid in chunk {
                    if !recent_set.contains(&uid) {
                        continue;
                    }
                    let msg_db_id = format!("{}::{}", folder.id, uid);
                    if db.is_body_loaded(&msg_db_id).unwrap_or(false) {
                        continue;
                    }
                    let mut body_fetches = match session.uid_fetch(uid.to_string(), "BODY.PEEK[]").await {
                        Ok(f) => f,
                        Err(_) => continue,
                    };
                    while let Some(item) = body_fetches.next().await {
                        if let Ok(fetch) = item {
                            if let Some(raw) = fetch.body() {
                                if let Ok(parsed) = parse_raw_message(raw, &msg_db_id, &db.attachments_dir) {
                                    let _ = db.save_message_body(
                                        &msg_db_id,
                                        parsed.body_html.as_deref(),
                                        parsed.body_text.as_deref(),
                                        &parsed.snippet,
                                        parsed.has_attachments,
                                        &parsed.attachments,
                                    );
                                }
                                break;
                            }
                        }
                    }
                }
            }
            let _ = db.update_folder_sync_state(&folder.id, max_uid, remote_uid_validity);
            let _ = db.recompute_folder_counts(&folder.id);
        } else if folder.uid_validity != remote_uid_validity {
            let _ = db.update_folder_sync_state(&folder.id, last_uid, remote_uid_validity);
        }
    }

    let _ = session.logout().await;
    Ok((total_new, folders_synced))
}

pub async fn fetch_message_body(
    db: &Database,
    account: &Account,
    password: &str,
    message_id: &str,
) -> Result<MessageDetail, String> {
    let existing = db
        .get_message(message_id)?
        .ok_or_else(|| "Message not found in local database.".to_string())?;
    let Some(uid) = existing.uid else {
        return Ok(existing);
    };
    let folder = db
        .get_folder(&existing.folder_id)?
        .ok_or_else(|| "Folder not found.".to_string())?;

    let mut session = connect_and_login(account, password).await?;
    session
        .select(&folder.remote_name)
        .await
        .map_err(|e| format!("IMAP SELECT '{}' failed: {e}", folder.remote_name))?;

    let raw_bytes: Option<Vec<u8>> = {
        let mut fetches = session
            .uid_fetch(uid.to_string(), "BODY.PEEK[]")
            .await
            .map_err(|e| format!("IMAP FETCH body failed: {e}"))?;
        let mut found = None;
        while let Some(item) = fetches.next().await {
            if let Ok(fetch) = item {
                if let Some(body) = fetch.body() {
                    found = Some(body.to_vec());
                    break;
                }
            }
        }
        found
    };
    let _ = session.logout().await;

    let raw = raw_bytes.ok_or_else(|| "Server returned empty body for message.".to_string())?;
    let parsed = parse_raw_message(&raw, message_id, &db.attachments_dir)?;
    db.save_message_body(
        message_id,
        parsed.body_html.as_deref(),
        parsed.body_text.as_deref(),
        &parsed.snippet,
        parsed.has_attachments,
        &parsed.attachments,
    )?;
    let _ = db.update_message_security_flags(
        message_id,
        parsed.reply_to_addr.as_deref(),
        parsed.reply_to_mismatch,
        parsed.auth_failed,
    );

    db.get_message(message_id)?
        .ok_or_else(|| "Message disappeared after saving body.".to_string())
}

pub async fn set_flag(
    account: &Account,
    password: &str,
    folder_remote_name: &str,
    uid: i64,
    flag: &str,
    enabled: bool,
) -> Result<(), String> {
    let mut session = connect_and_login(account, password).await?;
    session
        .select(folder_remote_name)
        .await
        .map_err(|e| format!("IMAP SELECT failed: {e}"))?;
    let cmd = if enabled {
        format!("+FLAGS ({flag})")
    } else {
        format!("-FLAGS ({flag})")
    };
    {
        let mut updates = session
            .uid_store(uid.to_string(), cmd)
            .await
            .map_err(|e| format!("IMAP STORE failed: {e}"))?;
        while updates.next().await.is_some() {}
    }
    let _ = session.logout().await;
    Ok(())
}

pub async fn append_to_sent(
    account: &Account,
    password: &str,
    sent_remote_name: &str,
    raw_rfc5322: &[u8],
) -> Result<(), String> {
    let mut session = connect_and_login(account, password).await?;
    session
        .append(sent_remote_name, Some("(\\Seen)"), None, raw_rfc5322)
        .await
        .map_err(|e| format!("IMAP APPEND to '{sent_remote_name}' failed: {e}"))?;
    let _ = session.logout().await;
    Ok(())
}

pub async fn move_message(
    account: &Account,
    password: &str,
    source_remote: &str,
    target_remote: &str,
    uid: i64,
) -> Result<(), String> {
    let mut session = connect_and_login(account, password).await?;
    session
        .select(source_remote)
        .await
        .map_err(|e| format!("IMAP SELECT failed: {e}"))?;
    session
        .uid_mv(uid.to_string(), target_remote)
        .await
        .map_err(|e| format!("IMAP MOVE failed: {e}"))?;
    let _ = session.logout().await;
    Ok(())
}

pub async fn delete_message(
    account: &Account,
    password: &str,
    folder_remote: &str,
    uid: i64,
) -> Result<(), String> {
    let mut session = connect_and_login(account, password).await?;
    session
        .select(folder_remote)
        .await
        .map_err(|e| format!("IMAP SELECT failed: {e}"))?;
    {
        let mut updates = session
            .uid_store(uid.to_string(), "+FLAGS (\\Deleted)")
            .await
            .map_err(|e| format!("IMAP STORE \\Deleted failed: {e}"))?;
        while updates.next().await.is_some() {}
    }
    {
        let mut expunge = Box::pin(
            session
                .expunge()
                .await
                .map_err(|e| format!("IMAP EXPUNGE failed: {e}"))?,
        );
        while expunge.next().await.is_some() {}
    }
    let _ = session.logout().await;
    Ok(())
}
