use std::time::Duration;

use base64::Engine;
use lettre::message::header::{ContentId, ContentType};
use lettre::message::{Attachment, Mailbox, Message, MultiPart, SinglePart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Tokio1Executor};
use uuid::Uuid;

use crate::mail::parser::strip_html_tags;
use crate::models::{Account, ComposePayload, EncryptionMode};

/// Scans outgoing HTML for `src="data:image/(png|jpeg|jpg|gif|webp);base64,..."` images,
/// extracts each decoded image as a `multipart/related` inline part with `Content-ID: img_N@local`,
/// and rewrites its `src` attribute to `cid:img_N@local`. Remote `https://` URLs and all tables /
/// inline CSS are left completely untouched.
pub fn extract_inline_data_images(html: &str) -> (String, Vec<(String, String, Vec<u8>)>) {
    let mut out = String::with_capacity(html.len());
    let mut extracted = Vec::new();
    let mut remaining = html;
    let mut counter = 0usize;

    loop {
        let lower = remaining.to_ascii_lowercase();
        let Some(data_pos) = lower.find("data:image/") else {
            out.push_str(remaining);
            break;
        };

        // Only rewrite values inside src="..." or src='...'
        let before = &remaining[..data_pos];
        let trimmed_before = before.trim_end();
        let quote_char = if trimmed_before.ends_with('"') {
            Some('"')
        } else if trimmed_before.ends_with('\'') {
            Some('\'')
        } else {
            None
        };

        let is_src_attr = quote_char.is_some()
            && trimmed_before[..trimmed_before.len() - 1]
                .trim_end()
                .to_ascii_lowercase()
                .ends_with("src=");

        if !is_src_attr {
            let step = data_pos + "data:image/".len();
            out.push_str(&remaining[..step]);
            remaining = &remaining[step..];
            continue;
        }

        let Some(quote) = quote_char else {
            let step = data_pos + "data:image/".len();
            out.push_str(&remaining[..step]);
            remaining = &remaining[step..];
            continue;
        };
        let after_prefix = &remaining[data_pos..];
        let Some(end_quote_pos) = after_prefix.find(quote) else {
            out.push_str(remaining);
            break;
        };

        let data_uri = &after_prefix[..end_quote_pos];
        let Some(marker_pos) = data_uri.to_ascii_lowercase().find(";base64,") else {
            let step = data_pos + end_quote_pos + 1;
            out.push_str(&remaining[..step]);
            remaining = &remaining[step..];
            continue;
        };

        let mime_subtype = &data_uri["data:image/".len()..marker_pos].to_ascii_lowercase();
        let allowed = matches!(mime_subtype.as_str(), "png" | "jpeg" | "jpg" | "gif" | "webp");
        if !allowed {
            let step = data_pos + end_quote_pos + 1;
            out.push_str(&remaining[..step]);
            remaining = &remaining[step..];
            continue;
        }

        let normalized_mime = if mime_subtype == "jpg" {
            "image/jpeg".to_string()
        } else {
            format!("image/{mime_subtype}")
        };
        let b64_raw: String = data_uri[marker_pos + ";base64,".len()..]
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect();

        if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64_raw) {
            counter += 1;
            let cid = format!("img_{counter}@local");
            out.push_str(before);
            out.push_str(&format!("cid:{cid}"));
            extracted.push((cid, normalized_mime, bytes));
            remaining = &after_prefix[end_quote_pos..];
        } else {
            let step = data_pos + end_quote_pos + 1;
            out.push_str(&remaining[..step]);
            remaining = &remaining[step..];
        }
    }

    (out, extracted)
}

