use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tokio::sync::Mutex;

use crate::db::Database;
use crate::mail::{imap_client, pop3_client};
use crate::models::{Account, IncomingProtocol};
use crate::secrets;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MailSyncedEvent {
    pub account_id: String,
    pub folder_id: Option<String>,
    pub new_count: usize,
}

#[derive(Default)]
pub struct SyncCoordinator {
    locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    pending_uid_ops: std::sync::Mutex<std::collections::HashSet<(String, String, i64)>>,
}

impl SyncCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn account_lock(&self, account_id: &str) -> Arc<Mutex<()>> {
        let mut map = self.locks.lock().await;
        map.entry(account_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn mark_pending_uid(&self, account_id: &str, folder_id: &str, uid: i64) {
        if let Ok(mut set) = self.pending_uid_ops.lock() {
            set.insert((account_id.to_string(), folder_id.to_string(), uid));
        }
    }

    pub fn clear_pending_uid(&self, account_id: &str, folder_id: &str, uid: i64) {
        if let Ok(mut set) = self.pending_uid_ops.lock() {
            set.remove(&(account_id.to_string(), folder_id.to_string(), uid));
        }
    }

    pub fn is_pending_uid(&self, account_id: &str, folder_id: &str, uid: i64) -> bool {
        self.pending_uid_ops
            .lock()
            .map(|set| set.contains(&(account_id.to_string(), folder_id.to_string(), uid)))
            .unwrap_or(false)
    }
}

/// Runs a deduplicated sync for one account (prevents IDLE, timer, and manual Refresh from colliding).
pub async fn sync_account_serialized(
    db: &Arc<Database>,
    coordinator: &Arc<SyncCoordinator>,
    app: Option<&AppHandle>,
    account: &Account,
) -> Result<(usize, usize), String> {
    let lock = coordinator.account_lock(&account.id).await;
    let Ok(_guard) = lock.try_lock() else {
        // Another sync is already running for this account — skip cleanly
        return Ok((0, 0));
    };

    let password = secrets::get_password(&account.id)?;
    let now = chrono::Utc::now().timestamp();
    let res = match account.protocol {
        IncomingProtocol::Imap => {
            imap_client::sync_account_with_guard(db, account, &password, Some(coordinator.as_ref()))
                .await
        }
        IncomingProtocol::Pop3 => pop3_client::sync_account(db, account, &password).await,
    };

    match res {
        Ok((new_messages, folders_synced)) => {
            let _ = db.update_account_sync_status(&account.id, now, None);
            if let Some(handle) = app {
                let _ = handle.emit(
                    "mail:synced",
                    MailSyncedEvent {
                        account_id: account.id.clone(),
                        folder_id: None,
                        new_count: new_messages,
                    },
                );
            }
            Ok((new_messages, folders_synced))
        }
        Err(err) => {
            let _ = db.update_account_sync_status(&account.id, now, Some(&err));
            Err(err)
        }
    }
}

/// Spawns the lightweight background auto-sync scheduler (IMAP IDLE hint + configurable interval).
pub fn spawn_background_sync_worker(
    app: AppHandle,
    db: Arc<Database>,
    coordinator: Arc<SyncCoordinator>,
) {
    tauri::async_runtime::spawn(async move {
        let mut backoff_secs = 2u64;
        // Brief initial pause so cached UI renders instantaneously first
        tokio::time::sleep(Duration::from_secs(3)).await;

        loop {
            let settings = db.get_settings().unwrap_or_default();
            let interval_secs = settings.sync_interval_secs;

            if interval_secs == 0 {
                // Manual only
                tokio::time::sleep(Duration::from_secs(10)).await;
                continue;
            }

            let accounts = db.list_accounts().unwrap_or_default();
            let mut had_error = false;
            for acc in accounts {
                if let Err(_) =
                    sync_account_serialized(&db, &coordinator, Some(&app), &acc).await
                {
                    had_error = true;
                }
            }

            let backoff_steps = [5u64, 15, 30, 60];
            let wait_secs = if had_error {
                let idx = (backoff_secs as usize).min(backoff_steps.len() - 1);
                let w = backoff_steps[idx];
                backoff_secs = (backoff_secs + 1).min(backoff_steps.len() as u64 - 1);
                w
            } else {
                backoff_secs = 0;
                interval_secs.max(15)
            };

            tokio::time::sleep(Duration::from_secs(wait_secs)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_uid_guard_prevents_sync_reinsertion_until_cleared() {
        let coord = SyncCoordinator::new();
        assert!(!coord.is_pending_uid("acc-1", "inbox", 42));
        coord.mark_pending_uid("acc-1", "inbox", 42);
        assert!(coord.is_pending_uid("acc-1", "inbox", 42));
        assert!(!coord.is_pending_uid("acc-1", "inbox", 43));
        coord.clear_pending_uid("acc-1", "inbox", 42);
        assert!(!coord.is_pending_uid("acc-1", "inbox", 42));
    }
}
