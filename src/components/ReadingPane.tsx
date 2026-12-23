import React, { useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { openPath, openUrl } from "@tauri-apps/plugin-opener";
import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Download,
  Flag,
  FolderInput,
  Forward,
  ImageOff,
  Mail,
  MailOpen,
  Moon,
  MoreHorizontal,
  Paperclip,
  Reply,
  ReplyAll,
  Sun,
  Trash2,
} from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import { api } from "../api/tauri";
import type { MessageDetail } from "../types";
import {
  escapeHtml,
  formatFileSize,
  formatOutlookDateTime,
  stripReplyPrefix,
} from "../utils/outlookFormat";
import { getAvatarColor, getInitials } from "../utils/avatar";
import { ComposerCard } from "./ComposerModal";
import {
  adaptHtmlForDarkMode,
  hideTrackingPixelsAndBlockRemoteImages,
} from "../utils/adaptDarkEmailHtml";
import { splitQuotedEmail } from "../utils/splitQuotedEmail";

function formatCompactOutlookTimestamp(unixTs: number): string {
  if (!unixTs) return "";
  const d = new Date(unixTs * 1000);
  const weekday = d.toLocaleDateString(undefined, { weekday: "short" });
  const date = `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
  const time = d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return `${weekday} ${date} ${time}`;
}

function formatRecipientLine(raw: string, ownEmailLower: string): string {
  if (!raw || !raw.trim()) return "—";
  const entries = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  const formatted = entries.map((entry) => {
    const match = entry.match(/^(.*?)<([^>]+)>$/);
    const namePart = match ? match[1].trim().replace(/^["']|["']$/g, "") : "";
    const emailPart = (match ? match[2] : entry).trim();
    if (ownEmailLower && emailPart.toLowerCase() === ownEmailLower) {
      return "You";
    }
    if (namePart && namePart.toLowerCase() !== emailPart.toLowerCase()) {
      return namePart;
    }
    return emailPart;
  });

  // Deduplicate "You" if repeated
  return Array.from(new Set(formatted)).join("; ");
}

/**
 * Ensures adjacent inline tags inside signatures (e.g. `<b>Support</b><a>314-786-3309</a>`
 * or `<span>Website</span><a>www.6storage.com</a>`) never visually jam together if whitespace
 * was stripped by an upstream mail client. Preserves all `&nbsp;` characters intact.
 */
function preserveInlineSignatureSpacing(html: string): string {
  // Insert a single space between closing inline label tags and immediately adjacent <a>/<span>/<b> when touching a word/digit
  return html.replace(
    /([A-Za-z:])(<\/(?:span|b|strong|font)>)(<(?:a|span)\b)/gi,
    "$1$2 $3"
  );
}

interface AutoHeightIframeProps {
  html: string;
  darkAdapted: boolean;
  allowRemoteImages: boolean;
  onHoverUrl?: (url: string | null) => void;
}

const SAFE_URL_PROTOCOLS = new Set(["https:", "http:", "mailto:"]);

function looksLikeSuspiciousLink(anchorText: string, href: string): string | null {
  try {
    const parsed = new URL(href);
    const host = parsed.hostname.toLowerCase();
    if (host.includes("xn--")) {
      return `This link uses an internationalized Punycode domain (${host}), which can disguise phishing sites.`;
    }
    const textDomainMatch = anchorText.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i);
    if (textDomainMatch) {
      const visibleHost = textDomainMatch[1].toLowerCase();
      if (
        visibleHost.includes(".") &&
        !host.endsWith(visibleHost) &&
        !visibleHost.endsWith(host)
      ) {
        return `The visible text mentions "${visibleHost}", but the link actually goes to "${host}".`;
      }
    }
  } catch {
    // mailto: or non-http
  }
  return null;
}

const AutoHeightEmailFrame: React.FC<AutoHeightIframeProps> = ({
  html,
  darkAdapted,
  allowRemoteImages,
  onHoverUrl,
}) => {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [height, setHeight] = useState(120);

  const srcDoc = useMemo(() => {
    const spacedHtml = preserveInlineSignatureSpacing(html);
    let clean = DOMPurify.sanitize(spacedHtml, {
      USE_PROFILES: { html: true },
      FORBID_TAGS: [
        "script",
        "iframe",
        "object",
        "embed",
        "applet",
        "form",
        "input",
        "button",
        "base",
        "meta",
      ],
      FORBID_ATTR: [
        "onerror",
        "onload",
        "onclick",
        "onmouseover",
        "onfocus",
        "onblur",
        "onanimationstart",
      ],
      ALLOWED_URI_REGEXP:
        /^(?:(?:https?|mailto|tel|cid):|data:image\/(?:png|jpeg|jpg|gif|webp);base64,|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i,
      ADD_ATTR: [
        "bgcolor",
        "color",
        "width",
        "height",
        "valign",
        "align",
        "cellpadding",
        "cellspacing",
        "border",
      ],
    });

    clean = hideTrackingPixelsAndBlockRemoteImages(clean, allowRemoteImages);

    if (darkAdapted) {
      clean = adaptHtmlForDarkMode(clean);
    }

    const fg = darkAdapted ? "#f3f3f3" : "#1a1a1a";
    const linkColor = darkAdapted ? "#7cb4f5" : "#0563c1";
    const cspMeta = allowRemoteImages
      ? "default-src 'none'; img-src data: cid: https:; style-src 'unsafe-inline'; font-src 'self' data:; script-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';"
      : "default-src 'none'; img-src data: cid:; style-src 'unsafe-inline'; font-src 'self' data:; script-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none';";

    // Zero-script sandbox + strict iframe CSP; never forces table width or crushes fixed-width images
    return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${cspMeta}"><style>
      html, body {
        margin: 0;
        padding: 4px 2px 10px 2px;
        background: transparent !important;
        color: ${fg} !important;
        font-family: Calibri, Aptos, 'Segoe UI', Arial, sans-serif;
        font-size: 11pt;
        line-height: 1.45;
        overflow: hidden;
        word-wrap: break-word;
      }
      a { color: ${linkColor}; }
      table { border-collapse: collapse; }
      img { vertical-align: middle; }
      img:not([width]) { max-width: 100%; height: auto; }
    </style></head><body>${clean}</body></html>`;
  }, [html, darkAdapted, allowRemoteImages]);

  const attachLinkGuardsAndResize = () => {
    const iframe = iframeRef.current;
    if (!iframe) return;
    try {
      const doc = iframe.contentDocument;
      if (!doc) return;
      const h = Math.max(
        doc.body?.scrollHeight || 0,
        doc.documentElement?.scrollHeight || 0,
        56
      );
      setHeight(h + 8);

      // Intercept link clicks safely (allow only https:, http:, mailto:)
      doc.querySelectorAll("a").forEach((anchor) => {
        if (anchor.dataset.kitmailGuarded === "1") return;
        anchor.dataset.kitmailGuarded = "1";

        anchor.addEventListener("mouseenter", () => {
          onHoverUrl?.(anchor.getAttribute("href") || null);
        });
        anchor.addEventListener("mouseleave", () => {
          onHoverUrl?.(null);
        });
        anchor.addEventListener("click", (ev) => {
          ev.preventDefault();
          const href = (anchor.getAttribute("href") || "").trim();
          if (!href) return;

          let parsed: URL;
          try {
            parsed = new URL(href);
          } catch {
            return;
          }
          if (!SAFE_URL_PROTOCOLS.has(parsed.protocol)) {
            window.alert(`Blocked unsafe link protocol: ${parsed.protocol}`);
            return;
          }
          const warning = looksLikeSuspiciousLink(anchor.textContent || "", href);
          if (warning) {
            const ok = window.confirm(
              `Security Warning\n\n${warning}\n\nDestination:\n${href}\n\nDo you still want to open this link?`
            );
            if (!ok) return;
          }
          openUrl(href).catch(() => {});
        });
      });
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    const t = window.setTimeout(attachLinkGuardsAndResize, 80);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [srcDoc]);

  return (
    <iframe
      ref={iframeRef}
      title="Email Body"
      sandbox="allow-popups allow-same-origin"
      srcDoc={srcDoc}
      onLoad={() => {
        attachLinkGuardsAndResize();
        window.setTimeout(attachLinkGuardsAndResize, 250);
      }}
      style={{ height: `${height}px` }}
      className="w-full border-0 overflow-hidden bg-transparent block"
    />
  );
};

