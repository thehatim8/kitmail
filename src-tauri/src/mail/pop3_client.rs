use std::pin::Pin;
use std::task::{Context, Poll};
use std::time::Duration;

use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader, ReadBuf};
use tokio::net::TcpStream;
use tokio_native_tls::{TlsConnector, TlsStream};
use uuid::Uuid;

use crate::db::Database;
use crate::mail::parser::parse_raw_message;
use crate::models::{Account, EncryptionMode};

enum PopStream {
    Plain(TcpStream),
    Tls(TlsStream<TcpStream>),
}

impl AsyncRead for PopStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            PopStream::Plain(s) => Pin::new(s).poll_read(cx, buf),
            PopStream::Tls(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}

impl AsyncWrite for PopStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        match self.get_mut() {
            PopStream::Plain(s) => Pin::new(s).poll_write(cx, buf),
            PopStream::Tls(s) => Pin::new(s).poll_write(cx, buf),
        }
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            PopStream::Plain(s) => Pin::new(s).poll_flush(cx),
            PopStream::Tls(s) => Pin::new(s).poll_flush(cx),
        }
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        match self.get_mut() {
            PopStream::Plain(s) => Pin::new(s).poll_shutdown(cx),
            PopStream::Tls(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

impl Unpin for PopStream {}

struct Pop3Session {
    reader: BufReader<PopStream>,
}

impl Pop3Session {
    async fn read_status_line(&mut self) -> Result<String, String> {
        let mut line = String::new();
        let n = tokio::time::timeout(Duration::from_secs(30), self.reader.read_line(&mut line))
            .await
            .map_err(|_| "POP3 read timed out after 30s.".to_string())?
            .map_err(|e| format!("POP3 read error: {e}"))?;
        if n == 0 {
            return Err("POP3 server closed connection unexpectedly.".to_string());
        }
        let trimmed = line.trim_end_matches(&['\r', '\n'][..]).to_string();
        if trimmed.starts_with("+OK") {
            Ok(trimmed)
        } else {
            Err(format!("POP3 error: {trimmed}"))
        }
    }

    async fn send_cmd(&mut self, cmd: &str) -> Result<String, String> {
        self.reader
            .get_mut()
            .write_all(format!("{cmd}\r\n").as_bytes())
            .await
            .map_err(|e| format!("POP3 write error: {e}"))?;
        self.reader
            .get_mut()
            .flush()
            .await
            .map_err(|e| format!("POP3 flush error: {e}"))?;
        self.read_status_line().await
    }

    async fn read_multiline_bytes(&mut self) -> Result<Vec<u8>, String> {
        let mut out = Vec::new();
        let mut line = Vec::new();
        loop {
            line.clear();
            let n = self
                .reader
                .read_until(b'\n', &mut line)
                .await
                .map_err(|e| format!("POP3 multiline read error: {e}"))?;
            if n == 0 {
                break;
            }
            if line == b".\r\n" || line == b".\n" {
                break;
            }
            // RFC 1939 dot-unstuffing
            if line.starts_with(b"..") {
                out.extend_from_slice(&line[1..]);
            } else {
                out.extend_from_slice(&line);
            }
        }
        Ok(out)
    }

    async fn uidl_list(&mut self) -> Result<Vec<(usize, String)>, String> {
        self.send_cmd("UIDL").await?;
        let raw = self.read_multiline_bytes().await?;
        let text = String::from_utf8_lossy(&raw);
        let mut items = Vec::new();
        for line in text.lines() {
            let mut parts = line.split_whitespace();
            if let (Some(num_s), Some(uidl)) = (parts.next(), parts.next()) {
                if let Ok(num) = num_s.parse::<usize>() {
                    items.push((num, uidl.to_string()));
                }
            }
        }
        Ok(items)
    }

    async fn retr(&mut self, msg_num: usize) -> Result<Vec<u8>, String> {
        self.send_cmd(&format!("RETR {msg_num}")).await?;
        self.read_multiline_bytes().await
    }

    async fn dele(&mut self, msg_num: usize) -> Result<(), String> {
        self.send_cmd(&format!("DELE {msg_num}")).await?;
        Ok(())
    }

    async fn quit(&mut self) {
        let _ = self.send_cmd("QUIT").await;
    }
}

async fn connect_and_login(account: &Account, password: &str) -> Result<Pop3Session, String> {
    let host = account.incoming_host.trim();
    if host.is_empty() {
        return Err("POP3 host is empty.".to_string());
    }
    let addr = format!("{host}:{}", account.incoming_port);

    let tcp = tokio::time::timeout(Duration::from_secs(15), TcpStream::connect(&addr))
        .await
        .map_err(|_| format!("POP3 connection to {addr} timed out."))?
        .map_err(|e| format!("POP3 TCP connect to {addr} failed: {e}"))?;

    let mut session = match account.incoming_encryption {
        EncryptionMode::Ssl => {
            let native = native_tls::TlsConnector::new()
                .map_err(|e| format!("POP3 TLS init error: {e}"))?;
            let connector = TlsConnector::from(native);
            let tls = tokio::time::timeout(Duration::from_secs(15), connector.connect(host, tcp))
                .await
                .map_err(|_| format!("POP3 TLS handshake with {host} timed out."))?
                .map_err(|e| format!("POP3 TLS handshake failed: {e}"))?;
            let mut s = Pop3Session {
                reader: BufReader::new(PopStream::Tls(tls)),
            };
            s.read_status_line().await?;
            s
        }
        EncryptionMode::Starttls => {
            let mut plain = Pop3Session {
                reader: BufReader::new(PopStream::Plain(tcp)),
            };
            plain.read_status_line().await?;
            plain.send_cmd("STLS").await?;
            let inner = match plain.reader.into_inner() {
                PopStream::Plain(s) => s,
                PopStream::Tls(_) => unreachable!(),
            };
            let native = native_tls::TlsConnector::new()
                .map_err(|e| format!("POP3 TLS init error: {e}"))?;
            let connector = TlsConnector::from(native);
            let tls = connector
                .connect(host, inner)
                .await
                .map_err(|e| format!("POP3 STLS handshake failed: {e}"))?;
            Pop3Session {
                reader: BufReader::new(PopStream::Tls(tls)),
            }
        }
        EncryptionMode::None => {
            let mut s = Pop3Session {
                reader: BufReader::new(PopStream::Plain(tcp)),
            };
            s.read_status_line().await?;
            s
        }
    };

    session
        .send_cmd(&format!("USER {}", account.username.trim()))
        .await?;
    session.send_cmd(&format!("PASS {password}")).await?;

    Ok(session)
}

pub async fn test_connection(account: &Account, password: &str) -> Result<String, String> {
    let mut session = connect_and_login(account, password).await?;
    let stat = session.send_cmd("STAT").await.unwrap_or_default();
    session.quit().await;
    Ok(format!(
        "POP3 OK ({}:{} via {}) {}",
        account.incoming_host,
        account.incoming_port,
        account.incoming_encryption.as_str(),
        stat
    ))
}

pub async fn sync_account(
    db: &Database,
    account: &Account,
    password: &str,
) -> Result<(usize, usize), String> {
    db.ensure_default_folders(&account.id)?;
    let inbox = db
        .find_folder_by_role(&account.id, "inbox")?
        .ok_or_else(|| "Local Inbox folder missing for POP3 account.".to_string())?;

    let mut session = connect_and_login(account, password).await?;
    let uidls = session.uidl_list().await?;

    let mut new_count = 0usize;
    for (msg_num, uidl) in uidls {
        if db.has_pop3_uidl(&account.id, &uidl)? {
            continue;
        }
        let raw = match session.retr(msg_num).await {
            Ok(b) => b,
            Err(_) => continue,
        };
        let msg_id = format!("{}::pop3::{}", account.id, Uuid::new_v4());
        if let Ok(parsed) = parse_raw_message(&raw, &msg_id, &db.attachments_dir) {
            db.upsert_message_header(
                &msg_id,
                &account.id,
                &inbox.id,
                None,
                Some(&uidl),
                parsed.message_id_header.as_deref(),
                parsed.in_reply_to.as_deref(),
                parsed.references_header.as_deref(),
                &parsed.subject,
                &parsed.from_name,
                &parsed.from_email,
                &parsed.to_addr,
                &parsed.cc_addr,
                parsed.date_ts,
                &parsed.snippet,
                false,
                false,
                parsed.has_attachments,
            )?;
            db.save_message_body(
                &msg_id,
                parsed.body_html.as_deref(),
                parsed.body_text.as_deref(),
                &parsed.snippet,
                parsed.has_attachments,
                &parsed.attachments,
            )?;
            let _ = db.update_message_security_flags(
                &msg_id,
                parsed.reply_to_addr.as_deref(),
                parsed.reply_to_mismatch,
                parsed.auth_failed,
            );
            let _ = db.record_received_participants(
                &account.id,
                &account.email,
                &parsed.from_name,
                &parsed.from_email,
                &parsed.to_addr,
                &parsed.cc_addr,
                parsed.date_ts,
            );
            new_count += 1;

            if !account.pop3_leave_on_server {
                let _ = session.dele(msg_num).await;
            }
        }
    }

    db.recompute_folder_counts(&inbox.id)?;
    session.quit().await;
    Ok((new_count, 1))
}
