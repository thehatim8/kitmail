import React, { useMemo, useRef } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Flag, Mail, MailOpen, Paperclip, Search, Trash2, X } from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import type { MessageSummary, ThreadGroup } from "../types";
import { formatListTimestamp, stripReplyPrefix } from "../utils/outlookFormat";
import { getAvatarColor, getInitials } from "../utils/avatar";

export function groupMessagesIntoThreads(
  messages: MessageSummary[],
  enabled: boolean
): ThreadGroup[] {
  if (!enabled) {
    return messages.map((m) => ({
      key: m.id,
      latest: m,
      messages: [m],
      unreadCount: m.isRead ? 0 : 1,
      hasAttachments: m.hasAttachments,
      isFlagged: m.isFlagged,
    }));
  }

  // Build union-find or subject/message-id lookup
  const idToKey = new Map<string, string>();
  const groups = new Map<string, MessageSummary[]>();

  for (const m of messages) {
    const normSubj = stripReplyPrefix(m.subject || "").toLowerCase().trim();
    const refs = [
      m.messageIdHeader,
      m.inReplyTo,
      ...(m.referencesHeader ? m.referencesHeader.split(/\s+/) : []),
    ]
      .map((s) => s?.trim())
      .filter(Boolean) as string[];

    let key: string | undefined;
    for (const r of refs) {
      if (idToKey.has(r)) {
        key = idToKey.get(r);
        break;
      }
    }
    if (!key && normSubj) {
      const subjKey = `subj:${normSubj}`;
      if (groups.has(subjKey)) {
        key = subjKey;
      } else {
        key = subjKey;
      }
    }
    if (!key) {
      key = `msg:${m.id}`;
    }

    for (const r of refs) {
      idToKey.set(r, key);
    }
    const list = groups.get(key) || [];
    list.push(m);
    groups.set(key, list);
  }

  const out: ThreadGroup[] = [];
  for (const [key, list] of groups.entries()) {
    list.sort((a, b) => a.dateTs - b.dateTs);
    const latest = list[list.length - 1];
    out.push({
      key,
      latest,
      messages: list,
      unreadCount: list.filter((m) => !m.isRead).length,
      hasAttachments: list.some((m) => m.hasAttachments),
      isFlagged: list.some((m) => m.isFlagged),
    });
  }

  out.sort((a, b) => b.latest.dateTs - a.latest.dateTs);
  return out;
}

interface MessageListProps {
  width: number;
}