interface MessageCardProps {
  detail: MessageDetail;
  ownEmailLower: string;
  ownDisplayName: string;
  isExpanded: boolean;
  isSelected: boolean;
  onToggleExpand: () => void;
  globalDark: boolean;
  onHoverUrl: (url: string | null) => void;
}

const ThreadMessageCard: React.FC<MessageCardProps> = ({
  detail,
  ownEmailLower,
  ownDisplayName,
  isExpanded,
  isSelected,
  onToggleExpand,
  globalDark,
  onHoverUrl,
}) => {
  const {
    openReplyComposer,
    deleteSelected,
    toggleRead,
    toggleFlag,
    foldersByAccount,
    moveSelectedToFolder,
    setStatus,
    trustedImageRules,
    autoLoadRemoteImages,
    allowImagesSender,
    allowImagesDomain,
  } = useMailStore();

  const [loadOnce, setLoadOnce] = useState(false);
  const [bodyThemeOverride, setBodyThemeOverride] = useState<"light" | "dark" | null>(
    null
  );
  const [showQuote, setShowQuote] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);

  const senderEmailLower = (detail.fromEmail || "").trim().toLowerCase();
  const isMe = !!ownEmailLower && senderEmailLower === ownEmailLower;
  const senderDomain = senderEmailLower.includes("@")
    ? `@${senderEmailLower.split("@").pop()}`
    : "";

  const isTrustedSender = useMemo(() => {
    if (autoLoadRemoteImages || isMe) return true;
    return trustedImageRules.some(
      (r) =>
        (r.kind === "sender" && r.pattern === senderEmailLower) ||
        (r.kind === "domain" && senderDomain && r.pattern === senderDomain)
    );
  }, [autoLoadRemoteImages, isMe, trustedImageRules, senderEmailLower, senderDomain]);

  const allowRemoteImages = loadOnce || isTrustedSender;
  const effectiveDark =
    bodyThemeOverride !== null ? bodyThemeOverride === "dark" : globalDark;

  const displaySender = isMe
    ? "You"
    : detail.fromName || detail.fromEmail || "(Unknown)";
  const expandedSender = isMe
    ? ownDisplayName
      ? `${ownDisplayName} (You)`
      : "You"
    : detail.fromName || detail.fromEmail || "(Unknown)";

  const avatarSeed = isMe ? ownEmailLower : detail.fromEmail || displaySender;
  const initials = isMe
    ? getInitials(ownDisplayName, ownEmailLower)
    : getInitials(detail.fromName, detail.fromEmail);
  const avatarBg = getAvatarColor(avatarSeed);

  const rawBody = detail.bodyHtml
    ? detail.bodyHtml
    : `<pre style="font-family:Calibri,Aptos,'Segoe UI',Arial,sans-serif;font-size:11pt;white-space:pre-wrap;margin:0;">${escapeHtml(
        detail.bodyText || detail.snippet || ""
      )}</pre>`;

  const hasRemoteImages = /<img[^>]+src=["']https?:\/\//i.test(rawBody);
  const { mainHtml, quotedHtml } = useMemo(() => splitQuotedEmail(rawBody), [rawBody]);

  const fileAttachments = detail.attachments.filter((a) => !a.isInline);
  const folders = foldersByAccount[detail.accountId] || [];

  const handleOpenAttachment = async (att: MessageDetail["attachments"][number]) => {
    if (att.isDangerous) {
      window.alert(
        `"${att.filename}" has a potentially dangerous executable or script file type and cannot be opened directly.\n\nUse Save As only if you fully trust the sender.`
      );
      return;
    }
    try {
      await api.openAttachmentSafe(att.localPath);
      await openPath(att.localPath);
    } catch (err) {
      setStatus(`Failed to open attachment: ${err}`);
    }
  };

  const handleSaveAttachment = async (att: MessageDetail["attachments"][number]) => {
    if (att.isDangerous) {
      const ok = window.confirm(
        `Security Warning\n\n"${att.filename}" is an executable or script file that could harm your computer.\n\nSave it anyway?`
      );
      if (!ok) return;
    }
    try {
      const dest = await save({ defaultPath: att.filename });
      if (dest) {
        await api.saveAttachmentAs(att.localPath, dest);
        setStatus(`Saved "${att.filename}"`);
      }
    } catch (err) {
      setStatus(`Failed to save attachment: ${err}`);
    }
  };

  const handleHeaderClick = () => {
    // Allow dragging/selecting text inside the header without collapsing the card
    if (window.getSelection()?.toString().trim()) return;
    onToggleExpand();
  };

  if (!isExpanded) {
    const preview = (detail.snippet || detail.bodyText || "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 140);
    return (
      <button
        type="button"
        onClick={onToggleExpand}
        className={`w-full px-4 py-2.5 rounded-lg border bg-[var(--ol-card)] hover:bg-[var(--ol-hover)] shadow-sm flex items-center gap-3 text-left cursor-pointer transition-colors ${
          isSelected
            ? "border-[var(--ol-accent)]/60"
            : "border-[var(--ol-border)]"
        }`}
      >
        <div
          style={{ backgroundColor: avatarBg }}
          className="w-[30px] h-[30px] rounded-full shrink-0 flex items-center justify-center text-white text-[11px] font-semibold select-none"
        >
          {initials}
        </div>
        <span className="text-[13px] font-semibold text-[var(--ol-text)] shrink-0 max-w-[160px] truncate">
          {displaySender}
        </span>
        <span className="flex-1 text-[12px] text-[var(--ol-muted)] truncate">
          {preview || detail.subject || "No preview available"}
        </span>
        <span className="text-[11px] text-[var(--ol-muted)] shrink-0 tabular-nums">
          {formatCompactOutlookTimestamp(detail.dateTs)}
        </span>
      </button>
    );
  }

  const cardBtn =
    "h-7 w-7 flex items-center justify-center rounded-[4px] text-[var(--ol-muted)] hover:bg-black/10 dark:hover:bg-white/10 hover:text-[var(--ol-text)] cursor-pointer";

  return (
    <article
      className={`rounded-lg border bg-[var(--ol-card)] shadow-sm overflow-hidden ${
        isSelected ? "border-[var(--ol-accent)]/50" : "border-[var(--ol-border)]"
      }`}
    >
      {/* Clickable Expanded Card Header (collapses card on click, safe for selection & action buttons) */}
      <div
        onClick={handleHeaderClick}
        className="px-5 pt-4 pb-3 flex items-start gap-3 cursor-pointer hover:bg-black/[0.02] dark:hover:bg-white/[0.03] transition-colors"
        title="Click header to collapse message"
      >
        <div
          style={{ backgroundColor: avatarBg }}
          className="w-[36px] h-[36px] mt-0.5 rounded-full shrink-0 flex items-center justify-center text-white text-[12.5px] font-semibold select-none"
        >
          {initials}
        </div>

        <div className="flex-1 min-w-0">
          <div className="flex items-baseline gap-1.5 flex-wrap">
            <span className="text-[13.5px] font-semibold text-[var(--ol-text)]">
              {expandedSender}
            </span>
            {detail.fromEmail && (
              <span
                onClick={(e) => e.stopPropagation()}
                className="text-[12px] text-[var(--ol-muted)] truncate cursor-text"
              >
                &lt;{detail.fromEmail}&gt;
              </span>
            )}
          </div>
          <div className="text-[12px] text-[var(--ol-muted)] truncate mt-0.5">
            <span className="font-medium">To:</span>{" "}
            {formatRecipientLine(detail.toAddr, ownEmailLower)}
          </div>
          {detail.ccAddr && detail.ccAddr.trim() && (
            <div className="text-[12px] text-[var(--ol-muted)] truncate">
              <span className="font-medium">Cc:</span>{" "}
              {formatRecipientLine(detail.ccAddr, ownEmailLower)}
            </div>
          )}
        </div>

        {/* Right Action Strip + Date (stopPropagation on every control) */}
        <div
          className="flex flex-col items-end gap-1 shrink-0"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-0.5 relative">
            <button
              type="button"
              onClick={() =>
                setBodyThemeOverride(effectiveDark ? "light" : "dark")
              }
              className={cardBtn}
              title={
                effectiveDark
                  ? "Turn on the light (original light email)"
                  : "Turn off the light (dark reading mode)"
              }
            >
              {effectiveDark ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => openReplyComposer("reply", detail)}
              className={cardBtn}
              title="Reply (Ctrl+R)"
            >
              <Reply className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openReplyComposer("replyAll", detail)}
              className={cardBtn}
              title="Reply All (Ctrl+Shift+R)"
            >
              <ReplyAll className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => openReplyComposer("forward", detail)}
              className={cardBtn}
              title="Forward (Ctrl+F)"
            >
              <Forward className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setMenuOpen((o) => !o)}
              className={cardBtn}
              title="More actions"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                className="absolute right-0 top-full mt-1 w-44 rounded-md border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-lg z-30 py-1 text-[12px]"
                onMouseLeave={() => {
                  setMenuOpen(false);
                  setMoveOpen(false);
                }}
              >
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    toggleRead(detail.id, !detail.isRead);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
                >
                  {detail.isRead ? (
                    <Mail className="w-3.5 h-3.5" />
                  ) : (
                    <MailOpen className="w-3.5 h-3.5" />
                  )}
                  {detail.isRead ? "Mark Unread" : "Mark Read"}
                </button>
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    toggleFlag(detail.id, !detail.isFlagged);
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
                >
                  <Flag
                    className={`w-3.5 h-3.5 ${
                      detail.isFlagged ? "text-red-500 fill-red-500" : ""
                    }`}
                  />
                  {detail.isFlagged ? "Unflag" : "Flag"}
                </button>
                <button
                  onClick={() => setMoveOpen((o) => !o)}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer"
                >
                  <FolderInput className="w-3.5 h-3.5" />
                  Move to Folder...
                </button>
                {moveOpen && (
                  <div className="border-t border-[var(--ol-border)] mt-1 pt-1 max-h-40 overflow-y-auto">
                    {folders
                      .filter((f) => f.id !== detail.folderId)
                      .map((f) => (
                        <button
                          key={f.id}
                          onClick={() => {
                            setMenuOpen(false);
                            setMoveOpen(false);
                            moveSelectedToFolder(f.id);
                          }}
                          className="w-full px-5 py-1 text-left text-[11.5px] text-[var(--ol-muted)] hover:text-[var(--ol-text)] hover:bg-[var(--ol-hover)] cursor-pointer truncate"
                        >
                          {f.displayName}
                        </button>
                      ))}
                  </div>
                )}
                <div className="border-t border-[var(--ol-border)] my-1" />
                <button
                  onClick={() => {
                    setMenuOpen(false);
                    deleteSelected();
                  }}
                  className="w-full px-3 py-1.5 flex items-center gap-2 text-left text-red-500 hover:bg-red-500/10 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Delete
                </button>
              </div>
            )}
          </div>
          <span
            onClick={handleHeaderClick}
            className="text-[11px] text-[var(--ol-muted)] whitespace-nowrap cursor-pointer"
          >
            {formatOutlookDateTime(detail.dateTs)}
          </span>
        </div>
      </div>

      {/* Attachment Chips (with dangerous extension warning badge) */}
      {fileAttachments.length > 0 && (
        <div className="px-5 pb-3 flex flex-wrap gap-1.5">
          {fileAttachments.map((att) => (
            <div
              key={att.id}
              className={`flex items-center gap-1.5 pl-2.5 pr-1 py-1 rounded-md border text-[11.5px] ${
                att.isDangerous
                  ? "border-red-500/50 bg-red-500/10 text-red-500"
                  : "border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)]"
              }`}
            >
              {att.isDangerous ? (
                <AlertTriangle className="w-3 h-3 shrink-0" />
              ) : (
                <Paperclip className="w-3 h-3 text-[var(--ol-muted)] shrink-0" />
              )}
              <button
                onClick={() => handleOpenAttachment(att)}
                className="hover:underline max-w-[200px] truncate cursor-pointer"
                title={
                  att.isDangerous
                    ? "Blocked dangerous file type — use Save As"
                    : `Open ${att.filename}`
                }
              >
                {att.filename}
              </button>
              <span className="text-[10.5px] opacity-75">
                ({formatFileSize(att.sizeBytes)})
              </span>
              {att.isDangerous && (
                <span className="text-[10px] font-semibold uppercase px-1 rounded bg-red-500/20">
                  Blocked
                </span>
              )}
              <button
                onClick={() => handleSaveAttachment(att)}
                className="p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                title="Save As..."
              >
                <Download className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Sender Authentication / Spoofing Warning Banners */}
      {detail.authFailed && (
        <div
          className={`mx-5 mb-2 px-3.5 py-2 rounded-md border flex items-center gap-2 text-[12px] ${
            globalDark
              ? "bg-[#301c1c] text-[#f5a5a5] border-[#522929]"
              : "bg-red-50 text-red-700 border-red-200"
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>Sender authentication failed. Be cautious with links and attachments.</span>
        </div>
      )}

      {detail.replyToMismatch && detail.replyToAddr && (
        <div
          className={`mx-5 mb-2 px-3.5 py-2 rounded-md border flex items-center gap-2 text-[12px] ${
            globalDark
              ? "bg-[#2b2416] text-[#f5d08a] border-[#4a3c20]"
              : "bg-[#fff8e6] text-[#5c4308] border-[#ead59e]"
          }`}
        >
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Replies to this message will go to a different domain:{" "}
            <strong>{detail.replyToAddr}</strong>
          </span>
        </div>
      )}

      {/* Theme-aware Remote Images Banner */}
      {hasRemoteImages && !allowRemoteImages && (
        <div
          className={`mx-5 mb-2.5 px-3.5 py-2 rounded-md border flex items-center justify-between gap-3 flex-wrap text-[12px] ${
            globalDark
              ? "bg-[#2b2416] text-[#f5d08a] border-[#4a3c20]"
              : "bg-[#fff8e6] text-[#5c4308] border-[#ead59e]"
          }`}
        >
          <div className="flex items-center gap-2">
            <ImageOff className="w-3.5 h-3.5 shrink-0" />
            <span>Remote images were blocked to protect your privacy.</span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={() => setLoadOnce(true)}
              className="font-semibold hover:underline cursor-pointer text-[var(--ol-accent)]"
            >
              Load once
            </button>
            {senderEmailLower && (
              <button
                onClick={() => allowImagesSender(senderEmailLower)}
                className="font-semibold hover:underline cursor-pointer text-[var(--ol-accent)]"
              >
                Always allow sender
              </button>
            )}
            {senderDomain && (
              <button
                onClick={() => allowImagesDomain(senderDomain)}
                className="font-semibold hover:underline cursor-pointer text-[var(--ol-accent)]"
              >
                Always allow {senderDomain}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Auto-Height Sandboxed Body */}
      <div className={`px-5 pb-2 ${effectiveDark ? "bg-[#242424]" : "bg-white"}`}>
        <AutoHeightEmailFrame
          html={mainHtml}
          darkAdapted={effectiveDark}
          allowRemoteImages={allowRemoteImages}
          onHoverUrl={onHoverUrl}
        />

        {quotedHtml && (
          <div className="pt-1 pb-2">
            <button
              type="button"
              onClick={() => setShowQuote((v) => !v)}
              className="inline-flex items-center justify-center h-5 px-2.5 rounded-[3px] border border-[var(--ol-border)] bg-[var(--ol-bg)] hover:bg-[var(--ol-hover)] text-[var(--ol-muted)] cursor-pointer"
              title="Show trimmed content"
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {showQuote && (
              <div className="mt-2">
                <AutoHeightEmailFrame
                  html={quotedHtml}
                  darkAdapted={effectiveDark}
                  allowRemoteImages={allowRemoteImages}
                  onHoverUrl={onHoverUrl}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bottom Outlined Reply / Reply All / Forward Buttons */}
      <div className="px-5 py-3 border-t border-[var(--ol-border)] flex items-center gap-2">
        <button
          onClick={() => openReplyComposer("reply", detail)}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-card)] hover:bg-[var(--ol-hover)] text-[12.5px] font-medium text-[var(--ol-text)] cursor-pointer"
        >
          <Reply className="w-3.5 h-3.5" />
          Reply
        </button>
        <button
          onClick={() => openReplyComposer("replyAll", detail)}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-card)] hover:bg-[var(--ol-hover)] text-[12.5px] font-medium text-[var(--ol-text)] cursor-pointer"
        >
          <ReplyAll className="w-3.5 h-3.5" />
          Reply All
        </button>
        <button
          onClick={() => openReplyComposer("forward", detail)}
          className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-card)] hover:bg-[var(--ol-hover)] text-[12.5px] font-medium text-[var(--ol-text)] cursor-pointer"
        >
          <Forward className="w-3.5 h-3.5" />
          Forward
        </button>
      </div>
    </article>
  );
};

export const ReadingPane: React.FC = () => {
  const {
    accounts,
    selectedMessage,
    threadMessages,
    loadingBody,
    composer,
    composerDetached,
    settings,
  } = useMailStore();

  const inlineComposerRef = useRef<HTMLDivElement>(null);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [loadedDetails, setLoadedDetails] = useState<Record<string, MessageDetail>>({});
  const [hoveredUrl, setHoveredUrl] = useState<string | null>(null);

  const globalDark =
    settings.theme === "dark" ||
    (settings.theme === "system" &&
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-color-scheme: dark)").matches);

  // Smoothly scroll inline composer into view on Reply/Reply All/Forward
  useEffect(() => {
    if (composer && !composerDetached && composer.mode !== "new") {
      window.setTimeout(() => {
        inlineComposerRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "start",
        });
      }, 60);
    }
  }, [composer, composerDetached]);

  // Initialize expanded Set to ONLY the latest message ID (or selected message) when switching threads
  useEffect(() => {
    setHoveredUrl(null);
    if (threadMessages.length > 0) {
      const latest = threadMessages[threadMessages.length - 1];
      setExpandedIds(new Set([selectedMessage?.id || latest.id]));
      const map: Record<string, MessageDetail> = {};
      for (const m of threadMessages) {
        map[m.id] = m;
      }
      if (selectedMessage) {
        map[selectedMessage.id] = selectedMessage;
      }
      setLoadedDetails(map);
    } else if (selectedMessage) {
      setExpandedIds(new Set([selectedMessage.id]));
      setLoadedDetails({ [selectedMessage.id]: selectedMessage });
    }
  }, [selectedMessage?.id, threadMessages.length]);

  const toggleThreadItem = async (id: string) => {
    const next = new Set(expandedIds);
    const willExpand = !next.has(id);
    if (willExpand) {
      next.add(id);
    } else {
      next.delete(id);
    }
    setExpandedIds(next);

    if (willExpand) {
      const existing = loadedDetails[id];
      if (!existing || (!existing.bodyHtml && !existing.bodyText)) {
        try {
          const fresh = await api.getMessageDetail(id);
          setLoadedDetails((prev) => ({ ...prev, [id]: fresh }));
        } catch {
          // ignore
        }
      }
    }
  };

  if (composer && composer.mode === "new" && !composerDetached) {
    return (
      <main className="flex-1 min-w-0 h-full p-4 bg-[var(--ol-bg)] overflow-hidden">
        <ComposerCard variant="fullpane" />
      </main>
    );
  }

  if (!selectedMessage) {
    return (
      <main className="flex-1 h-full flex flex-col items-center justify-center bg-[var(--ol-bg)] text-[var(--ol-muted)] select-none">
        <MailOpen className="w-10 h-10 mb-2 opacity-30" />
        <p className="text-[13px]">Select a message to read</p>
      </main>
    );
  }

  const activeAccount = accounts.find((a) => a.id === selectedMessage.accountId);
  const ownEmailLower = (activeAccount?.email || "").trim().toLowerCase();
  const ownDisplayName = (activeAccount?.displayName || "").trim();
  const cleanTitle = stripReplyPrefix(selectedMessage.subject || "") || "(No Subject)";

  const renderList =
    threadMessages.length > 0 ? threadMessages : [selectedMessage];

  return (
    <main
      className="flex-1 min-w-0 h-full flex flex-col bg-[var(--ol-bg)] overflow-y-auto"
      onMouseLeave={() => setHoveredUrl(null)}
      onScroll={() => {
        if (hoveredUrl) setHoveredUrl(null);
      }}
    >
      {/* Sticky Clean Conversation Subject Bar */}
      <div className="sticky top-0 z-10 px-6 py-3.5 bg-[var(--ol-bg)] border-b border-[var(--ol-border)]">
        <h1 className="text-[18px] font-semibold text-[var(--ol-text)] leading-snug">
          {cleanTitle}
        </h1>
      </div>

      {/* Padded Card-Based Chronological Thread View (Inbox + Sent merged) */}
      <div className="p-5 space-y-2.5 max-w-[980px] w-full">
        {loadingBody && (
          <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] text-[12.5px] text-[var(--ol-muted)]">
            Loading conversation...
          </div>
        )}

        {renderList.map((item) => {
          const detail = loadedDetails[item.id] || item;
          return (
            <ThreadMessageCard
              key={item.id}
              detail={detail}
              ownEmailLower={ownEmailLower}
              ownDisplayName={ownDisplayName}
              isExpanded={expandedIds.has(item.id)}
              isSelected={item.id === selectedMessage.id}
              onToggleExpand={() => toggleThreadItem(item.id)}
              globalDark={globalDark}
              onHoverUrl={setHoveredUrl}
            />
          );
        })}

        {/* Inline Reply / Reply All / Forward Composer */}
        {composer && composer.mode !== "new" && !composerDetached && (
          <div ref={inlineComposerRef} className="pt-1">
            <ComposerCard variant="inline" />
          </div>
        )}
      </div>

      {/* Fixed Viewport-Anchored Floating URL Hover Preview (ZERO layout shift) */}
      {hoveredUrl && (
        <div
          className={`fixed bottom-2 left-2 z-50 pointer-events-none max-w-[60vw] truncate rounded px-2.5 py-1 text-xs shadow-lg border ${
            globalDark
              ? "bg-zinc-900/95 text-zinc-100 border-zinc-700/80"
              : "bg-white/95 text-zinc-900 border-zinc-300"
          }`}
        >
          {hoveredUrl}
        </div>
      )}
    </main>
  );
};
