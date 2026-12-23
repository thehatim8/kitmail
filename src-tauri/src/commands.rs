use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use uuid::Uuid;

use crate::db::Database;
use crate::logger::AppLogger;
use crate::mail::{imap_client, parser, pop3_client, smtp_client};
use crate::models::{
    Account, AccountInput, AppSettings, ComposePayload, ConnectionTestResult, ContactSuggestion,
    DraftItem, Folder, ImageTrustRulesResponse, IncomingProtocol, MessageDetail, MessageSummary,
    OutboxItem, QueueSendResult, Signature, SyncReport, TrustedImageRule,
};
use crate::secrets;
use crate::sync_worker::{sync_account_serialized, SyncCoordinator};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendSuccessEvent {
    pub outbox_id: String,
    pub account_id: String,
    pub message_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SendFailedEvent {
    pub outbox_id: String,
    pub account_id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionFailedEvent {
    pub message_id: String,
    pub action: String,
    pub error: String,
}

pub struct AppState {
    pub db: Arc<Database>,
    pub coordinator: Arc<SyncCoordinator>,
    pub logger: Arc<AppLogger>,
}

fn input_to_account(input: &AccountInput, existing_id: Option<String>) -> Account {
    let id = existing_id
        .or_else(|| input.id.clone().filter(|s| !s.trim().is_empty()))
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let username = if input.username.trim().is_empty() {
        input.email.trim().to_string()
    } else {
        input.username.trim().to_string()
    };
    Account {
        id,
        display_name: input.display_name.trim().to_string(),
        email: input.email.trim().to_string(),
        protocol: input.protocol.clone(),
        username,
        incoming_host: input.incoming_host.trim().to_string(),
        incoming_port: input.incoming_port,
        incoming_encryption: input.incoming_encryption.clone(),
        smtp_host: input.smtp_host.trim().to_string(),
        smtp_port: input.smtp_port,
        smtp_encryption: input.smtp_encryption.clone(),
        smtp_auth: input.smtp_auth,
        pop3_leave_on_server: input.pop3_leave_on_server,
        imap_save_sent: input.imap_save_sent,
        created_at: chrono::Utc::now().timestamp(),
        last_sync_at: None,
        sync_error: None,
    }
}

fn resolve_password(input: &AccountInput) -> Result<String, String> {
    if let Some(pw) = &input.password {
        if !pw.is_empty() {
            return Ok(pw.clone());
        }
    }
    if let Some(id) = &input.id {
        if !id.trim().is_empty() {
            return secrets::get_password(id);
        }
    }
    Err("Password is required.".to_string())
}

#[tauri::command]
pub fn list_accounts(state: State<'_, AppState>) -> Result<Vec<Account>, String> {
    state.db.list_accounts()
}

#[tauri::command]
pub fn save_account(
    state: State<'_, AppState>,
    input: AccountInput,
) -> Result<Account, String> {
    if input.email.trim().is_empty() {
        return Err("Email address is required.".to_string());
    }
    let existing_id = input.id.clone().filter(|s| !s.trim().is_empty());
    let account = input_to_account(&input, existing_id);

    if let Some(pw) = &input.password {
        if !pw.is_empty() {
            secrets::set_password(&account.id, pw)?;
        }
    }

    state.db.upsert_account(&account)?;
    if account.protocol == IncomingProtocol::Pop3 {
        state.db.ensure_default_folders(&account.id)?;
    }
    state
        .db
        .get_account(&account.id)?
        .ok_or_else(|| "Account disappeared after save.".to_string())
}

#[tauri::command]
pub fn delete_account(state: State<'_, AppState>, account_id: String) -> Result<(), String> {
    let _ = secrets::delete_password(&account_id);
    state.db.delete_account(&account_id)
}

#[tauri::command]
pub async fn test_connection(input: AccountInput) -> Result<ConnectionTestResult, String> {
    let account = input_to_account(&input, input.id.clone());
    let password = resolve_password(&input)?;

    let (incoming_res, outgoing_res) = tokio::join!(
        async {
            match account.protocol {
                IncomingProtocol::Imap => imap_client::test_connection(&account, &password).await,
                IncomingProtocol::Pop3 => pop3_client::test_connection(&account, &password).await,
            }
        },
        smtp_client::test_connection(&account, &password)
    );

    Ok(ConnectionTestResult {
        incoming_ok: incoming_res.is_ok(),
        incoming_message: match incoming_res {
            Ok(msg) => msg,
            Err(err) => err,
        },
        outgoing_ok: outgoing_res.is_ok(),
        outgoing_message: match outgoing_res {
            Ok(msg) => msg,
            Err(err) => err,
        },
    })
}

#[tauri::command]
pub fn list_folders(state: State<'_, AppState>, account_id: String) -> Result<Vec<Folder>, String> {
    state.db.list_folders(&account_id)
}

#[tauri::command]
pub fn list_messages(
    state: State<'_, AppState>,
    folder_id: String,
    unread_only: bool,
    search_query: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
) -> Result<Vec<MessageSummary>, String> {
    state.db.list_messages(
        &folder_id,
        unread_only,
        search_query.as_deref(),
        limit.unwrap_or(500),
        offset.unwrap_or(0),
    )
}

#[tauri::command]
pub async fn get_message_detail(
    state: State<'_, AppState>,
    message_id: String,
) -> Result<MessageDetail, String> {
    let detail = state
        .db
        .get_message(&message_id)?
        .ok_or_else(|| "Message not found.".to_string())?;

    if state.db.is_body_loaded(&message_id)? || detail.uid.is_none() {
        return Ok(detail);
    }

    let account = state
        .db
        .get_account(&detail.account_id)?
        .ok_or_else(|| "Account not found.".to_string())?;
    let password = secrets::get_password(&account.id)?;

    if account.protocol == IncomingProtocol::Imap {
        imap_client::fetch_message_body(&state.db, &account, &password, &message_id).await
    } else {
        Ok(detail)
    }
}

#[tauri::command]
pub async fn sync_account(
    app: AppHandle,
    state: State<'_, AppState>,
    account_id: String,
) -> Result<SyncReport, String> {
    let account = state
        .db
        .get_account(&account_id)?
        .ok_or_else(|| "Account not found.".to_string())?;
    match sync_account_serialized(&state.db, &state.coordinator, Some(&app), &account).await {
        Ok((new_messages, folders_synced)) => Ok(SyncReport {
            account_id: account.id,
            new_messages,
            folders_synced,
            error: None,
        }),
        Err(err) => Ok(SyncReport {
            account_id: account.id,
            new_messages: 0,
            folders_synced: 0,
            error: Some(err),
        }),
    }
}

#[tauri::command]
pub async fn sync_all_accounts(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<SyncReport>, String> {
    let accounts = state.db.list_accounts()?;
    let mut reports = Vec::new();
    for acc in accounts {
        match sync_account_serialized(&state.db, &state.coordinator, Some(&app), &acc).await {
            Ok((new_messages, folders_synced)) => reports.push(SyncReport {
                account_id: acc.id,
                new_messages,
                folders_synced,
                error: None,
            }),
            Err(err) => reports.push(SyncReport {
                account_id: acc.id,
                new_messages: 0,
                folders_synced: 0,
                error: Some(err),
            }),
        }
    }
    Ok(reports)
}

async fn dispatch_send_job(
    app: AppHandle,
    db: Arc<Database>,
    outbox_id: String,
    payload: ComposePayload,
    delay_secs: u64,
) {
    if delay_secs > 0 {
        tokio::time::sleep(Duration::from_secs(delay_secs)).await;
    }

    // Check if user clicked Undo while queued
    match db.get_outbox_item(&outbox_id) {
        Ok(Some(item)) if item.status == "queued" => {}
        _ => return,
    }

    let _ = db.set_outbox_status(&outbox_id, "sending", None);

    let result: Result<String, String> = async {
        let account = db
            .get_account(&payload.account_id)?
            .ok_or_else(|| "Account not found.".to_string())?;
        let password = secrets::get_password(&account.id)?;
        let (raw_bytes, message_id_header) =
            smtp_client::send_email(&account, &password, &payload).await?;

        let mut all_recips = payload.to.clone();
        all_recips.extend(payload.cc.iter().cloned());
        all_recips.extend(payload.bcc.iter().cloned());
        let _ = db.record_sent_recipients(
            &account.id,
            &account.email,
            &all_recips,
            chrono::Utc::now().timestamp(),
        );

        let _ = db.ensure_default_folders(&account.id);
        if let Some(sent_folder) = db.find_folder_by_role(&account.id, "sent")? {
            let local_id = format!("{}::sent::{}", account.id, Uuid::new_v4());
            if let Ok(parsed) =
                parser::parse_raw_message(&raw_bytes, &local_id, &db.attachments_dir)
            {
                let _ = db.upsert_message_header(
                    &local_id,
                    &account.id,
                    &sent_folder.id,
                    None,
                    None,
                    Some(&message_id_header),
                    payload.in_reply_to.as_deref(),
                    payload.references.as_deref(),
                    &parsed.subject,
                    &account.display_name,
                    &account.email,
                    &payload.to.join(", "),
                    &payload.cc.join(", "),
                    chrono::Utc::now().timestamp(),
                    &parsed.snippet,
                    true,
                    false,
                    parsed.has_attachments,
                );
                let _ = db.save_message_body(
                    &local_id,
                    parsed.body_html.as_deref(),
                    parsed.body_text.as_deref(),
                    &parsed.snippet,
                    parsed.has_attachments,
                    &parsed.attachments,
                );
                let _ = db.recompute_folder_counts(&sent_folder.id);
            }

            if account.protocol == IncomingProtocol::Imap && account.imap_save_sent {
                let _ = imap_client::append_to_sent(
                    &account,
                    &password,
                    &sent_folder.remote_name,
                    &raw_bytes,
                )
                .await;
            }
        }
        Ok(message_id_header)
    }
    .await;

    match result {
        Ok(message_id) => {
            let _ = db.set_outbox_status(&outbox_id, "sent", None);
            let _ = app.emit(
                "mail:send-success",
                SendSuccessEvent {
                    outbox_id,
                    account_id: payload.account_id,
                    message_id,
                },
            );
        }
        Err(err) => {
            let _ = db.set_outbox_status(&outbox_id, "failed", Some(&err));
            let _ = app.emit(
                "mail:send-failed",
                SendFailedEvent {
                    outbox_id,
                    account_id: payload.account_id,
                    error: err,
                },
            );
        }
    }
}

#[tauri::command]
pub fn queue_send_email(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: ComposePayload,
) -> Result<QueueSendResult, String> {
    if payload.to.is_empty() && payload.cc.is_empty() && payload.bcc.is_empty() {
        return Err("At least one recipient (To, Cc, or Bcc) is required.".to_string());
    }
    let _account = state
        .db
        .get_account(&payload.account_id)?
        .ok_or_else(|| "Account not found.".to_string())?;

    let outbox_id = format!("outbox-{}", Uuid::new_v4());
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    state.db.enqueue_outbox(
        &outbox_id,
        &payload.account_id,
        &payload_json,
        chrono::Utc::now().timestamp(),
    )?;

    let settings = state.db.get_settings().unwrap_or_default();
    let delay_secs = if settings.undo_send_delay { 5 } else { 0 };
    let db = state.db.clone();
    let outbox_id_clone = outbox_id.clone();

    tauri::async_runtime::spawn(dispatch_send_job(
        app,
        db,
        outbox_id_clone,
        payload,
        delay_secs,
    ));

    Ok(QueueSendResult { outbox_id })
}

#[tauri::command]
pub fn cancel_outbox_send(state: State<'_, AppState>, outbox_id: String) -> Result<bool, String> {
    let Some(item) = state.db.get_outbox_item(&outbox_id)? else {
        return Ok(false);
    };
    if item.status == "queued" {
        state.db.delete_outbox_item(&outbox_id)?;
        return Ok(true);
    }
    Ok(false)
}

#[tauri::command]
pub fn retry_outbox_send(
    app: AppHandle,
    state: State<'_, AppState>,
    outbox_id: String,
) -> Result<(), String> {
    let item = state
        .db
        .get_outbox_item(&outbox_id)?
        .ok_or_else(|| "Outbox item not found.".to_string())?;
    let payload: ComposePayload =
        serde_json::from_str(&item.payload_json).map_err(|e| e.to_string())?;
    state.db.set_outbox_status(&outbox_id, "queued", None)?;
    let db = state.db.clone();
    tauri::async_runtime::spawn(dispatch_send_job(app, db, outbox_id, payload, 0));
    Ok(())
}

#[tauri::command]
pub async fn send_email(
    state: State<'_, AppState>,
    payload: ComposePayload,
) -> Result<String, String> {
    let account = state
        .db
        .get_account(&payload.account_id)?
        .ok_or_else(|| "Account not found.".to_string())?;
    let password = secrets::get_password(&account.id)?;

    let (raw_bytes, message_id_header) =
        smtp_client::send_email(&account, &password, &payload).await?;

    // Immediately record all sent recipients into contact_suggestions
    let mut all_recips = payload.to.clone();
    all_recips.extend(payload.cc.iter().cloned());
    all_recips.extend(payload.bcc.iter().cloned());
    let _ = state.db.record_sent_recipients(
        &account.id,
        &account.email,
        &all_recips,
        chrono::Utc::now().timestamp(),
    );

    // Save locally to Sent folder
    state.db.ensure_default_folders(&account.id)?;
    if let Some(sent_folder) = state.db.find_folder_by_role(&account.id, "sent")? {
        let local_id = format!("{}::sent::{}", account.id, Uuid::new_v4());
        if let Ok(parsed) =
            parser::parse_raw_message(&raw_bytes, &local_id, &state.db.attachments_dir)
        {
            let _ = state.db.upsert_message_header(
                &local_id,
                &account.id,
                &sent_folder.id,
                None,
                None,
                Some(&message_id_header),
                payload.in_reply_to.as_deref(),
                payload.references.as_deref(),
                &parsed.subject,
                &account.display_name,
                &account.email,
                &payload.to.join(", "),
                &payload.cc.join(", "),
                chrono::Utc::now().timestamp(),
                &parsed.snippet,
                true,
                false,
                parsed.has_attachments,
            );
            let _ = state.db.save_message_body(
                &local_id,
                parsed.body_html.as_deref(),
                parsed.body_text.as_deref(),
                &parsed.snippet,
                parsed.has_attachments,
                &parsed.attachments,
            );
            let _ = state.db.recompute_folder_counts(&sent_folder.id);
        }

        // Optional IMAP APPEND to remote Sent folder
        if account.protocol == IncomingProtocol::Imap && account.imap_save_sent {
            let _ = imap_client::append_to_sent(
                &account,
                &password,
                &sent_folder.remote_name,
                &raw_bytes,
            )
            .await;
        }
    }

    Ok(message_id_header)
}

#[tauri::command]
pub async fn set_message_read(
    app: AppHandle,
    state: State<'_, AppState>,
    message_id: String,
    is_read: bool,
) -> Result<(), String> {
    let msg = state
        .db
        .get_message(&message_id)?
        .ok_or_else(|| "Message not found.".to_string())?;
    // Local SQLite update returns immediately (< 5ms)
    state.db.set_message_read(&message_id, is_read)?;

    if let Some(uid) = msg.uid {
        if let (Ok(Some(acc)), Ok(Some(folder))) = (
            state.db.get_account(&msg.account_id),
            state.db.get_folder(&msg.folder_id),
        ) {
            if acc.protocol == IncomingProtocol::Imap {
                let db = state.db.clone();
                let mid = message_id.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(pw) = secrets::get_password(&acc.id) {
                        if let Err(err) = imap_client::set_flag(
                            &acc,
                            &pw,
                            &folder.remote_name,
                            uid,
                            "\\Seen",
                            is_read,
                        )
                        .await
                        {
                            let _ = db.set_message_read(&mid, !is_read);
                            let _ = app.emit(
                                "mail:action-failed",
                                ActionFailedEvent {
                                    message_id: mid,
                                    action: "read".to_string(),
                                    error: err,
                                },
                            );
                        }
                    }
                });
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn set_message_flagged(
    app: AppHandle,
    state: State<'_, AppState>,
    message_id: String,
    is_flagged: bool,
) -> Result<(), String> {
    let msg = state
        .db
        .get_message(&message_id)?
        .ok_or_else(|| "Message not found.".to_string())?;
    state.db.set_message_flagged(&message_id, is_flagged)?;

    if let Some(uid) = msg.uid {
        if let (Ok(Some(acc)), Ok(Some(folder))) = (
            state.db.get_account(&msg.account_id),
            state.db.get_folder(&msg.folder_id),
        ) {
            if acc.protocol == IncomingProtocol::Imap {
                let db = state.db.clone();
                let mid = message_id.clone();
                tauri::async_runtime::spawn(async move {
                    if let Ok(pw) = secrets::get_password(&acc.id) {
                        if let Err(err) = imap_client::set_flag(
                            &acc,
                            &pw,
                            &folder.remote_name,
                            uid,
                            "\\Flagged",
                            is_flagged,
                        )
                        .await
                        {
                            let _ = db.set_message_flagged(&mid, !is_flagged);
                            let _ = app.emit(
                                "mail:action-failed",
                                ActionFailedEvent {
                                    message_id: mid,
                                    action: "flag".to_string(),
                                    error: err,
                                },
                            );
                        }
                    }
                });
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn move_message(
    app: AppHandle,
    state: State<'_, AppState>,
    message_id: String,
    target_folder_id: String,
) -> Result<(), String> {
    let msg = state
        .db
        .get_message(&message_id)?
        .ok_or_else(|| "Message not found.".to_string())?;
    let src_folder = state
        .db
        .get_folder(&msg.folder_id)?
        .ok_or_else(|| "Source folder not found.".to_string())?;
    let dst_folder = state
        .db
        .get_folder(&target_folder_id)?
        .ok_or_else(|| "Target folder not found.".to_string())?;

    // Local SQLite move returns immediately (< 5ms)
    state.db.move_message_to_folder(&message_id, &target_folder_id)?;

    if let Some(uid) = msg.uid {
        if let Ok(Some(acc)) = state.db.get_account(&msg.account_id) {
            if acc.protocol == IncomingProtocol::Imap {
                let coordinator = state.coordinator.clone();
                let db = state.db.clone();
                let mid = message_id.clone();
                let src_folder_id = src_folder.id.clone();
                let acc_id = acc.id.clone();
                coordinator.mark_pending_uid(&acc_id, &src_folder_id, uid);

                tauri::async_runtime::spawn(async move {
                    if let Ok(pw) = secrets::get_password(&acc.id) {
                        let res = imap_client::move_message(
                            &acc,
                            &pw,
                            &src_folder.remote_name,
                            &dst_folder.remote_name,
                            uid,
                        )
                        .await;
                        if let Err(err) = res {
                            let _ = db.move_message_to_folder(&mid, &src_folder_id);
                            let _ = app.emit(
                                "mail:action-failed",
                                ActionFailedEvent {
                                    message_id: mid,
                                    action: "move".to_string(),
                                    error: err,
                                },
                            );
                        }
                    }
                    coordinator.clear_pending_uid(&acc_id, &src_folder_id, uid);
                });
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn delete_message(
    app: AppHandle,
    state: State<'_, AppState>,
    message_id: String,
) -> Result<(), String> {
    let msg = state
        .db
        .get_message(&message_id)?
        .ok_or_else(|| "Message not found.".to_string())?;
    let src_folder = state
        .db
        .get_folder(&msg.folder_id)?
        .ok_or_else(|| "Folder not found.".to_string())?;

    // If not already in Trash, move to Trash optimistically
    if src_folder.role != "trash" {
        if let Some(trash) = state.db.find_folder_by_role(&msg.account_id, "trash")? {
            return move_message(app, state, message_id, trash.id).await;
        }
    }

    // Already in Trash: delete locally immediately
    state.db.delete_message(&message_id)?;

    if let Some(uid) = msg.uid {
        if let Ok(Some(acc)) = state.db.get_account(&msg.account_id) {
            if acc.protocol == IncomingProtocol::Imap {
                let coordinator = state.coordinator.clone();
                let mid = message_id.clone();
                let src_folder_id = src_folder.id.clone();
                let acc_id = acc.id.clone();
                coordinator.mark_pending_uid(&acc_id, &src_folder_id, uid);

                tauri::async_runtime::spawn(async move {
                    if let Ok(pw) = secrets::get_password(&acc.id) {
                        if let Err(err) =
                            imap_client::delete_message(&acc, &pw, &src_folder.remote_name, uid)
                                .await
                        {
                            let _ = app.emit(
                                "mail:action-failed",
                                ActionFailedEvent {
                                    message_id: mid,
                                    action: "delete".to_string(),
                                    error: err,
                                },
                            );
                        }
                    }
                    coordinator.clear_pending_uid(&acc_id, &src_folder_id, uid);
                });
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub fn get_signature(state: State<'_, AppState>, account_id: String) -> Result<Signature, String> {
    state.db.get_signature(&account_id)
}

#[tauri::command]
pub fn save_signature(state: State<'_, AppState>, signature: Signature) -> Result<(), String> {
    state.db.save_signature(&signature)
}

#[tauri::command]
pub fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    state.db.get_settings()
}

#[tauri::command]
pub fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    state.db.save_settings(&settings)
}

#[tauri::command]
pub fn get_thread_messages(
    state: State<'_, AppState>,
    account_id: String,
    message_id: String,
) -> Result<Vec<MessageDetail>, String> {
    state.db.get_thread_messages(&account_id, &message_id)
}

#[tauri::command]
pub fn save_attachment_as(source_path: String, dest_path: String) -> Result<(), String> {
    std::fs::copy(&source_path, &dest_path)
        .map(|_| ())
        .map_err(|e| format!("Failed to save attachment: {e}"))
}

#[tauri::command]
pub fn open_attachment_safe(path: String) -> Result<(), String> {
    if parser::is_dangerous_attachment(&path) {
        return Err(
            "Opening executable or script attachments directly is blocked for security. Use Save As instead."
                .to_string(),
        );
    }
    Ok(())
}

#[tauri::command]
pub fn search_contact_suggestions(
    state: State<'_, AppState>,
    account_id: String,
    query: String,
    limit: Option<usize>,
) -> Result<Vec<ContactSuggestion>, String> {
    state
        .db
        .search_contact_suggestions(&account_id, &query, limit.unwrap_or(8))
}

#[tauri::command]
pub fn hide_contact_suggestion(
    state: State<'_, AppState>,
    account_id: String,
    email: String,
) -> Result<(), String> {
    state.db.hide_contact_suggestion(&account_id, &email)
}

#[tauri::command]
pub fn list_unfinished_outbox(state: State<'_, AppState>) -> Result<Vec<OutboxItem>, String> {
    state.db.list_unfinished_outbox()
}

#[tauri::command]
pub fn save_draft(state: State<'_, AppState>, draft: DraftItem) -> Result<(), String> {
    state.db.save_draft(&draft)
}

#[tauri::command]
pub fn get_latest_draft(state: State<'_, AppState>) -> Result<Option<DraftItem>, String> {
    state.db.get_latest_draft()
}

#[tauri::command]
pub fn delete_draft(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.db.delete_draft(&id)
}

#[tauri::command]
pub fn read_diagnostic_logs(state: State<'_, AppState>) -> Result<String, String> {
    state.logger.read_recent_logs(64 * 1024)
}

#[tauri::command]
pub fn get_logs_dir(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.logger.logs_dir().to_string_lossy().to_string())
}

#[tauri::command]
pub fn get_image_trust_rules(
    state: State<'_, AppState>,
) -> Result<ImageTrustRulesResponse, String> {
    let settings = state.db.get_settings()?;
    let rules = state.db.list_trusted_image_rules()?;
    Ok(ImageTrustRulesResponse {
        auto_load_all: settings.auto_load_remote_images,
        rules,
    })
}

#[tauri::command]
pub fn allow_remote_images_sender(
    state: State<'_, AppState>,
    email: String,
) -> Result<TrustedImageRule, String> {
    state.db.add_trusted_image_rule(&email, "sender")
}

#[tauri::command]
pub fn allow_remote_images_domain(
    state: State<'_, AppState>,
    domain: String,
) -> Result<TrustedImageRule, String> {
    state.db.add_trusted_image_rule(&domain, "domain")
}

#[tauri::command]
pub fn remove_image_trust_rule(state: State<'_, AppState>, id: i64) -> Result<(), String> {
    state.db.remove_trusted_image_rule(id)
}

#[tauri::command]
pub fn set_auto_load_remote_images(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    let mut settings = state.db.get_settings()?;
    settings.auto_load_remote_images = enabled;
    state.db.save_settings(&settings)
}