export const MessageList: React.FC<MessageListProps> = ({ width }) => {
  const {
    messages,
    selectedMessageId,
    selectMessage,
    unreadOnly,
    setUnreadOnly,
    searchQuery,
    setSearchQuery,
    selectedFolderId,
    foldersByAccount,
    selectedAccountId,
    settings,
    toggleRead,
    toggleFlag,
  } = useMailStore();

  const parentRef = useRef<HTMLDivElement>(null);

  const threads = useMemo(
    () => groupMessagesIntoThreads(messages, settings.conversationThreading !== false),
    [messages, settings.conversationThreading]
  );

  const virtualizer = useVirtualizer({
    count: threads.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 78,
    overscan: 8,
  });

  const activeFolder = selectedAccountId
    ? (foldersByAccount[selectedAccountId] || []).find((f) => f.id === selectedFolderId)
    : undefined;

  const handleQuickDelete = async (e: React.MouseEvent, msgId: string) => {
    e.stopPropagation();
    const { api } = await import("../api/tauri");
    await api.deleteMessage(msgId);
    await useMailStore.getState().refreshAccountsAndFolders();
  };

  return (
    <section
      style={{ width: `${width}px` }}
      className="shrink-0 h-full flex flex-col border-r border-[var(--ol-border)] bg-[var(--ol-list)]"
    >
      {/* Header & Search */}
      <div className="px-3 pt-3 pb-2.5 border-b border-[var(--ol-border)] space-y-2">
        <div className="flex items-center justify-between">
          <h2 className="text-[14.5px] font-semibold text-[var(--ol-text)] truncate">
            {activeFolder ? activeFolder.displayName : "Messages"}
          </h2>
          <div className="flex items-center rounded-[4px] border border-[var(--ol-border)] overflow-hidden text-[11.5px]">
            <button
              onClick={() => setUnreadOnly(false)}
              className={`px-2 py-0.5 cursor-pointer ${
                !unreadOnly
                  ? "bg-[var(--ol-selected)] text-[var(--ol-accent)] font-semibold"
                  : "text-[var(--ol-muted)] hover:bg-[var(--ol-hover)]"
              }`}
            >
              All
            </button>
            <button
              onClick={() => setUnreadOnly(true)}
              className={`px-2 py-0.5 cursor-pointer border-l border-[var(--ol-border)] ${
                unreadOnly
                  ? "bg-[var(--ol-selected)] text-[var(--ol-accent)] font-semibold"
                  : "text-[var(--ol-muted)] hover:bg-[var(--ol-hover)]"
              }`}
            >
              Unread
            </button>
          </div>
        </div>

        <div className="relative flex items-center">
          <Search className="w-3.5 h-3.5 text-[var(--ol-muted)] absolute left-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search mail..."
            className="w-full h-7 pl-8 pr-7 text-[12px] rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)] placeholder:text-[var(--ol-muted)] focus:outline-none focus:border-[var(--ol-accent)]"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-2 text-[var(--ol-muted)] hover:text-[var(--ol-text)] cursor-pointer"
              title="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Virtualized Message / Thread Rows */}
      <div ref={parentRef} className="flex-1 overflow-y-auto relative">
        {threads.length === 0 ? (
          <div className="h-full flex items-center justify-center px-6 text-center text-[12.5px] text-[var(--ol-muted)]">
            {searchQuery
              ? "No messages match your search."
              : unreadOnly
              ? "No unread messages in this folder."
              : "This folder is empty."}
          </div>
        ) : (
          <div
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: "100%",
              position: "relative",
            }}
          >
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const thread = threads[virtualRow.index];
              const msg = thread.latest;
              const isSelected = thread.messages.some((m) => m.id === selectedMessageId);
              const isUnread = thread.unreadCount > 0;
              const sender = msg.fromName || msg.fromEmail || "(Unknown)";
              const initials = getInitials(msg.fromName, msg.fromEmail);
              const avatarBg = getAvatarColor(msg.fromEmail || sender);

              return (
                <div
                  key={thread.key}
                  onClick={() => selectMessage(msg.id)}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                  className={`group px-3 py-2.5 border-b border-[var(--ol-border)] cursor-pointer flex items-start gap-2.5 transition-colors border-l-[3px] relative ${
                    isSelected
                      ? "bg-[var(--ol-selected)] border-l-[var(--ol-accent-bar)]"
                      : isUnread
                      ? "border-l-[var(--ol-accent-bar)] hover:bg-[var(--ol-hover)]"
                      : "border-l-transparent hover:bg-[var(--ol-hover)]"
                  }`}
                >
                  {/* 30px Circular Initials Avatar */}
                  <div
                    style={{ backgroundColor: avatarBg }}
                    className="w-[30px] h-[30px] mt-0.5 rounded-full shrink-0 flex items-center justify-center text-white text-[11px] font-semibold select-none"
                  >
                    {initials}
                  </div>

                  {/* Content */}
                  <div className="flex-1 min-w-0 flex flex-col gap-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className={`text-[13px] truncate ${
                          isUnread
                            ? "font-bold text-[var(--ol-text)]"
                            : "font-medium text-[var(--ol-text)]"
                        }`}
                      >
                        {sender}
                      </span>

                      <div className="flex items-center gap-1 shrink-0 group-hover:hidden">
                        {thread.isFlagged && (
                          <Flag className="w-3 h-3 text-red-500 fill-red-500" />
                        )}
                        {thread.hasAttachments && (
                          <Paperclip className="w-3 h-3 text-[var(--ol-muted)]" />
                        )}
                        <span
                          className={`text-[11px] tabular-nums ${
                            isUnread
                              ? "font-semibold text-[var(--ol-accent)]"
                              : "text-[var(--ol-muted)]"
                          }`}
                        >
                          {formatListTimestamp(msg.dateTs)}
                        </span>
                      </div>

                      {/* Subtle Hover Quick Actions */}
                      <div className="hidden group-hover:flex items-center gap-0.5 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleRead(msg.id, !msg.isRead);
                          }}
                          className="p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 text-[var(--ol-muted)] hover:text-[var(--ol-text)] cursor-pointer"
                          title={msg.isRead ? "Mark Unread" : "Mark Read"}
                        >
                          {msg.isRead ? (
                            <Mail className="w-3.5 h-3.5" />
                          ) : (
                            <MailOpen className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleFlag(msg.id, !msg.isFlagged);
                          }}
                          className={`p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer ${
                            msg.isFlagged
                              ? "text-red-500"
                              : "text-[var(--ol-muted)] hover:text-[var(--ol-text)]"
                          }`}
                          title={msg.isFlagged ? "Unflag" : "Flag"}
                        >
                          <Flag className={`w-3.5 h-3.5 ${msg.isFlagged ? "fill-red-500" : ""}`} />
                        </button>
                        <button
                          type="button"
                          onClick={(e) => handleQuickDelete(e, msg.id)}
                          className="p-1 rounded hover:bg-red-500/15 text-[var(--ol-muted)] hover:text-red-500 cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className={`text-[12.5px] truncate flex-1 ${
                          isUnread
                            ? "font-semibold text-[var(--ol-accent)]"
                            : "font-normal text-[var(--ol-text)]"
                        }`}
                      >
                        {msg.subject || "(No Subject)"}
                      </span>
                      {thread.messages.length > 1 && (
                        <span className="px-1.5 py-[1px] rounded-full bg-[var(--ol-border)] text-[var(--ol-text)] text-[10.5px] font-semibold tabular-nums shrink-0">
                          {thread.messages.length}
                        </span>
                      )}
                    </div>

                    <div className="text-[12px] text-[var(--ol-muted)] truncate leading-snug">
                      {msg.snippet || "No preview available"}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
};