/// Build an RFC 5322 `lettre::Message` strictly formatting the `From` header as:
///   From: "Custom Display Name" <user@domain.com>
pub fn build_rfc5322_message(
    account: &Account,
    payload: &ComposePayload,
) -> Result<(Message, String), String> {
    let sender_addr = account
        .email
        .trim()
        .parse()
        .map_err(|e| format!("Invalid sender email '{}': {e}", account.email))?;

    let display_name = account.display_name.trim();
    let from_mailbox = if display_name.is_empty() {
        Mailbox::new(None, sender_addr)
    } else {
        Mailbox::new(Some(display_name.to_string()), sender_addr)
    };

    let domain = account
        .email
        .split('@')
        .nth(1)
        .unwrap_or("localhost")
        .trim();
    let message_id = format!("<{}@{}>", Uuid::new_v4(), domain);

    let mut builder = Message::builder()
        .from(from_mailbox)
        .subject(payload.subject.trim())
        .message_id(Some(message_id.clone()))
        .date_now();

    let mut has_recipient = false;
    for raw_to in &payload.to {
        let trimmed = raw_to.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid To recipient '{trimmed}': {e}"))?;
            builder = builder.to(mb);
            has_recipient = true;
        }
    }
    for raw_cc in &payload.cc {
        let trimmed = raw_cc.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid Cc recipient '{trimmed}': {e}"))?;
            builder = builder.cc(mb);
            has_recipient = true;
        }
    }
    for raw_bcc in &payload.bcc {
        let trimmed = raw_bcc.trim();
        if !trimmed.is_empty() {
            let mb: Mailbox = trimmed
                .parse()
                .map_err(|e| format!("Invalid Bcc recipient '{trimmed}': {e}"))?;
            builder = builder.bcc(mb);
            has_recipient = true;
        }
    }
    if !has_recipient {
        return Err("At least one recipient (To, Cc, or Bcc) is required.".to_string());
    }

    if let Some(in_reply_to) = &payload.in_reply_to {
        let t = in_reply_to.trim();
        if !t.is_empty() {
            builder = builder.in_reply_to(t.to_string());
        }
    }
    if let Some(references) = &payload.references {
        let t = references.trim();
        if !t.is_empty() {
            builder = builder.references(t.to_string());
        }
    }

    // Build clean multipart/alternative (text/plain + text/html)
    let plain_text = if payload.text_body.trim().is_empty() {
        strip_html_tags(&payload.html_body)
    } else {
        payload.text_body.clone()
    };

    let full_html_raw = if payload.html_body.trim_start().to_ascii_lowercase().starts_with("<!doctype")
        || payload.html_body.trim_start().to_ascii_lowercase().starts_with("<html")
    {
        payload.html_body.clone()
    } else {
        format!(
            "<!DOCTYPE html><html><head><meta charset=\"utf-8\"></head><body style=\"margin:0;padding:0;font-family:Calibri,Aptos,'Segoe UI',Arial,sans-serif;font-size:11pt;color:#000000;\">{}</body></html>",
            payload.html_body
        )
    };

    // Convert embedded base64 data:image/* URIs into multipart/related CID inline parts
    let (full_html, embedded_images) = extract_inline_data_images(&full_html_raw);

    let alternative = MultiPart::alternative()
        .singlepart(SinglePart::plain(plain_text))
        .singlepart(SinglePart::html(full_html));

    // Separate inline CID parts from regular file attachments
    let mut inline_parts = Vec::new();
    let octet = ContentType::TEXT_PLAIN;
    for (cid, mime, bytes) in embedded_images {
        let ct = ContentType::parse(&mime).unwrap_or_else(|_| octet.clone());
        inline_parts.push(Attachment::new_inline(cid).body(bytes, ct));
    }
    let mut file_parts = Vec::new();

    for att in &payload.attachments {
        let bytes = if let Some(b64) = &att.data_base64 {
            base64::engine::general_purpose::STANDARD
                .decode(b64.trim())
                .map_err(|e| format!("Invalid base64 for attachment '{}': {e}", att.filename))?
        } else if let Some(path) = &att.path {
            std::fs::read(path)
                .map_err(|e| format!("Failed to read attachment '{path}': {e}"))?
        } else {
            continue;
        };

        let ct_str = att
            .content_type
            .as_deref()
            .unwrap_or("application/octet-stream");
        let ct = ContentType::parse(ct_str)
            .unwrap_or_else(|_| ContentType::parse("application/octet-stream").unwrap_or_else(|_| octet.clone()));

        if att.is_inline {
            let cid = att
                .content_id
                .clone()
                .unwrap_or_else(|| format!("{}@kitmail", Uuid::new_v4()));
            let part = Attachment::new_inline(cid).body(bytes, ct);
            inline_parts.push(part);
        } else {
            let part = Attachment::new(att.filename.clone()).body(bytes, ct);
            file_parts.push(part);
        }
    }

    let related_or_alt = if inline_parts.is_empty() {
        alternative
    } else {
        let mut related = MultiPart::related().multipart(alternative);
        for ip in inline_parts {
            related = related.singlepart(ip);
        }
        related
    };

    let root = if file_parts.is_empty() {
        related_or_alt
    } else {
        let mut mixed = MultiPart::mixed().multipart(related_or_alt);
        for fp in file_parts {
            mixed = mixed.singlepart(fp);
        }
        mixed
    };

    let message = builder
        .multipart(root)
        .map_err(|e| format!("Failed to construct RFC 5322 message: {e}"))?;

    Ok((message, message_id))
}

