import { create } from "zustand";
import { api } from "../api/tauri";
import type {
  Account,
  AppSettings,
  ComposeContext,
  Folder,
  MessageDetail,
  MessageSummary,
  SendToast,
  Signature,
  TrustedImageRule,
  ComposePayload,
} from "../types";
import { buildClassicOutlookQuoteBlock, stripReplyPrefix } from "../utils/outlookFormat";

const DEFAULT_SETTINGS: AppSettings = {
  defaultFontFamily: "Calibri, Aptos, 'Segoe UI', Arial, sans-serif",
  defaultFontSize: "11pt",
  defaultTextColor: "#000000",
  theme: "system",
  syncIntervalSecs: 30,
  conversationThreading: true,
  autoLoadRemoteImages: false,
  undoSendDelay: true,
};

interface MailStore {
  accounts: Account[];
  foldersByAccount: Record<string, Folder[]>;
  selectedAccountId: string | null;
  selectedFolderId: string | null;
  messages: MessageSummary[];
  selectedMessageId: string | null;
  selectedMessage: MessageDetail | null;
  threadMessages: MessageDetail[];
  loadingBody: boolean;
  unreadOnly: boolean;
  searchQuery: string;
  isSyncing: boolean;
  statusText: string | null;
  settings: AppSettings;
  signaturesByAccount: Record<string, Signature>;
  trustedImageRules: TrustedImageRule[];
  autoLoadRemoteImages: boolean;
  sendToasts: SendToast[];

  composer: ComposeContext | null;
  composerDetached: boolean;
  accountModalOpen: boolean;
  editingAccount: Account | null;
  settingsModalOpen: boolean;

  bootstrap: () => Promise<void>;
  refreshAccountsAndFolders: () => Promise<void>;
  selectFolder: (accountId: string, folderId: string) => Promise<void>;
  refreshMessages: () => Promise<void>;
  selectMessage: (messageId: string) => Promise<void>;
  refreshActiveThread: () => Promise<void>;
  setUnreadOnly: (v: boolean) => Promise<void>;
  setSearchQuery: (q: string) => Promise<void>;
  syncAll: () => Promise<void>;
  syncOne: (accountId: string) => Promise<void>;

  openNewComposer: () => Promise<void>;
  openReplyComposer: (mode: "reply" | "replyAll" | "forward", msgOverride?: MessageDetail) => Promise<void>;
  closeComposer: () => void;
  setComposerDetached: (detached: boolean) => void;
  cycleTheme: () => Promise<void>;

  openAddAccount: () => void;
  openEditAccount: (acc: Account) => void;
  closeAccountModal: () => void;
  openSettings: () => void;
  closeSettings: () => void;
  saveSettings: (s: AppSettings) => Promise<void>;
  saveSignature: (sig: Signature) => Promise<void>;

  loadImageTrustRules: () => Promise<void>;
  allowImagesSender: (email: string) => Promise<void>;
  allowImagesDomain: (domain: string) => Promise<void>;
  removeImageRule: (id: number) => Promise<void>;
  setAutoLoadImages: (enabled: boolean) => Promise<void>;

  queueSend: (payload: ComposePayload, undoable: boolean) => Promise<void>;
  undoSend: (outboxId: string) => Promise<void>;
  retrySend: (outboxId: string) => Promise<void>;
  dismissToast: (outboxId: string) => void;
  reopenDraftFromToast: (outboxId: string) => void;
  handleSendSuccessEvent: (outboxId: string) => Promise<void>;
  handleSendFailedEvent: (outboxId: string, error: string) => void;
  quietRefreshAfterSync: (newCount: number) => Promise<void>;

  toggleRead: (msgId: string, isRead: boolean) => Promise<void>;
  toggleFlag: (msgId: string, isFlagged: boolean) => Promise<void>;
  moveSelectedToFolder: (targetFolderId: string) => Promise<void>;
  deleteMessageOptimistic: (msgId: string) => Promise<void>;
  deleteSelected: () => Promise<void>;
  setStatus: (text: string | null) => void;
}

