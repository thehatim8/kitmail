use std::path::Path;

use mail_parser::{AddressList, MessageParser, TextList};
use sha2::{Digest, Sha256};

use crate::models::AttachmentInfo;

#[derive(Debug, Clone)]
pub struct ParsedMessage {
    pub message_id_header: Option<String>,
    pub in_reply_to: Option<String>,
    pub references_header: Option<String>,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to_addr: String,
    pub cc_addr: String,
    pub reply_to_addr: Option<String>,
    pub reply_to_mismatch: bool,
    pub auth_failed: bool,
    pub date_ts: i64,
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub snippet: String,
    pub attachments: Vec<AttachmentInfo>,
    pub has_attachments: bool,
}

/// Outlook Level 1 blocked executable/script extensions.
pub const BLOCKED_ATTACHMENT_EXTENSIONS: &[&str] = &[
    "exe", "msi", "msp", "bat", "cmd", "com", "scr", "pif", "vbs", "vbe",
    "js", "jse", "wsf", "wsh", "ps1", "hta", "lnk", "reg", "cpl", "dll",
    "jar", "sh", "appimage", "iso", "img", "cab",
];

/// Returns true if the filename ends with a blocked dangerous extension or disguised double extension.
pub fn is_dangerous_attachment(filename: &str) -> bool {
    let trimmed = filename.trim().trim_end_matches('.');
    let lower = trimmed.to_ascii_lowercase();
    let Some(ext) = lower.rsplit('.').next() else {
        return false;
    };
    if lower.contains('.') && BLOCKED_ATTACHMENT_EXTENSIONS.contains(&ext) {
        return true;
    }
    false
}

