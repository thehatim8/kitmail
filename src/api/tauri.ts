import { invoke } from "@tauri-apps/api/core";
import type {
  Account,
  AccountInput,
  AppSettings,
  ComposePayload,
  ConnectionTestResult,
  ContactSuggestion,
  Folder,
  ImageTrustRulesResponse,
  MessageDetail,
  MessageSummary,
  Signature,
  SyncReport,
  TrustedImageRule,
} from "../types";

export const api = {
  listAccounts: () => invoke<Account[]>("list_accounts"),
  saveAccount: (input: AccountInput) => invoke<Account>("save_account", { input }),
  deleteAccount: (accountId: string) => invoke<void>("delete_account", { accountId }),
  testConnection: (input: AccountInput) =>
    invoke<ConnectionTestResult>("test_connection", { input }),

  listFolders: (accountId: string) => invoke<Folder[]>("list_folders", { accountId }),
  listMessages: (params: {
    folderId: string;
    unreadOnly: boolean;
    searchQuery?: string;
    limit?: number;
    offset?: number;
  }) =>
    invoke<MessageSummary[]>("list_messages", {
      folderId: params.folderId,
      unreadOnly: params.unreadOnly,
      searchQuery: params.searchQuery ?? null,
      limit: params.limit ?? 500,
      offset: params.offset ?? 0,
    }),
  getMessageDetail: (messageId: string) =>
    invoke<MessageDetail>("get_message_detail", { messageId }),
  getThreadMessages: (accountId: string, messageId: string) =>
    invoke<MessageDetail[]>("get_thread_messages", { accountId, messageId }),

  syncAccount: (accountId: string) => invoke<SyncReport>("sync_account", { accountId }),
  syncAllAccounts: () => invoke<SyncReport[]>("sync_all_accounts"),

  sendEmail: (payload: ComposePayload) => invoke<string>("send_email", { payload }),
  queueSendEmail: (payload: ComposePayload) =>
    invoke<{ outboxId: string }>("queue_send_email", { payload }),
  cancelOutboxSend: (outboxId: string) =>
    invoke<boolean>("cancel_outbox_send", { outboxId }),
  retryOutboxSend: (outboxId: string) =>
    invoke<void>("retry_outbox_send", { outboxId }),

  setMessageRead: (messageId: string, isRead: boolean) =>
    invoke<void>("set_message_read", { messageId, isRead }),
  setMessageFlagged: (messageId: string, isFlagged: boolean) =>
    invoke<void>("set_message_flagged", { messageId, isFlagged }),
  moveMessage: (messageId: string, targetFolderId: string) =>
    invoke<void>("move_message", { messageId, targetFolderId }),
  deleteMessage: (messageId: string) => invoke<void>("delete_message", { messageId }),

  getSignature: (accountId: string) => invoke<Signature>("get_signature", { accountId }),
  saveSignature: (signature: Signature) => invoke<void>("save_signature", { signature }),

  getSettings: () => invoke<AppSettings>("get_settings"),
  saveSettings: (settings: AppSettings) => invoke<void>("save_settings", { settings }),

  saveAttachmentAs: (sourcePath: string, destPath: string) =>
    invoke<void>("save_attachment_as", { sourcePath, destPath }),
  openAttachmentSafe: (path: string) =>
    invoke<void>("open_attachment_safe", { path }),

  searchContactSuggestions: (accountId: string, query: string, limit = 8) =>
    invoke<ContactSuggestion[]>("search_contact_suggestions", {
      accountId,
      query,
      limit,
    }),
  hideContactSuggestion: (accountId: string, email: string) =>
    invoke<void>("hide_contact_suggestion", { accountId, email }),

  getImageTrustRules: () => invoke<ImageTrustRulesResponse>("get_image_trust_rules"),
  allowRemoteImagesSender: (email: string) =>
    invoke<TrustedImageRule>("allow_remote_images_sender", { email }),
  allowRemoteImagesDomain: (domain: string) =>
    invoke<TrustedImageRule>("allow_remote_images_domain", { domain }),
  removeImageTrustRule: (id: number) =>
    invoke<void>("remove_image_trust_rule", { id }),
  setAutoLoadRemoteImages: (enabled: boolean) =>
    invoke<void>("set_auto_load_remote_images", { enabled }),

  readDiagnosticLogs: () => invoke<string>("read_diagnostic_logs"),
  getLogsDir: () => invoke<string>("get_logs_dir"),
  saveDraft: (draft: {
    id: string;
    accountId: string;
    mode: string;
    toAddr: string;
    ccAddr: string;
    bccAddr: string;
    subject: string;
    bodyHtml: string;
    inReplyTo?: string | null;
    referencesHeader?: string | null;
    updatedAt: number;
  }) => invoke<void>("save_draft", { draft }),
  deleteDraft: (id: string) => invoke<void>("delete_draft", { id }),
};
