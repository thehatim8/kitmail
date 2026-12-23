use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum IncomingProtocol {
    Imap,
    Pop3,
}

impl IncomingProtocol {
    pub fn as_str(&self) -> &'static str {
        match self {
            IncomingProtocol::Imap => "IMAP",
            IncomingProtocol::Pop3 => "POP3",
        }
    }

    pub fn from_str(s: &str) -> Self {
        if s.eq_ignore_ascii_case("POP3") {
            IncomingProtocol::Pop3
        } else {
            IncomingProtocol::Imap
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum EncryptionMode {
    Ssl,
    Starttls,
    None,
}

impl EncryptionMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            EncryptionMode::Ssl => "SSL",
            EncryptionMode::Starttls => "STARTTLS",
            EncryptionMode::None => "NONE",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s.to_ascii_uppercase().as_str() {
            "SSL" | "TLS" | "SSL/TLS" => EncryptionMode::Ssl,
            "STARTTLS" => EncryptionMode::Starttls,
            _ => EncryptionMode::None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub display_name: String,
    pub email: String,
    pub protocol: IncomingProtocol,
    pub username: String,
    pub incoming_host: String,
    pub incoming_port: u16,
    pub incoming_encryption: EncryptionMode,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_encryption: EncryptionMode,
    pub smtp_auth: bool,
    pub pop3_leave_on_server: bool,
    pub imap_save_sent: bool,
    pub created_at: i64,
    pub last_sync_at: Option<i64>,
    pub sync_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountInput {
    pub id: Option<String>,
    pub display_name: String,
    pub email: String,
    pub protocol: IncomingProtocol,
    pub username: String,
    pub password: Option<String>,
    pub incoming_host: String,
    pub incoming_port: u16,
    pub incoming_encryption: EncryptionMode,
    pub smtp_host: String,
    pub smtp_port: u16,
    pub smtp_encryption: EncryptionMode,
    pub smtp_auth: bool,
    pub pop3_leave_on_server: bool,
    pub imap_save_sent: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTestResult {
    pub incoming_ok: bool,
    pub incoming_message: String,
    pub outgoing_ok: bool,
    pub outgoing_message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    pub id: String,
    pub account_id: String,
    pub remote_name: String,
    pub display_name: String,
    pub role: String, // inbox, sent, drafts, trash, junk, archive, custom
    pub unread_count: i64,
    pub total_count: i64,
    pub last_synced_uid: i64,
    pub uid_validity: Option<i64>,
    #[serde(default)]
    pub is_special_use: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageSummary {
    pub id: String,
    pub account_id: String,
    pub folder_id: String,
    pub uid: Option<i64>,
    pub message_id_header: Option<String>,
    #[serde(default)]
    pub in_reply_to: Option<String>,
    #[serde(default)]
    pub references_header: Option<String>,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to_addr: String,
    pub date_ts: i64,
    pub snippet: String,
    pub is_read: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
    pub body_loaded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttachmentInfo {
    pub id: String,
    pub message_id: String,
    pub filename: String,
    pub content_type: String,
    pub size_bytes: i64,
    pub content_id: Option<String>,
    pub is_inline: bool,
    pub local_path: String,
    #[serde(default)]
    pub is_dangerous: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MessageDetail {
    pub id: String,
    pub account_id: String,
    pub folder_id: String,
    pub uid: Option<i64>,
    pub message_id_header: Option<String>,
    pub in_reply_to: Option<String>,
    pub references_header: Option<String>,
    pub subject: String,
    pub from_name: String,
    pub from_email: String,
    pub to_addr: String,
    pub cc_addr: String,
    pub date_ts: i64,
    pub is_read: bool,
    pub is_flagged: bool,
    pub has_attachments: bool,
    pub body_html: Option<String>,
    pub body_text: Option<String>,
    pub attachments: Vec<AttachmentInfo>,
    #[serde(default)]
    pub folder_role: String,
    #[serde(default)]
    pub snippet: String,
    #[serde(default)]
    pub reply_to_addr: Option<String>,
    #[serde(default)]
    pub reply_to_mismatch: bool,
    #[serde(default)]
    pub auth_failed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSuggestion {
    pub account_id: String,
    pub email: String,
    pub display_name: String,
    pub sent_count: i64,
    pub received_count: i64,
    pub last_used_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutgoingAttachment {
    pub filename: String,
    pub content_type: Option<String>,
    pub path: Option<String>,
    pub data_base64: Option<String>,
    pub content_id: Option<String>,
    pub is_inline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposePayload {
    pub account_id: String,
    pub to: Vec<String>,
    pub cc: Vec<String>,
    pub bcc: Vec<String>,
    pub subject: String,
    pub html_body: String,
    pub text_body: String,
    pub in_reply_to: Option<String>,
    pub references: Option<String>,
    pub attachments: Vec<OutgoingAttachment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Signature {
    pub account_id: String,
    pub name: String,
    pub html_content: String,
    pub include_on_new: bool,
    pub include_on_reply: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
    pub default_font_family: String,
    pub default_font_size: String,
    pub default_text_color: String,
    pub theme: String, // system | light | dark
    pub sync_interval_secs: u64,
    #[serde(default = "default_true")]
    pub conversation_threading: bool,
    #[serde(default)]
    pub auto_load_remote_images: bool,
    #[serde(default = "default_true")]
    pub undo_send_delay: bool,
}

fn default_true() -> bool {
    true
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            default_font_family: "Calibri, Aptos, 'Segoe UI', Arial, sans-serif".to_string(),
            default_font_size: "11pt".to_string(),
            default_text_color: "#000000".to_string(),
            theme: "system".to_string(),
            sync_interval_secs: 30,
            conversation_threading: true,
            auto_load_remote_images: false,
            undo_send_delay: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueSendResult {
    pub outbox_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub account_id: String,
    pub payload_json: String,
    pub status: String, // queued | sending | sent | failed
    pub error_message: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DraftItem {
    pub id: String,
    pub account_id: String,
    pub mode: String,
    pub to_addr: String,
    pub cc_addr: String,
    pub bcc_addr: String,
    pub subject: String,
    pub body_html: String,
    pub in_reply_to: Option<String>,
    pub references_header: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustedImageRule {
    pub id: i64,
    pub pattern: String,
    pub kind: String, // "sender" | "domain"
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageTrustRulesResponse {
    pub auto_load_all: bool,
    pub rules: Vec<TrustedImageRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub account_id: String,
    pub new_messages: usize,
    pub folders_synced: usize,
    pub error: Option<String>,
}