/// Neutralizes directory separators, path traversal (`..`), control chars, and Windows reserved device names.
pub fn sanitize_filename(name: &str) -> String {
    // Strip path segments across both POSIX and Windows separators
    let base = name
        .rsplit(|c| c == '/' || c == '\\')
        .next()
        .unwrap_or(name);

    let cleaned: String = base
        .chars()
        .filter(|c| !c.is_control())
        .map(|c| {
            if c.is_alphanumeric() || c == '.' || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();

    let mut trimmed = cleaned
        .replace("..", "_")
        .trim()
        .trim_matches('.')
        .to_string();

    if trimmed.is_empty() {
        return "attachment.bin".to_string();
    }

    // Guard Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9)
    let stem = trimmed
        .split('.')
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    let reserved = matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved {
        trimmed = format!("_{trimmed}");
    }

    trimmed.chars().take(120).collect()
}

pub fn extract_domain(email: &str) -> Option<String> {
    let clean = email.trim().trim_matches(|c| c == '<' || c == '>');
    clean.rsplit_once('@').map(|(_, d)| d.trim().to_ascii_lowercase()).filter(|d| !d.is_empty())
}

pub fn detect_reply_to_mismatch(from_email: &str, reply_to_raw: Option<&str>) -> bool {
    let Some(rt) = reply_to_raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(from_domain) = extract_domain(from_email) else {
        return false;
    };
    // Reply-To can contain "Name <addr@domain.com>"
    let rt_email = if let (Some(start), Some(end)) = (rt.find('<'), rt.find('>')) {
        if end > start {
            &rt[start + 1..end]
        } else {
            rt
        }
    } else {
        rt.split(',').next().unwrap_or(rt)
    };
    if let Some(rt_domain) = extract_domain(rt_email) {
        return rt_domain != from_domain;
    }
    false
}

pub fn detect_auth_failure(auth_results_header: Option<&str>) -> bool {
    let Some(raw) = auth_results_header else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    lower.contains("spf=fail")
        || lower.contains("spf=hardfail")
        || lower.contains("dkim=fail")
        || lower.contains("dmarc=fail")
}

pub fn decode_html_entities(input: &str) -> String {
    let mut out = input
        .replace("&nbsp;", " ")
        .replace("&#160;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'");

    // Decode simple numeric entities like &#8217; or &#x2019;
    while let Some(pos) = out.find("&#") {
        let rest = &out[pos + 2..];
        let Some(semi) = rest.find(';') else {
            break;
        };
        if semi > 8 {
            break;
        }
        let code_str = &rest[..semi];
        let ch = if let Some(hex) = code_str.strip_prefix('x').or_else(|| code_str.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
        } else {
            code_str.parse::<u32>().ok().and_then(char::from_u32)
        };
        if let Some(c) = ch {
            let mut buf = [0u8; 4];
            let rep = c.encode_utf8(&mut buf);
            out.replace_range(pos..pos + 2 + semi + 1, rep);
        } else {
            break;
        }
    }
    out
}

pub fn make_snippet(html: Option<&str>, text: Option<&str>) -> String {
    // Prefer plain text unless empty or HTML-like
    let raw_source = match text {
        Some(t) if !t.trim().is_empty() && !t.trim_start().starts_with('<') && !t.trim_start().to_ascii_lowercase().starts_with("<!doctype") => {
            t.to_string()
        }
        _ => strip_html_tags(html.unwrap_or("")),
    };

    // Strip HTML comments, doctypes, and remaining tags if any
    let mut cleaned = strip_html_tags(&raw_source);
    // Decode HTML entities
    cleaned = decode_html_entities(&cleaned);

    // Strip zero-width invisible characters
    cleaned = cleaned
        .replace(['\u{200B}', '\u{FEFF}', '\u{034F}', '\u{200C}', '\u{200D}'], "");

    // Strip [cid:...] placeholders and <mailto:...> angle-bracket URLs
    while let Some(start) = cleaned.to_ascii_lowercase().find("[cid:") {
        if let Some(end) = cleaned[start..].find(']') {
            cleaned.replace_range(start..start + end + 1, " ");
        } else {
            break;
        }
    }
    while let Some(start) = cleaned.to_ascii_lowercase().find("<mailto:") {
        if let Some(end) = cleaned[start..].find('>') {
            cleaned.replace_range(start..start + end + 1, " ");
        } else {
            break;
        }
    }

    // Filter out stray MIME boundary lines and MIME header lines
    let kept_lines: Vec<&str> = cleaned
        .lines()
        .map(str::trim)
        .filter(|line| {
            if line.is_empty() {
                return false;
            }
            let lower = line.to_ascii_lowercase();
            if line.starts_with("--") && line.len() > 8 && !line.contains(' ') {
                return false;
            }
            if lower.starts_with("content-type:")
                || lower.starts_with("content-transfer-encoding:")
                || lower.starts_with("content-disposition:")
                || lower.starts_with("content-id:")
                || lower.starts_with("charset=")
            {
                return false;
            }
            true
        })
        .collect();

    let mut joined = kept_lines.join(" ");

    // Strip quoted reply history so preview shows the actual new reply text
    let lower_joined = joined.to_ascii_lowercase();
    if let Some(idx) = lower_joined.find("from: ") {
        if idx > 0 && lower_joined[idx..].contains("sent:") {
            joined.truncate(idx);
        }
    }
    if let Some(idx) = lower_joined.find("on ") {
        if idx > 0 && lower_joined[idx..].contains("wrote:") {
            if let Some(wrote_pos) = lower_joined[idx..].find("wrote:") {
                if wrote_pos < 160 {
                    joined.truncate(idx);
                }
            }
        }
    }

    // Collapse consecutive whitespace into single spaces & truncate cleanly at ~140 UTF-8 chars
    let collapsed: String = joined.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out = collapsed.chars().take(140).collect::<String>();
    if collapsed.chars().count() > 140 {
        out.push('…');
    }
    out
}

/// Authoritative snippet extractor that accepts raw RFC 5322 bytes and runs `mail-parser`.
pub fn extract_clean_snippet_from_raw(raw: &[u8]) -> String {
    let Some(parsed) = MessageParser::new().parse(raw) else {
        let fallback = String::from_utf8_lossy(raw);
        return make_snippet(None, Some(&fallback));
    };
    let text = parsed.text_body().find_map(|p| p.text());
    let html = parsed.html_body().find_map(|p| p.text());
    make_snippet(html.as_deref(), text.as_deref())
}

pub fn strip_html_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_tag = false;
    let mut in_skip_block = false;
    let mut skip_tag_end: &[u8] = b"";
    let mut in_comment = false;
    let lower_bytes = input.to_ascii_lowercase().into_bytes();
    let bytes = input.as_bytes();
    let mut i = 0;

    while i < bytes.len() {
        if in_comment {
            if lower_bytes[i..].starts_with(b"-->") {
                in_comment = false;
                i += 3;
            } else {
                i += 1;
            }
            continue;
        }
        if !in_tag && lower_bytes[i..].starts_with(b"<!--") {
            in_comment = true;
            i += 4;
            continue;
        }
        if in_skip_block {
            if lower_bytes[i..].starts_with(skip_tag_end) {
                i += skip_tag_end.len();
                in_skip_block = false;
                in_tag = false;
            } else {
                i += 1;
            }
            continue;
        }
        if !in_tag && lower_bytes[i..].starts_with(b"<style") {
            in_skip_block = true;
            skip_tag_end = b"</style>";
            i += 6;
            continue;
        }
        if !in_tag && lower_bytes[i..].starts_with(b"<script") {
            in_skip_block = true;
            skip_tag_end = b"</script>";
            i += 7;
            continue;
        }
        if !in_tag && lower_bytes[i..].starts_with(b"<head") {
            in_skip_block = true;
            skip_tag_end = b"</head>";
            i += 5;
            continue;
        }

        if !input.is_char_boundary(i) {
            i += 1;
            continue;
        }
        let ch = input[i..].chars().next().unwrap_or(' ');
        match ch {
            '<' => in_tag = true,
            '>' => {
                in_tag = false;
                out.push(' ');
            }
            _ if !in_tag => out.push(ch),
            _ => {}
        }
        i += ch.len_utf8();
    }

    out
}

fn format_address_list(addr: Option<AddressList<'_>>) -> String {
    let Some(addr) = addr else {
        return String::new();
    };
    let mut parts = Vec::new();
    for entry in addr.iter() {
        match entry {
            mail_parser::Address::Mailbox(mb) => {
                let email = mb.address().unwrap_or("");
                if let Some(name) = mb.name() {
                    if !name.trim().is_empty() {
                        parts.push(format!("{} <{}>", name.trim(), email));
                        continue;
                    }
                }
                if !email.is_empty() {
                    parts.push(email.to_string());
                }
            }
            mail_parser::Address::Group(grp) => {
                for mb in grp.mailboxes() {
                    let email = mb.address().unwrap_or("");
                    if let Some(name) = mb.name() {
                        if !name.trim().is_empty() {
                            parts.push(format!("{} <{}>", name.trim(), email));
                            continue;
                        }
                    }
                    if !email.is_empty() {
                        parts.push(email.to_string());
                    }
                }
            }
        }
    }
    parts.join(", ")
}

fn extract_text_list(val: Option<TextList<'_>>) -> Option<String> {
    let list = val?;
    let joined = list
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if joined.is_empty() {
        None
    } else {
        Some(joined)
    }
}

fn _unused_noop() {}

pub fn parse_raw_message(
    raw: &[u8],
    message_id: &str,
    attachments_dir: &Path,
) -> Result<ParsedMessage, String> {
    let parsed = MessageParser::new()
        .parse(raw)
        .ok_or_else(|| "Failed to parse raw RFC 5322 message".to_string())?;

    let message_id_header = parsed.message_id().map(|s| s.to_string());
    let in_reply_to = extract_text_list(parsed.in_reply_to());
    let references_header = extract_text_list(parsed.references());
    let subject = parsed.subject().unwrap_or("(No Subject)").to_string();

    let (from_name, from_email) = if let Some(first) = parsed.from().and_then(|a| a.first()) {
        let email = first.address().unwrap_or("").to_string();
        let name = first
            .name()
            .filter(|n| !n.trim().is_empty())
            .map(|n| n.trim().to_string())
            .unwrap_or_else(|| email.clone());
        (name, email)
    } else {
        (String::new(), String::new())
    };

    let to_addr = format_address_list(parsed.to());
    let cc_addr = format_address_list(parsed.cc());
    let reply_to_raw = format_address_list(parsed.reply_to());
    let reply_to_addr = if reply_to_raw.trim().is_empty() {
        None
    } else {
        Some(reply_to_raw.clone())
    };
    let reply_to_mismatch = detect_reply_to_mismatch(&from_email, reply_to_addr.as_deref());

    // Extract Authentication-Results header from raw headers if present
    let auth_results = parsed
        .headers()
        .iter()
        .find(|h| h.name().as_str().eq_ignore_ascii_case("authentication-results"))
        .and_then(|h| h.value().as_text());
    let auth_failed = detect_auth_failure(auth_results);

    let date_ts = parsed
        .date()
        .map(|d| d.to_timestamp())
        .unwrap_or_else(|| chrono::Utc::now().timestamp());

    let mut body_html: Option<String> = None;
    for part in parsed.html_body() {
        if let Some(txt) = part.text() {
            if !txt.is_empty() {
                body_html = Some(txt.to_string());
                break;
            }
        }
    }

    let mut body_text: Option<String> = None;
    for part in parsed.text_body() {
        if let Some(txt) = part.text() {
            if !txt.is_empty() {
                body_text = Some(txt.to_string());
                break;
            }
        }
    }

    let mut attachments = Vec::new();
    let msg_att_dir = attachments_dir.join(sanitize_filename(message_id));
    let mut has_non_inline = false;

    for (idx, att) in parsed.attachments().enumerate() {
        let contents = att.decoded();
        let raw_name = att
            .attachment_name()
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("attachment_{idx}.bin"));
        let safe_name = sanitize_filename(&raw_name);
        let content_type = att
            .content_type()
            .map(|ct| {
                if let Some(sub) = ct.subtype() {
                    format!("{}/{sub}", ct.ctype())
                } else {
                    ct.ctype().to_string()
                }
            })
            .unwrap_or_else(|| "application/octet-stream".to_string());
        let content_id = att
            .content_id()
            .map(|s| s.trim_matches(|c| c == '<' || c == '>').to_string())
            .filter(|s| !s.is_empty());
        let is_inline = content_id.is_some()
            && att
                .content_disposition()
                .map(|d| d.is_inline())
                .unwrap_or(false);

        if !is_inline {
            has_non_inline = true;
        }

        std::fs::create_dir_all(&msg_att_dir)
            .map_err(|e| format!("Failed to create message attachment dir: {e}"))?;

        let mut hasher = Sha256::new();
        hasher.update(contents.as_ref());
        let digest = format!("{:x}", hasher.finalize());
        let short_hash = &digest[..12];
        let local_file = msg_att_dir.join(format!("{short_hash}_{safe_name}"));
        if !local_file.exists() {
            std::fs::write(&local_file, contents.as_ref())
                .map_err(|e| format!("Failed to save attachment file: {e}"))?;
        }

        attachments.push(AttachmentInfo {
            id: format!("{message_id}::att::{idx}"),
            message_id: message_id.to_string(),
            filename: safe_name.clone(),
            content_type,
            size_bytes: contents.len() as i64,
            content_id,
            is_inline,
            local_path: local_file.to_string_lossy().to_string(),
            is_dangerous: is_dangerous_attachment(&safe_name),
        });
    }

    // Rewrite cid: URLs inside HTML body with inline data URIs for sandboxed iframe rendering
    if let Some(mut html) = body_html.take() {
        use base64::Engine;
        for att in &attachments {
            if let Some(cid) = &att.content_id {
                if let Ok(bytes) = std::fs::read(&att.local_path) {
                    let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                    let data_uri = format!("data:{};base64,{b64}", att.content_type);
                    html = html.replace(&format!("cid:{cid}"), &data_uri);
                    html = html.replace(&format!("CID:{cid}"), &data_uri);
                }
            }
        }
        body_html = Some(html);
    }

    let snippet = make_snippet(body_html.as_deref(), body_text.as_deref());

    Ok(ParsedMessage {
        message_id_header,
        in_reply_to,
        references_header,
        subject,
        from_name,
        from_email,
        to_addr,
        cc_addr,
        reply_to_addr,
        reply_to_mismatch,
        auth_failed,
        date_ts,
        body_html,
        body_text,
        snippet,
        attachments,
        has_attachments: has_non_inline,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_traversal_and_detects_dangerous_attachments() {
        assert_eq!(sanitize_filename("../../evil.exe"), "evil.exe");
        assert_eq!(sanitize_filename("..\\..\\windows\\system32\\cmd.bat"), "cmd.bat");
        assert_eq!(sanitize_filename("CON.txt"), "_CON.txt");
        assert!(is_dangerous_attachment("invoice.pdf.exe"));
        assert!(is_dangerous_attachment("script.ps1"));
        assert!(is_dangerous_attachment("archive.iso"));
        assert!(!is_dangerous_attachment("report.pdf"));
        assert!(!is_dangerous_attachment("photo.png"));
    }

    #[test]
    fn detects_reply_to_mismatch_and_auth_failure() {
        assert!(detect_reply_to_mismatch(
            "ceo@company.com",
            Some("CEO <attacker@evil-domain.org>")
        ));
        assert!(!detect_reply_to_mismatch(
            "alice@company.com",
            Some("Alice Support <support@company.com>")
        ));
        assert!(detect_auth_failure(Some(
            "mx.google.com; dkim=pass; spf=pass; dmarc=fail (p=REJECT)"
        )));
        assert!(detect_auth_failure(Some("spf=fail smtp.mailfrom=spoof.test")));
        assert!(!detect_auth_failure(Some(
            "mx.google.com; dkim=pass; spf=pass; dmarc=pass"
        )));
    }

    #[test]
    fn extract_clean_snippet_handles_multipart_doctype_and_cid() {
        // 1. Gmail multipart/alternative raw email
        let gmail_raw = concat!(
            "From: Alice <alice@example.com>\r\n",
            "To: Bob <bob@example.com>\r\n",
            "Subject: Test\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/alternative; boundary=\"00000000000028a64006634d108b\"\r\n",
            "\r\n",
            "--00000000000028a64006634d108b\r\n",
            "Content-Type: text/plain; charset=\"UTF-8\"\r\n",
            "\r\n",
            "Success!\r\n",
            "\r\n",
            "--00000000000028a64006634d108b\r\n",
            "Content-Type: text/html; charset=\"UTF-8\"\r\n",
            "\r\n",
            "<div dir=\"ltr\">Success!</div>\r\n",
            "--00000000000028a64006634d108b--\r\n"
        );
        let s1 = extract_clean_snippet_from_raw(gmail_raw.as_bytes());
        assert_eq!(s1, "Success!");

        // 2. HTML-only email starting with <!DOCTYPE HTML>
        let html_only = "<!DOCTYPE HTML><html><head><style>body{color:red;}</style></head><body><p>Hello&nbsp;<b>World</b>!</p></body></html>";
        let s2 = make_snippet(Some(html_only), None);
        assert_eq!(s2, "Hello World !");

        // 3. Message containing [cid:...]
        let cid_msg = "Thanks for the update [cid:667546a4-1234-5678-90ab] see you soon.";
        let s3 = make_snippet(None, Some(cid_msg));
        assert!(!s3.contains("cid:"), "Expected CID placeholder to be stripped, got: {s3}");
        assert!(s3.contains("Thanks for the update"));
    }
}
