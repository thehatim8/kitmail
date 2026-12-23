import React, { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { CheckCircle2, RotateCcw, Send, X, AlertTriangle } from "lucide-react";
import { Sidebar } from "./components/Sidebar";
import { MessageList } from "./components/MessageList";
import { ReadingPane } from "./components/ReadingPane";
import { ComposerModal } from "./components/ComposerModal";
import { AccountModal } from "./components/AccountModal";
import { SettingsModal } from "./components/SettingsModal";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { useMailStore } from "./store/useMailStore";

const SIDEBAR_KEY = "kitmail.sidebarWidth";
const LIST_KEY = "kitmail.listWidth";

export const App: React.FC = () => {
  const {
    bootstrap,
    settings,
    statusText,
    isSyncing,
    accounts,
    syncAll,
    openNewComposer,
    openReplyComposer,
    deleteSelected,
    composer,
    composerDetached,
    accountModalOpen,
    settingsModalOpen,
    sendToasts,
    undoSend,
    retrySend,
    dismissToast,
    reopenDraftFromToast,
    handleSendSuccessEvent,
    handleSendFailedEvent,
    quietRefreshAfterSync,
  } = useMailStore();

  const [sidebarWidth, setSidebarWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(SIDEBAR_KEY));
    return saved >= 180 && saved <= 380 ? saved : 230;
  });
  const [listWidth, setListWidth] = useState<number>(() => {
    const saved = Number(localStorage.getItem(LIST_KEY));
    return saved >= 260 && saved <= 540 ? saved : 340;
  });

  const dragRef = useRef<{ target: "sidebar" | "list"; startX: number; startW: number } | null>(
    null
  );
  const lastFocusSyncRef = useRef<number>(0);

  // Instant startup from SQLite cache
  useEffect(() => {
    bootstrap();
  }, [bootstrap]);

  // Subscribe to real-time backend Tauri events
  useEffect(() => {
    const unlisteners: Array<() => void> = [];
    let active = true;

    const bind = async () => {
      const u1 = await listen<{ accountId: string; folderId: string | null; newCount: number }>(
        "mail:synced",
        (ev) => {
          quietRefreshAfterSync(ev.payload.newCount);
        }
      );
      const u2 = await listen<{ outboxId: string; accountId: string; messageId: string }>(
        "mail:send-success",
        (ev) => {
          handleSendSuccessEvent(ev.payload.outboxId);
        }
      );
      const u3 = await listen<{ outboxId: string; accountId: string; error: string }>(
        "mail:send-failed",
        (ev) => {
          handleSendFailedEvent(ev.payload.outboxId, ev.payload.error);
        }
      );
      const u4 = await listen<{ messageId: string; action: string; error: string }>(
        "mail:action-failed",
        (ev) => {
          useMailStore.getState().setStatus(`Sync ${ev.payload.action} failed: ${ev.payload.error}`);
          useMailStore.getState().refreshAccountsAndFolders();
        }
      );
      if (active) {
        unlisteners.push(u1, u2, u3, u4);
      } else {
        u1();
        u2();
        u3();
        u4();
      }
    };
    bind().catch(() => {});

    return () => {
      active = false;
      unlisteners.forEach((fn) => fn());
    };
  }, [quietRefreshAfterSync, handleSendSuccessEvent, handleSendFailedEvent]);

  // Quiet background sync when window regains focus (debounced max once per 15s)
  useEffect(() => {
    const onFocus = () => {
      if (accounts.length === 0) return;
      const now = Date.now();
      if (now - lastFocusSyncRef.current < 15000) return;
      lastFocusSyncRef.current = now;
      syncAll();
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [accounts.length, syncAll]);

  // Live Auto System / Light / Dark theme synchronization
  useEffect(() => {
    const root = document.documentElement;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const isDark =
        settings.theme === "dark" ||
        (settings.theme === "system" && mq.matches);
      root.classList.toggle("dark", isDark);
    };
    apply();
    if (settings.theme === "system") {
      mq.addEventListener("change", apply);
      return () => mq.removeEventListener("change", apply);
    }
  }, [settings.theme]);

  // Draggable resize handles between panes
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current) return;
      const dx = e.clientX - dragRef.current.startX;
      if (dragRef.current.target === "sidebar") {
        const next = Math.min(380, Math.max(180, dragRef.current.startW + dx));
        setSidebarWidth(next);
        localStorage.setItem(SIDEBAR_KEY, String(next));
      } else {
        const next = Math.min(540, Math.max(260, dragRef.current.startW + dx));
        setListWidth(next);
        localStorage.setItem(LIST_KEY, String(next));
      }
    };
    const onUp = () => {
      dragRef.current = null;
      document.body.style.cursor = "";
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  // Classic Outlook keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((composer && composerDetached) || accountModalOpen || settingsModalOpen) return;
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (e.key === "F5") {
        e.preventDefault();
        syncAll();
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        const key = e.key.toLowerCase();
        if (key === "n") {
          e.preventDefault();
          openNewComposer();
        } else if (key === "r" && e.shiftKey) {
          e.preventDefault();
          openReplyComposer("replyAll");
        } else if (key === "r") {
          e.preventDefault();
          openReplyComposer("reply");
        } else if (key === "f") {
          if (!isTyping) {
            e.preventDefault();
            openReplyComposer("forward");
          }
        }
      } else if (e.key === "Delete" && !isTyping) {
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    composer,
    composerDetached,
    accountModalOpen,
    settingsModalOpen,
    syncAll,
    openNewComposer,
    openReplyComposer,
    deleteSelected,
  ]);

  const startResize = (target: "sidebar" | "list", e: React.MouseEvent) => {
    e.preventDefault();
    dragRef.current = {
      target,
      startX: e.clientX,
      startW: target === "sidebar" ? sidebarWidth : listWidth,
    };
    document.body.style.cursor = "col-resize";
  };

  return (
    <ErrorBoundary scope="KitMail">
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--ol-bg)] text-[var(--ol-text)]">
      {/* Resizable 3-Pane Outlook Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        <Sidebar width={sidebarWidth} />
        <div
          onMouseDown={(e) => startResize("sidebar", e)}
          className="w-[3px] -ml-[1px] shrink-0 cursor-col-resize hover:bg-[var(--ol-accent)]/50 active:bg-[var(--ol-accent)] transition-colors z-10"
          title="Drag to resize sidebar"
        />
        <MessageList width={listWidth} />
        <div
          onMouseDown={(e) => startResize("list", e)}
          className="w-[3px] -ml-[1px] shrink-0 cursor-col-resize hover:bg-[var(--ol-accent)]/50 active:bg-[var(--ol-accent)] transition-colors z-10"
          title="Drag to resize message list"
        />
        <ErrorBoundary scope="Reading Pane">
          <ReadingPane />
        </ErrorBoundary>
      </div>

      {/* Bottom-Left Optimistic Send / Undo / Error Toasts */}
      {sendToasts.length > 0 && (
        <div className="fixed bottom-8 left-4 z-50 flex flex-col gap-2 max-w-[340px]">
          {sendToasts.map((t) => (
            <div
              key={t.outboxId}
              className={`px-3.5 py-2.5 rounded-lg border shadow-xl flex items-center gap-2.5 text-[12.5px] ${
                t.status === "failed"
                  ? "bg-red-950/95 border-red-700 text-red-100"
                  : "bg-[var(--ol-card)] border-[var(--ol-border)] text-[var(--ol-text)]"
              }`}
            >
              {t.status === "sending" && <Send className="w-3.5 h-3.5 text-[var(--ol-accent)] shrink-0" />}
              {t.status === "sent" && <CheckCircle2 className="w-3.5 h-3.5 text-green-500 shrink-0" />}
              {t.status === "failed" && <AlertTriangle className="w-3.5 h-3.5 text-red-400 shrink-0" />}

              <div className="flex-1 min-w-0">
                <div className="font-semibold truncate">
                  {t.status === "sending"
                    ? "Sending..."
                    : t.status === "sent"
                    ? "Sent"
                    : "Send failed"}
                </div>
                {t.status === "failed" && t.error && (
                  <div className="text-[11px] opacity-80 truncate">{t.error}</div>
                )}
              </div>

              {t.status === "sending" && t.canUndo && (
                <button
                  onClick={() => undoSend(t.outboxId)}
                  className="px-2 py-0.5 rounded text-[11.5px] font-semibold text-[var(--ol-accent)] hover:bg-[var(--ol-selected)] cursor-pointer shrink-0"
                >
                  Undo
                </button>
              )}

              {t.status === "failed" && (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    onClick={() => retrySend(t.outboxId)}
                    className="px-2 py-0.5 rounded bg-red-600 hover:bg-red-500 text-white text-[11px] font-semibold cursor-pointer"
                  >
                    Retry
                  </button>
                  <button
                    onClick={() => reopenDraftFromToast(t.outboxId)}
                    className="p-1 rounded hover:bg-white/10 cursor-pointer"
                    title="Reopen draft"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <button
                onClick={() => dismissToast(t.outboxId)}
                className="p-0.5 rounded opacity-60 hover:opacity-100 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Compact Status Bar */}
      <footer className="h-[22px] shrink-0 px-3 border-t border-[var(--ol-border)] bg-[var(--ol-sidebar)] flex items-center justify-between text-[11px] text-[var(--ol-muted)] select-none">
        <span>{isSyncing ? "Syncing..." : statusText || "Ready"}</span>
        <span>
          {accounts.length} account{accounts.length === 1 ? "" : "s"} connected
        </span>
      </footer>

      {/* Modals (ComposerModal only renders when detached via Pop-out) */}
      <ComposerModal />
      <AccountModal />
      <SettingsModal />
    </div>
    </ErrorBoundary>
  );
};

export default App;
