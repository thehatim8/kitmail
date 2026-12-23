export type IncomingProtocol = "IMAP" | "POP3";
export type EncryptionMode = "SSL" | "STARTTLS" | "NONE";

export interface Account {
  id: string;
  displayName: string;
  email: string;
  protocol: IncomingProtocol;
  username: string;
  incomingHost: string;
  incomingPort: number;
  incomingEncryption: EncryptionMode;
  smtpHost: string;
  smtpPort: number;
  smtpEncryption: EncryptionMode;
  smtpAuth: boolean;
  pop3LeaveOnServer: boolean;
  imapSaveSent: boolean;
  createdAt: number;
  lastSyncAt: number | null;
  syncError: string | null;
}

export interface AccountInput {
  id?: string | null;
  displayName: string;
  email: string;
  protocol: IncomingProtocol;
  username: string;
  password?: string | null;
  incomingHost: string;
  incomingPort: number;
  incomingEncryption: EncryptionMode;
  smtpHost: string;
  smtpPort: number;
  smtpEncryption: EncryptionMode;
  smtpAuth: boolean;
  pop3LeaveOnServer: boolean;
  imapSaveSent: boolean;
}

export interface ConnectionTestResult {
  incomingOk: boolean;
  incomingMessage: string;
  outgoingOk: boolean;
  outgoingMessage: string;
}

export interface Folder {
  id: string;
  accountId: string;
  remoteName: string;
  displayName: string;
  role: string;
  unreadCount: number;
  totalCount: number;
  lastSyncedUid: number;
  uidValidity: number | null;
  isSpecialUse?: boolean;
}

export interface MessageSummary {
  id: string;
  accountId: string;
  folderId: string;
  uid: number | null;
  messageIdHeader: string | null;
  inReplyTo?: string | null;
  referencesHeader?: string | null;
  subject: string;
  fromName: string;
  fromEmail: string;
  toAddr: string;
  dateTs: number;
  snippet: string;
  isRead: boolean;
  isFlagged: boolean;
  hasAttachments: boolean;
  bodyLoaded: boolean;
}

export interface ThreadGroup {
  key: string;
  latest: MessageSummary;
  messages: MessageSummary[]; // sorted oldest -> newest
  unreadCount: number;
  hasAttachments: boolean;
  isFlagged: boolean;
}

export interface AttachmentInfo {
  id: string;
  messageId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentId: string | null;
  isInline: boolean;
  localPath: string;
  isDangerous?: boolean;
}

export interface MessageDetail {
  id: string;
  accountId: string;
  folderId: string;
  uid: number | null;
  messageIdHeader: string | null;
  inReplyTo: string | null;
  referencesHeader: string | null;
  subject: string;
  fromName: string;
  fromEmail: string;
  toAddr: string;
  ccAddr: string;
  dateTs: number;
  isRead: boolean;
  isFlagged: boolean;
  hasAttachments: boolean;
  bodyHtml: string | null;
  bodyText: string | null;
  attachments: AttachmentInfo[];
  folderRole?: string;
  snippet?: string;
  replyToAddr?: string | null;
  replyToMismatch?: boolean;
  authFailed?: boolean;
}

export interface ContactSuggestion {
  accountId: string;
  email: string;
  displayName: string;
  sentCount: number;
  receivedCount: number;
  lastUsedAt: number;
}

export interface OutgoingAttachment {
  filename: string;
  contentType?: string | null;
  path?: string | null;
  dataBase64?: string | null;
  contentId?: string | null;
  isInline: boolean;
}

export interface ComposePayload {
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  htmlBody: string;
  textBody: string;
  inReplyTo?: string | null;
  references?: string | null;
  attachments: OutgoingAttachment[];
}

export interface Signature {
  accountId: string;
  name: string;
  htmlContent: string;
  includeOnNew: boolean;
  includeOnReply: boolean;
}

export interface AppSettings {
  defaultFontFamily: string;
  defaultFontSize: string;
  defaultTextColor: string;
  theme: "light" | "dark" | "system";
  syncIntervalSecs: number;
  conversationThreading: boolean;
  autoLoadRemoteImages: boolean;
  undoSendDelay: boolean;
}

export interface SendToast {
  outboxId: string;
  accountId: string;
  subject: string;
  status: "sending" | "sent" | "failed";
  error?: string;
  canUndo: boolean;
  draftPayload?: ComposePayload;
}

export interface TrustedImageRule {
  id: number;
  pattern: string;
  kind: "sender" | "domain";
  createdAt: string;
}

export interface ImageTrustRulesResponse {
  autoLoadAll: boolean;
  rules: TrustedImageRule[];
}

export interface SyncReport {
  accountId: string;
  newMessages: number;
  foldersSynced: number;
  error: string | null;
}

export type ComposeMode = "new" | "reply" | "replyAll" | "forward";

export interface ComposeContext {
  mode: ComposeMode;
  accountId: string;
  to: string;
  cc: string;
  bcc: string;
  subject: string;
  initialHtml: string;
  quoteHtml?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
}
