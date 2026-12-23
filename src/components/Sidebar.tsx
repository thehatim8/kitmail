import React, { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Folder as FolderIcon,
  Inbox,
  Send,
  FileText,
  Trash2,
  ShieldAlert,
  Archive,
  RefreshCw,
  SquarePen,
  Settings,
  UserPlus,
  Pencil,
  AlertCircle,
  Monitor,
  Sun,
  Moon,
} from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import type { Folder } from "../types";
import { deduplicateFolders } from "../utils/folders";

function renderFolderIcon(role: string) {
  const cls = "w-3.5 h-3.5 shrink-0";
  switch (role) {
    case "inbox":
      return <Inbox className={cls} />;
    case "sent":
      return <Send className={cls} />;
    case "drafts":
      return <FileText className={cls} />;
    case "trash":
      return <Trash2 className={cls} />;
    case "junk":
      return <ShieldAlert className={cls} />;
    case "archive":
      return <Archive className={cls} />;
    default:
      return <FolderIcon className={cls} />;
  }
}

interface SidebarProps {
  width: number;
}

export const Sidebar: React.FC<SidebarProps> = ({ width }) => {
  const {
    accounts,
    foldersByAccount,
    selectedFolderId,
    selectFolder,
    openNewComposer,
    syncAll,
    isSyncing,
    openAddAccount,
    openEditAccount,
    openSettings,
    settings,
    cycleTheme,
  } = useMailStore();

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [moreOpen, setMoreOpen] = useState<Record<string, boolean>>({});

  const toggleAccount = (id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleMore = (id: string) => {
    setMoreOpen((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const renderFolderRow = (accId: string, folder: Folder, labelOverride?: string, indent = "pl-6") => {
    const active = folder.id === selectedFolderId;
    return (
      <button
        key={folder.id}
        onClick={() => selectFolder(accId, folder.id)}
        className={`w-full flex items-center gap-2 ${indent} pr-2.5 py-[5px] text-[12.5px] text-left cursor-pointer transition-colors border-l-[3px] ${
          active
            ? "bg-[var(--ol-selected)] text-[var(--ol-accent)] font-semibold border-l-[var(--ol-accent-bar)]"
            : "text-[var(--ol-text)] hover:bg-[var(--ol-hover)] border-l-transparent"
        }`}
        title={folder.remoteName}
      >
        {renderFolderIcon(folder.role)}
        <span className="flex-1 truncate">{labelOverride || folder.displayName}</span>
        {folder.unreadCount > 0 && (
          <span className="text-[11px] font-bold tabular-nums text-[var(--ol-accent)]">
            {folder.unreadCount}
          </span>
        )}
      </button>
    );
  };

  const themeTitle =
    settings.theme === "system"
      ? "Theme: System (Auto)"
      : settings.theme === "dark"
      ? "Theme: Dark"
      : "Theme: Light";

  return (
    <aside
      style={{ width: `${width}px` }}
      className="shrink-0 h-full flex flex-col border-r border-[var(--ol-border)] bg-[var(--ol-sidebar)] select-none"
    >
      {/* Top Action Bar */}
      <div className="p-2.5 flex items-center gap-1.5 border-b border-[var(--ol-border)]">
        <button
          onClick={() => openNewComposer()}
          className="flex-1 flex items-center justify-center gap-1.5 h-8 px-3 rounded-[4px] bg-[#0f6cbd] hover:bg-[#115ea3] text-white text-[12.5px] font-semibold cursor-pointer transition-colors"
          title="New Mail (Ctrl+N)"
        >
          <SquarePen className="w-3.5 h-3.5" />
          New Mail
        </button>
        <button
          onClick={() => syncAll()}
          disabled={isSyncing}
          className="h-8 w-8 flex items-center justify-center rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-card)] hover:bg-[var(--ol-hover)] text-[var(--ol-text)] cursor-pointer disabled:opacity-50"
          title="Send/Receive All (F5)"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? "animate-spin" : ""}`} />
        </button>
      </div>

      {/* Account & Deduplicated Folder Tree */}
      <div className="flex-1 overflow-y-auto py-2">
        {accounts.length === 0 ? (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--ol-muted)]">
            <p className="mb-3">No email accounts configured yet.</p>
            <button
              onClick={openAddAccount}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] border border-[var(--ol-accent)] text-[var(--ol-accent)] hover:bg-[var(--ol-selected)] font-medium cursor-pointer"
            >
              <UserPlus className="w-3.5 h-3.5" />
              Add Account
            </button>
          </div>
        ) : (
          accounts.map((acc) => {
            const rawFolders: Folder[] = foldersByAccount[acc.id] || [];
            const { primary, moreFolders } = deduplicateFolders(rawFolders);
            const isCollapsed = !!collapsed[acc.id];
            const isMoreOpen = !!moreOpen[acc.id];

            return (
              <div key={acc.id} className="mb-3">
                <div className="group flex items-center gap-1 px-2 py-1 hover:bg-[var(--ol-hover)]">
                  <button
                    onClick={() => toggleAccount(acc.id)}
                    className="p-0.5 text-[var(--ol-muted)] cursor-pointer"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                  <button
                    onClick={() => toggleAccount(acc.id)}
                    className="flex-1 text-left truncate text-[12.5px] font-semibold text-[var(--ol-text)] cursor-pointer"
                    title={`${acc.displayName} <${acc.email}> (${acc.protocol})`}
                  >
                    {acc.displayName || acc.email}
                  </button>
                  {acc.syncError && (
                    <span title={acc.syncError} className="text-red-500">
                      <AlertCircle className="w-3.5 h-3.5" />
                    </span>
                  )}
                  <button
                    onClick={() => openEditAccount(acc)}
                    className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 text-[var(--ol-muted)] cursor-pointer"
                    title="Account Settings"
                  >
                    <Pencil className="w-3 h-3" />
                  </button>
                </div>

                {!isCollapsed && (
                  <div className="mt-0.5 space-y-0.5">
                    {primary.map((folder) => renderFolderRow(acc.id, folder))}

                    {moreFolders.length > 0 && (
                      <div className="pt-1">
                        <button
                          onClick={() => toggleMore(acc.id)}
                          className="w-full flex items-center gap-1.5 pl-6 pr-2.5 py-1 text-[11.5px] font-medium text-[var(--ol-muted)] hover:text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
                        >
                          {isMoreOpen ? (
                            <ChevronDown className="w-3 h-3" />
                          ) : (
                            <ChevronRight className="w-3 h-3" />
                          )}
                          More Folders
                        </button>
                        {isMoreOpen && (
                          <div className="space-y-0.5">
                            {moreFolders.map((folder) =>
                              renderFolderRow(acc.id, folder, folder.remoteName, "pl-9")
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Footer Actions */}
      <div className="border-t border-[var(--ol-border)] p-1.5 flex items-center justify-between gap-1">
        <button
          onClick={openAddAccount}
          className="flex-1 flex items-center justify-center gap-1.5 py-1.5 px-2 rounded-[4px] text-[12px] text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer truncate"
          title="Add Email Account"
        >
          <UserPlus className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">Add Account</span>
        </button>
        <button
          onClick={() => cycleTheme()}
          className="p-1.5 rounded-[4px] text-[var(--ol-muted)] hover:text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
          title={`${themeTitle} — click to switch`}
        >
          {settings.theme === "system" ? (
            <Monitor className="w-4 h-4" />
          ) : settings.theme === "dark" ? (
            <Moon className="w-4 h-4" />
          ) : (
            <Sun className="w-4 h-4" />
          )}
        </button>
        <button
          onClick={openSettings}
          className="p-1.5 rounded-[4px] text-[var(--ol-muted)] hover:text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
          title="Settings & Signatures"
        >
          <Settings className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
};