fn build_transport(
    account: &Account,
    password: &str,
) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let host = account.smtp_host.trim();
    if host.is_empty() {
        return Err("SMTP host is empty.".to_string());
    }

    let mut builder = match account.smtp_encryption {
        EncryptionMode::Ssl => {
            let tls_params = TlsParameters::new(host.to_string())
                .map_err(|e| format!("SMTP TLS config error for '{host}': {e}"))?;
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
                .port(account.smtp_port)
                .tls(Tls::Wrapper(tls_params))
        }
        EncryptionMode::Starttls => {
            let tls_params = TlsParameters::new(host.to_string())
                .map_err(|e| format!("SMTP STARTTLS config error for '{host}': {e}"))?;
            AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
                .port(account.smtp_port)
                .tls(Tls::Required(tls_params))
        }
        EncryptionMode::None => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host)
            .port(account.smtp_port)
            .tls(Tls::None),
    };

    builder = builder.timeout(Some(Duration::from_secs(30)));

    if account.smtp_auth {
        let creds = Credentials::new(account.username.trim().to_string(), password.to_string());
        builder = builder.credentials(creds);
    }

    Ok(builder.build())
}

pub async fn test_connection(account: &Account, password: &str) -> Result<String, String> {
    let transport = build_transport(account, password)?;
    let ok = transport
        .test_connection()
        .await
        .map_err(|e| format!("SMTP connection/auth failed: {e}"))?;
    if ok {
        Ok(format!(
            "SMTP OK ({}:{} via {})",
            account.smtp_host,
            account.smtp_port,
            account.smtp_encryption.as_str()
        ))
    } else {
        Err("SMTP server rejected connection check.".to_string())
    }
}

/// Sends the email over SMTP and returns `(raw_rfc5322_bytes, message_id_header)`.
pub async fn send_email(
    account: &Account,
    password: &str,
    payload: &ComposePayload,
) -> Result<(Vec<u8>, String), String> {
    let (message, message_id) = build_rfc5322_message(account, payload)?;
    let raw_bytes = message.formatted();
    let transport = build_transport(account, password)?;
    transport
        .send(message)
        .await
        .map_err(|e| format!("SMTP send failed: {e}"))?;
    Ok((raw_bytes, message_id))
}