export const useMailStore = create<MailStore>((set, get) => ({
  accounts: [],
  foldersByAccount: {},
  selectedAccountId: null,
  selectedFolderId: null,
  messages: [],
  selectedMessageId: null,
  selectedMessage: null,
  threadMessages: [],
  loadingBody: false,
  unreadOnly: false,
  searchQuery: "",
  isSyncing: false,
  statusText: null,
  settings: DEFAULT_SETTINGS,
  signaturesByAccount: {},
  trustedImageRules: [],
  autoLoadRemoteImages: false,
  sendToasts: [],

  composer: null,
  composerDetached: false,
  accountModalOpen: false,
  editingAccount: null,
  settingsModalOpen: false,

  setStatus: (text) => set({ statusText: text }),

  bootstrap: async () => {
    try {
      const [settings, trust] = await Promise.all([
        api.getSettings(),
        api.getImageTrustRules(),
      ]);
      set({
        settings,
        trustedImageRules: trust.rules,
        autoLoadRemoteImages: trust.autoLoadAll,
      });
    } catch {
      // use defaults
    }
    await get().refreshAccountsAndFolders();
  },

  refreshAccountsAndFolders: async () => {
    const accounts = await api.listAccounts();
    const foldersByAccount: Record<string, Folder[]> = {};
    const signaturesByAccount: Record<string, Signature> = {};

    for (const acc of accounts) {
      const [folders, sig] = await Promise.all([
        api.listFolders(acc.id),
        api.getSignature(acc.id),
      ]);
      foldersByAccount[acc.id] = folders;
      signaturesByAccount[acc.id] = sig;
    }

    let { selectedAccountId, selectedFolderId } = get();
    if (!selectedAccountId && accounts.length > 0) {
      selectedAccountId = accounts[0].id;
    } else if (selectedAccountId && !accounts.some((a) => a.id === selectedAccountId)) {
      selectedAccountId = accounts[0]?.id ?? null;
      selectedFolderId = null;
    }

    if (selectedAccountId && !selectedFolderId) {
      const folders = foldersByAccount[selectedAccountId] || [];
      const inbox = folders.find((f) => f.role === "inbox") || folders[0];
      selectedFolderId = inbox?.id ?? null;
    }

    set({
      accounts,
      foldersByAccount,
      signaturesByAccount,
      selectedAccountId,
      selectedFolderId,
    });

    if (selectedFolderId) {
      await get().refreshMessages();
    } else {
      set({ messages: [], selectedMessageId: null, selectedMessage: null });
    }
  },

  selectFolder: async (accountId, folderId) => {
    set({
      selectedAccountId: accountId,
      selectedFolderId: folderId,
      selectedMessageId: null,
      selectedMessage: null,
      threadMessages: [],
    });
    await get().refreshMessages();
  },

  refreshMessages: async () => {
    const { selectedFolderId, unreadOnly, searchQuery } = get();
    if (!selectedFolderId) {
      set({ messages: [] });
      return;
    }
    const messages = await api.listMessages({
      folderId: selectedFolderId,
      unreadOnly,
      searchQuery,
    });
    set({ messages });
  },

  selectMessage: async (messageId) => {
    set({ selectedMessageId: messageId, loadingBody: true });
    try {
      const detail = await api.getMessageDetail(messageId);
      let thread: MessageDetail[] = [detail];
      try {
        const fetched = await api.getThreadMessages(detail.accountId, detail.id);
        if (fetched.length > 0) {
          thread = fetched;
        }
      } catch {
        // fallback to single message
      }
      set({ selectedMessage: detail, threadMessages: thread, loadingBody: false });
      if (!detail.isRead) {
        await api.setMessageRead(messageId, true);
        set((state) => ({
          messages: state.messages.map((m) =>
            m.id === messageId ? { ...m, isRead: true } : m
          ),
          selectedMessage:
            state.selectedMessage?.id === messageId
              ? { ...state.selectedMessage, isRead: true }
              : state.selectedMessage,
          threadMessages: state.threadMessages.map((m) =>
            m.id === messageId ? { ...m, isRead: true } : m
          ),
        }));
        const accId = detail.accountId;
        const folders = await api.listFolders(accId);
        set((state) => ({
          foldersByAccount: { ...state.foldersByAccount, [accId]: folders },
        }));
      }
    } catch (err) {
      set({ loadingBody: false, statusText: `Failed to load message: ${err}` });
    }
  },

  refreshActiveThread: async () => {
    const sel = get().selectedMessage;
    if (!sel) return;
    try {
      const thread = await api.getThreadMessages(sel.accountId, sel.id);
      if (thread.length > 0) {
        set({ threadMessages: thread });
      }
    } catch {
      // ignore
    }
  },

  setUnreadOnly: async (v) => {
    set({ unreadOnly: v });
    await get().refreshMessages();
  },

  setSearchQuery: async (q) => {
    set({ searchQuery: q });
    await get().refreshMessages();
  },

  syncAll: async () => {
    if (get().isSyncing) return;
    set({ isSyncing: true, statusText: "Syncing all accounts..." });
    try {
      const reports = await api.syncAllAccounts();
      const totalNew = reports.reduce((s, r) => s + r.newMessages, 0);
      const firstErr = reports.find((r) => r.error)?.error;
      await get().refreshAccountsAndFolders();
      set({
        isSyncing: false,
        statusText: firstErr
          ? `Sync finished with error: ${firstErr}`
          : `Synced (${totalNew} new message${totalNew === 1 ? "" : "s"})`,
      });
    } catch (err) {
      set({ isSyncing: false, statusText: `Sync error: ${err}` });
    }
  },

  syncOne: async (accountId) => {
    if (get().isSyncing) return;
    set({ isSyncing: true, statusText: "Syncing account..." });
    try {
      const r = await api.syncAccount(accountId);
      await get().refreshAccountsAndFolders();
      set({
        isSyncing: false,
        statusText: r.error
          ? `Sync error: ${r.error}`
          : `Synced (${r.newMessages} new)`,
      });
    } catch (err) {
      set({ isSyncing: false, statusText: `Sync error: ${err}` });
    }
  },

  openNewComposer: async () => {
    const { accounts, selectedAccountId, signaturesByAccount, settings } = get();
    const accountId = selectedAccountId || accounts[0]?.id;
    if (!accountId) {
      set({ accountModalOpen: true, editingAccount: null });
      return;
    }
    const sig = signaturesByAccount[accountId] ?? (await api.getSignature(accountId));
    const font = settings.defaultFontFamily;
    const size = settings.defaultFontSize;
    const color = settings.defaultTextColor;
    const initialHtml =
      sig.includeOnNew && sig.htmlContent.trim()
        ? `<div style="font-family:${font};font-size:${size};color:${color};"><br></div><div style="font-family:${font};font-size:${size};color:${color};"><br></div><div>${sig.htmlContent}</div>`
        : `<div style="font-family:${font};font-size:${size};color:${color};"><br></div><div style="font-family:${font};font-size:${size};color:${color};"><br></div>`;

    set({
      composer: {
        mode: "new",
        accountId,
        to: "",
        cc: "",
        bcc: "",
        subject: "",
        initialHtml,
        quoteHtml: null,
      },
      composerDetached: false,
    });
  },

  openReplyComposer: async (mode, msgOverride) => {
    const { accounts, signaturesByAccount, settings } = get();
    const selectedMessage = msgOverride ?? get().selectedMessage;
    if (!selectedMessage) return;
    const account = accounts.find((a) => a.id === selectedMessage.accountId) || accounts[0];
    if (!account) return;

    const sig =
      signaturesByAccount[account.id] ?? (await api.getSignature(account.id));
    const baseSubject = stripReplyPrefix(selectedMessage.subject || "");
    const subject = mode === "forward" ? `FW: ${baseSubject}` : `RE: ${baseSubject}`;

    let to = "";
    let cc = "";
    if (mode === "reply") {
      to = selectedMessage.fromEmail;
    } else if (mode === "replyAll") {
      const ownLower = account.email.toLowerCase();
      const allTo = [selectedMessage.fromEmail];
      if (selectedMessage.toAddr) {
        selectedMessage.toAddr.split(",").forEach((s) => {
          const t = s.trim();
          if (t && !t.toLowerCase().includes(ownLower)) allTo.push(t);
        });
      }
      to = Array.from(new Set(allTo.filter(Boolean))).join(", ");
      if (selectedMessage.ccAddr) {
        cc = selectedMessage.ccAddr
          .split(",")
          .map((s) => s.trim())
          .filter((s) => s && !s.toLowerCase().includes(ownLower))
          .join(", ");
      }
    }

    const refs = [selectedMessage.referencesHeader, selectedMessage.messageIdHeader]
      .filter(Boolean)
      .join(" ")
      .trim();

    const font = settings.defaultFontFamily;
    const size = settings.defaultFontSize;
    const color = settings.defaultTextColor;

    // 2 empty cursor lines at top + optional signature ABOVE the quote block
    const bodyHtml =
      sig.includeOnReply && sig.htmlContent.trim()
        ? `<div style="font-family:${font};font-size:${size};color:${color};"><br></div><div style="font-family:${font};font-size:${size};color:${color};"><br></div><div>${sig.htmlContent}</div>`
        : `<div style="font-family:${font};font-size:${size};color:${color};"><br></div><div style="font-family:${font};font-size:${size};color:${color};"><br></div>`;

    // Classic Outlook quote block kept separate so it can be collapsed behind `...`
    const quoteHtml = buildClassicOutlookQuoteBlock(selectedMessage, undefined, settings);

    set({
      composer: {
        mode,
        accountId: account.id,
        to,
        cc,
        bcc: "",
        subject,
        initialHtml: bodyHtml,
        quoteHtml,
        inReplyTo: mode === "forward" ? null : selectedMessage.messageIdHeader,
        references: mode === "forward" ? null : refs || null,
      },
      composerDetached: false,
    });
  },

  closeComposer: () => set({ composer: null, composerDetached: false }),
  setComposerDetached: (detached) => set({ composerDetached: detached }),
  cycleTheme: async () => {
    const curr = get().settings.theme;
    const next: AppSettings["theme"] =
      curr === "system" ? "light" : curr === "light" ? "dark" : "system";
    const updated = { ...get().settings, theme: next };
    set({ settings: updated });
    await api.saveSettings(updated);
  },
  openAddAccount: () => set({ accountModalOpen: true, editingAccount: null }),
  openEditAccount: (acc) => set({ accountModalOpen: true, editingAccount: acc }),
  closeAccountModal: () => set({ accountModalOpen: false, editingAccount: null }),
  openSettings: () => set({ settingsModalOpen: true }),
  closeSettings: () => set({ settingsModalOpen: false }),

  saveSettings: async (s) => {
    await api.saveSettings(s);
    set({ settings: s });
  },

  saveSignature: async (sig) => {
    await api.saveSignature(sig);
    set((state) => ({
      signaturesByAccount: { ...state.signaturesByAccount, [sig.accountId]: sig },
    }));
  },

  loadImageTrustRules: async () => {
    const res = await api.getImageTrustRules();
    set({ trustedImageRules: res.rules, autoLoadRemoteImages: res.autoLoadAll });
  },

  allowImagesSender: async (email) => {
    await api.allowRemoteImagesSender(email);
    await get().loadImageTrustRules();
    set({ statusText: `Trusted remote images from ${email}` });
  },

  allowImagesDomain: async (domain) => {
    const normalized = domain.startsWith("@") ? domain : `@${domain}`;
    await api.allowRemoteImagesDomain(normalized);
    await get().loadImageTrustRules();
    set({ statusText: `Trusted remote images from ${normalized}` });
  },

  removeImageRule: async (id) => {
    await api.removeImageTrustRule(id);
    await get().loadImageTrustRules();
  },

  setAutoLoadImages: async (enabled) => {
    await api.setAutoLoadRemoteImages(enabled);
    set((state) => ({
      autoLoadRemoteImages: enabled,
      settings: { ...state.settings, autoLoadRemoteImages: enabled },
    }));
  },

  queueSend: async (payload, undoable) => {
    const { outboxId } = await api.queueSendEmail(payload);
    const toast: SendToast = {
      outboxId,
      accountId: payload.accountId,
      subject: payload.subject || "(No Subject)",
      status: "sending",
      canUndo: undoable,
      draftPayload: payload,
    };
    set((state) => ({
      sendToasts: [...state.sendToasts, toast],
      statusText: "Sending...",
    }));
    if (undoable) {
      window.setTimeout(() => {
        set((state) => ({
          sendToasts: state.sendToasts.map((t) =>
            t.outboxId === outboxId ? { ...t, canUndo: false } : t
          ),
        }));
      }, 4800);
    }
  },

  undoSend: async (outboxId) => {
    const cancelled = await api.cancelOutboxSend(outboxId);
    if (cancelled) {
      const target = get().sendToasts.find((t) => t.outboxId === outboxId);
      set((state) => ({
        sendToasts: state.sendToasts.filter((t) => t.outboxId !== outboxId),
        statusText: "Send cancelled",
      }));
      if (target?.draftPayload) {
        const p = target.draftPayload;
        set({
          composer: {
            mode: p.inReplyTo ? "reply" : "new",
            accountId: p.accountId,
            to: p.to.join(", "),
            cc: p.cc.join(", "),
            bcc: p.bcc.join(", "),
            subject: p.subject,
            initialHtml: p.htmlBody,
            inReplyTo: p.inReplyTo,
            references: p.references,
          },
          composerDetached: false,
        });
      }
    }
  },

  retrySend: async (outboxId) => {
    set((state) => ({
      sendToasts: state.sendToasts.map((t) =>
        t.outboxId === outboxId ? { ...t, status: "sending", error: undefined, canUndo: false } : t
      ),
    }));
    await api.retryOutboxSend(outboxId);
  },

  dismissToast: (outboxId) =>
    set((state) => ({
      sendToasts: state.sendToasts.filter((t) => t.outboxId !== outboxId),
    })),

  reopenDraftFromToast: (outboxId) => {
    const target = get().sendToasts.find((t) => t.outboxId === outboxId);
    if (!target?.draftPayload) return;
    const p = target.draftPayload;
    set((state) => ({
      sendToasts: state.sendToasts.filter((t) => t.outboxId !== outboxId),
      composer: {
        mode: p.inReplyTo ? "reply" : "new",
        accountId: p.accountId,
        to: p.to.join(", "),
        cc: p.cc.join(", "),
        bcc: p.bcc.join(", "),
        subject: p.subject,
        initialHtml: p.htmlBody,
        inReplyTo: p.inReplyTo,
        references: p.references,
      },
      composerDetached: false,
    }));
  },

  handleSendSuccessEvent: async (outboxId) => {
    set((state) => ({
      sendToasts: state.sendToasts.map((t) =>
        t.outboxId === outboxId ? { ...t, status: "sent", canUndo: false } : t
      ),
      statusText: "Sent",
    }));
    await get().refreshAccountsAndFolders();
    await get().refreshActiveThread();
    window.setTimeout(() => {
      set((state) => ({
        sendToasts: state.sendToasts.filter((t) => t.outboxId !== outboxId),
      }));
    }, 3000);
  },

  handleSendFailedEvent: (outboxId, error) => {
    set((state) => ({
      sendToasts: state.sendToasts.map((t) =>
        t.outboxId === outboxId ? { ...t, status: "failed", error, canUndo: false } : t
      ),
      statusText: `Send failed: ${error}`,
    }));
  },

  quietRefreshAfterSync: async (newCount) => {
    const { accounts, selectedFolderId } = get();
    const foldersByAccount: Record<string, Folder[]> = {};
    for (const acc of accounts) {
      foldersByAccount[acc.id] = await api.listFolders(acc.id);
    }
    set({ foldersByAccount });
    if (selectedFolderId) {
      const messages = await api.listMessages({
        folderId: selectedFolderId,
        unreadOnly: get().unreadOnly,
        searchQuery: get().searchQuery,
      });
      set({ messages });
    }
    await get().refreshActiveThread();
    set({
      statusText:
        newCount > 0
          ? `Synced ${newCount} new message${newCount === 1 ? "" : "s"}`
          : "Last synced just now",
    });
  },

  toggleRead: async (msgId, isRead) => {
    const prevMsg = get().messages.find((m) => m.id === msgId);
    const wasUnread = prevMsg ? !prevMsg.isRead : false;
    const accId = prevMsg?.accountId || get().selectedAccountId;
    const folderId = prevMsg?.folderId || get().selectedFolderId;

    // Immediate optimistic UI update (< 10ms)
    set((state) => ({
      messages: state.messages.map((m) => (m.id === msgId ? { ...m, isRead } : m)),
      selectedMessage:
        state.selectedMessage?.id === msgId
          ? { ...state.selectedMessage, isRead }
          : state.selectedMessage,
      threadMessages: state.threadMessages.map((m) =>
        m.id === msgId ? { ...m, isRead } : m
      ),
      foldersByAccount:
        accId && folderId && prevMsg && wasUnread !== !isRead
          ? {
              ...state.foldersByAccount,
              [accId]: (state.foldersByAccount[accId] || []).map((f) =>
                f.id === folderId
                  ? { ...f, unreadCount: Math.max(0, f.unreadCount + (isRead ? -1 : 1)) }
                  : f
              ),
            }
          : state.foldersByAccount,
    }));

    await api.setMessageRead(msgId, isRead);
  },

  toggleFlag: async (msgId, isFlagged) => {
    // Immediate optimistic UI update (< 10ms)
    set((state) => ({
      messages: state.messages.map((m) =>
        m.id === msgId ? { ...m, isFlagged } : m
      ),
      selectedMessage:
        state.selectedMessage?.id === msgId
          ? { ...state.selectedMessage, isFlagged }
          : state.selectedMessage,
      threadMessages: state.threadMessages.map((m) =>
        m.id === msgId ? { ...m, isFlagged } : m
      ),
    }));
    await api.setMessageFlagged(msgId, isFlagged);
  },

  moveSelectedToFolder: async (targetFolderId) => {
    const msg = get().selectedMessage;
    if (!msg) return;
    const oldList = get().messages;
    const idx = oldList.findIndex((m) => m.id === msg.id);
    const nextList = oldList.filter((m) => m.id !== msg.id);
    const nextSel = nextList[Math.min(idx, nextList.length - 1)] || null;

    set((state) => ({
      messages: nextList,
      threadMessages: state.threadMessages.filter((m) => m.id !== msg.id),
      selectedMessageId: nextSel?.id ?? null,
      selectedMessage: null,
      statusText: "Moved message",
    }));

    await api.moveMessage(msg.id, targetFolderId);
    if (nextSel) {
      await get().selectMessage(nextSel.id);
    }
    const accId = msg.accountId;
    const folders = await api.listFolders(accId);
    set((state) => ({
      foldersByAccount: { ...state.foldersByAccount, [accId]: folders },
    }));
  },

  deleteMessageOptimistic: async (msgId) => {
    const state = get();
    const targetSummary = state.messages.find((m) => m.id === msgId);
    const accId = targetSummary?.accountId || state.selectedMessage?.accountId || state.selectedAccountId;
    const folderId = targetSummary?.folderId || state.selectedMessage?.folderId || state.selectedFolderId;
    const folders = accId ? state.foldersByAccount[accId] || [] : [];
    const currentFolder = folders.find((f) => f.id === folderId);
    const isTrash = currentFolder?.role === "trash";
    const wasUnread = targetSummary ? !targetSummary.isRead : false;

    const idx = state.messages.findIndex((m) => m.id === msgId);
    const nextList = state.messages.filter((m) => m.id !== msgId);
    const nextThread = state.threadMessages.filter((m) => m.id !== msgId);
    const deletingSelected = state.selectedMessageId === msgId;
    const nextSel = deletingSelected
      ? nextList[Math.min(Math.max(idx, 0), nextList.length - 1)] || null
      : null;

    // Immediate optimistic removal (< 10ms)
    set({
      messages: nextList,
      threadMessages: nextThread,
      selectedMessageId: deletingSelected ? nextSel?.id ?? null : state.selectedMessageId,
      selectedMessage: deletingSelected ? null : state.selectedMessage,
      statusText: isTrash ? "Deleted" : "Moved to Trash",
      foldersByAccount:
        accId && folderId && wasUnread
          ? {
              ...state.foldersByAccount,
              [accId]: folders.map((f) =>
                f.id === folderId
                  ? { ...f, unreadCount: Math.max(0, f.unreadCount - 1) }
                  : f
              ),
            }
          : state.foldersByAccount,
    });

    await api.deleteMessage(msgId);
    if (deletingSelected && nextSel) {
      await get().selectMessage(nextSel.id);
    }
  },

  deleteSelected: async () => {
    const id = get().selectedMessageId;
    if (!id) return;
    await get().deleteMessageOptimistic(id);
  },
}));