#[allow(dead_code)]
fn _unused_content_id_marker(_: ContentId) {}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{IncomingProtocol, OutgoingAttachment};

    fn sample_account(display_name: &str, email: &str) -> Account {
        Account {
            id: "acc-1".into(),
            display_name: display_name.into(),
            email: email.into(),
            protocol: IncomingProtocol::Imap,
            username: email.into(),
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
        }
    }

    #[test]
    fn custom_from_display_name_renders_exact_rfc5322_header() {
        let acc = sample_account("Hateem", "user@domain.com");
        let payload = ComposePayload {
            account_id: "acc-1".into(),
            to: vec!["recipient@example.org".into()],
            cc: vec!["cc@example.org".into()],
            bcc: vec![],
            subject: "Quarterly Update".into(),
            html_body: "<p style=\"font-family:Calibri,sans-serif;font-size:11pt;\">Hello World</p>".into(),
            text_body: "Hello World".into(),
            in_reply_to: Some("<orig-1@example.org>".into()),
            references: Some("<orig-1@example.org>".into()),
            attachments: vec![],
        };

        let (msg, msg_id) = build_rfc5322_message(&acc, &payload).expect("build message");
        let raw = String::from_utf8(msg.formatted()).expect("utf8 rfc5322");

        assert!(
            raw.contains("From: Hateem <user@domain.com>")
                || raw.contains("From: \"Hateem\" <user@domain.com>"),
            "Unexpected From header in:\n{raw}"
        );
        assert!(raw.contains(&format!("Message-ID: {msg_id}")));
        assert!(raw.contains("In-Reply-To: <orig-1@example.org>"));
        assert!(raw.contains("References: <orig-1@example.org>"));
        assert!(raw.contains("multipart/alternative"));
        assert!(raw.contains("text/plain"));
        assert!(raw.contains("text/html"));
    }

    #[test]
    fn builds_multipart_mixed_with_attachment() {
        let acc = sample_account("Hateem Khan", "hateem@domain.com");
        let payload = ComposePayload {
            account_id: "acc-1".into(),
            to: vec!["bob@example.org".into()],
            cc: vec![],
            bcc: vec![],
            subject: "With Attachment".into(),
            html_body: "<p>See attached.</p>".into(),
            text_body: "See attached.".into(),
            in_reply_to: None,
            references: None,
            attachments: vec![OutgoingAttachment {
                filename: "hello.txt".into(),
                content_type: Some("text/plain".into()),
                path: None,
                data_base64: Some(base64::engine::general_purpose::STANDARD.encode(b"hi there")),
                content_id: None,
                is_inline: false,
            }],
        };
        let (msg, _) = build_rfc5322_message(&acc, &payload).expect("build message");
        let raw = String::from_utf8(msg.formatted()).expect("utf8 rfc5322");
        assert!(raw.contains("multipart/mixed"));
        assert!(raw.contains("hello.txt"));
        assert!(raw.contains("From: Hateem Khan <hateem@domain.com>") || raw.contains("From: \"Hateem Khan\" <hateem@domain.com>"));
    }

    #[test]
    fn converts_base64_signature_images_to_cid_and_preserves_table() {
        let acc = sample_account("Hateem", "hateem@domain.com");
        // 1x1 transparent PNG
        let tiny_png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let html = format!(
            r#"<table border="0" cellpadding="0" cellspacing="0"><tr><td valign="middle"><img src="data:image/png;base64,{tiny_png_b64}" width="64" height="64" style="border-radius: 50%;" /></td><td valign="middle" style="padding-left: 12px;"><b style="color: #0F6CBD;">Hateem</b><br><img src="https://example.com/logo.png" width="20" /></td></tr></table>"#
        );

        let payload = ComposePayload {
            account_id: "acc-1".into(),
            to: vec!["client@example.org".into()],
            cc: vec![],
            bcc: vec![],
            subject: "Signature Test".into(),
            html_body: html,
            text_body: "Hateem".into(),
            in_reply_to: None,
            references: None,
            attachments: vec![],
        };

        let (msg, _) = build_rfc5322_message(&acc, &payload).expect("build message");
        let raw = String::from_utf8(msg.formatted()).expect("utf8 rfc5322");

        assert!(
            raw.contains("From: Hateem <hateem@domain.com>")
                || raw.contains("From: \"Hateem\" <hateem@domain.com>"),
            "Custom From header missing"
        );
        assert!(raw.contains("multipart/related"), "Expected multipart/related");
        assert!(raw.contains("cid:img_1@local"), "Expected cid:img_1@local rewrite");
        assert!(raw.contains("Content-ID: <img_1@local>"), "Expected Content-ID header");
        assert!(raw.contains("border-radius: 50%"), "Inline CSS must be preserved");
        assert!(raw.contains("https://example.com/logo.png"), "Remote https image must stay untouched");
        assert!(!raw.contains("data:image/png;base64,"), "Base64 URI must be rewritten");
        assert!(raw.contains("<table"), "2-column table markup must be preserved");
    }
}
