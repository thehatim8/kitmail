import React, { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Paperclip,
  Redo2,
  RemoveFormatting,
  Send,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
  X,
} from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import { api } from "../api/tauri";
import type { ContactSuggestion, OutgoingAttachment } from "../types";
import { parseRecipientList, serializeOutlookHtml } from "../utils/outlookFormat";
import { getAvatarColor, getInitials } from "../utils/avatar";
import {
  EmailHtmlEditor,
  sanitizeEmailHtml,
  type EmailHtmlEditorHandle,
} from "./EmailHtmlEditor";

const FONT_FAMILIES = [
  { label: "Calibri", value: "Calibri, Aptos, 'Segoe UI', Arial, sans-serif" },
  { label: "Aptos", value: "Aptos, Calibri, 'Segoe UI', Arial, sans-serif" },
  { label: "Segoe UI", value: "'Segoe UI', Calibri, Arial, sans-serif" },
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Consolas", value: "Consolas, 'Courier New', monospace" },
];

const FONT_SIZES = ["9pt", "10pt", "11pt", "12pt", "14pt", "16pt", "18pt", "24pt"];

interface RecipientRowProps {
  label: string;
  accountId: string;
  chips: string[];
  onChange: (chips: string[]) => void;
  placeholder?: string;
  rightSlot?: React.ReactNode;
}

function highlightMatch(text: string, query: string): React.ReactNode {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx === -1) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="bg-[#cce4f7] dark:bg-[#264f78] text-inherit rounded-[2px] px-[1px]">
        {text.slice(idx, idx + q.length)}
      </mark>
      {text.slice(idx + q.length)}
    </>
  );
}

const RecipientTokenRow: React.FC<RecipientRowProps> = ({
  label,
  accountId,
  chips,
  onChange,
  placeholder,
  rightSlot,
}) => {
  const [input, setInput] = useState("");
  const [suggestions, setSuggestions] = useState<ContactSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const existingLower = useRef<Set<string>>(new Set());
  existingLower.current = new Set(
    chips.map((c) => {
      const m = c.match(/<([^>]+)>/);
      return (m ? m[1] : c).trim().toLowerCase();
    })
  );

  useEffect(() => {
    if (!open || !accountId) return;
    let active = true;
    api
      .searchContactSuggestions(accountId, input.trim(), 8)
      .then((rows) => {
        if (!active) return;
        const filtered = rows.filter(
          (r) => !existingLower.current.has(r.email.toLowerCase())
        );
        setSuggestions(filtered);
        setHighlightIdx(0);
      })
      .catch(() => {
        if (active) setSuggestions([]);
      });
    return () => {
      active = false;
    };
  }, [accountId, input, open, chips]);

  const commit = (raw: string) => {
    const added = parseRecipientList(raw);
    if (added.length > 0) {
      const next = Array.from(new Set([...chips, ...added]));
      onChange(next);
    }
    setInput("");
    setOpen(false);
  };

  const selectSuggestion = (s: ContactSuggestion) => {
    const value = s.displayName
      ? `${s.displayName} <${s.email}>`
      : s.email;
    const next = Array.from(new Set([...chips, value]));
    onChange(next);
    setInput("");
    setSuggestions([]);
    setOpen(false);
    inputRef.current?.focus();
  };

  const dismissSuggestion = async (
    e: React.MouseEvent,
    s: ContactSuggestion
  ) => {
    e.preventDefault();
    e.stopPropagation();
    await api.hideContactSuggestion(accountId, s.email);
    setSuggestions((prev) => prev.filter((x) => x.email !== s.email));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (open && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectSuggestion(suggestions[highlightIdx] || suggestions[0]);
        return;
      }
    }

    if (e.key === "Enter" || e.key === "Tab" || e.key === "," || e.key === ";") {
      if (input.trim()) {
        e.preventDefault();
        commit(input);
      }
    } else if (e.key === "Backspace" && input === "" && chips.length > 0) {
      onChange(chips.slice(0, -1));
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div
      className="relative min-h-[38px] px-4 py-1 flex items-center gap-2 border-b border-[var(--ol-border)] cursor-text"
      onClick={() => inputRef.current?.focus()}
    >
      <span className="inline-flex items-center justify-center min-w-[44px] h-[24px] px-2 rounded-full border border-[var(--ol-border)] bg-[var(--ol-card)] text-[12px] font-medium text-[var(--ol-text)] shrink-0 select-none">
        {label}
      </span>
      <div className="flex-1 flex flex-wrap items-center gap-1.5 min-w-0">
        {chips.map((addr, idx) => (
          <span
            key={`${addr}-${idx}`}
            className="inline-flex items-center gap-1 h-[22px] pl-2 pr-1 rounded-full bg-[var(--ol-selected)] text-[var(--ol-text)] text-[12px] max-w-full"
          >
            <span className="truncate max-w-[240px]">{addr}</span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onChange(chips.filter((_, i) => i !== idx));
              }}
              className="p-0.5 rounded-full hover:bg-black/10 dark:hover:bg-white/10 text-[var(--ol-muted)] cursor-pointer"
              title="Remove"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={input}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setInput(e.target.value);
            setOpen(true);
          }}
          onKeyDown={handleKeyDown}
          onBlur={() => {
            window.setTimeout(() => {
              setOpen(false);
            }, 140);
          }}
          placeholder={chips.length === 0 ? placeholder : ""}
          className="flex-1 min-w-[120px] bg-transparent text-[13px] text-[var(--ol-text)] placeholder:text-[var(--ol-muted)] outline-none py-0.5"
        />
      </div>
      {rightSlot && <div className="shrink-0 flex items-center gap-2">{rightSlot}</div>}

      {/* Outlook-Style Floating Autofill Dropdown */}
      {open && suggestions.length > 0 && (
        <div
          className="absolute left-[64px] top-full mt-0.5 w-[360px] max-w-[calc(100%-72px)] rounded-md border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-xl z-40 py-1 overflow-hidden"
          onMouseDown={(e) => e.preventDefault()}
        >
          {suggestions.map((s, idx) => {
            const active = idx === highlightIdx;
            const initials = getInitials(s.displayName, s.email);
            const bg = getAvatarColor(s.email);
            return (
              <div
                key={s.email}
                onMouseEnter={() => setHighlightIdx(idx)}
                onClick={() => selectSuggestion(s)}
                className={`group px-3 py-1.5 flex items-center gap-2.5 cursor-pointer ${
                  active ? "bg-[var(--ol-selected)]" : "hover:bg-[var(--ol-hover)]"
                }`}
              >
                <div
                  style={{ backgroundColor: bg }}
                  className="w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-white text-[10.5px] font-semibold select-none"
                >
                  {initials}
                </div>
                <div className="flex-1 min-w-0">
                  {s.displayName && (
                    <div className="text-[12.5px] font-semibold text-[var(--ol-text)] truncate">
                      {highlightMatch(s.displayName, input)}
                    </div>
                  )}
                  <div className="text-[11.5px] text-[var(--ol-muted)] truncate">
                    {highlightMatch(s.email, input)}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => dismissSuggestion(e, s)}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-black/10 dark:hover:bg-white/10 text-[var(--ol-muted)] hover:text-[var(--ol-text)] cursor-pointer shrink-0"
                  title="Remove suggestion"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface ComposerCardProps {
  variant?: "inline" | "fullpane" | "modal";
}

export const ComposerCard: React.FC<ComposerCardProps> = ({ variant = "inline" }) => {
  const {
    composer,
    composerDetached,
    setComposerDetached,
    closeComposer,
    accounts,
    settings,
    setStatus,
    refreshAccountsAndFolders,
  } = useMailStore();

  const [accountId, setAccountId] = useState(composer?.accountId || "");
  const [toChips, setToChips] = useState<string[]>([]);
  const [ccChips, setCcChips] = useState<string[]>([]);
  const [bccChips, setBccChips] = useState<string[]>([]);
  const [showCc, setShowCc] = useState(false);
  const [showBcc, setShowBcc] = useState(false);
  const [subject, setSubject] = useState("");
  const [bodyHtml, setBodyHtml] = useState("");
  const [attachments, setAttachments] = useState<OutgoingAttachment[]>([]);
  const [showToolbar, setShowToolbar] = useState(false);
  const [showQuote, setShowQuote] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const editorRef = useRef<EmailHtmlEditorHandle>(null);

  useEffect(() => {
    if (composer) {
      setAccountId(composer.accountId);
      setToChips(parseRecipientList(composer.to));
      const initialCc = parseRecipientList(composer.cc);
      const initialBcc = parseRecipientList(composer.bcc);
      setCcChips(initialCc);
      setBccChips(initialBcc);
      setShowCc(composer.mode === "replyAll" || initialCc.length > 0);
      setShowBcc(initialBcc.length > 0);
      setSubject(composer.subject);
      setBodyHtml(composer.initialHtml || "");
      setAttachments([]);
      setShowQuote(false);
      setError(null);
    }
  }, [composer]);

  if (!composer) return null;

  const hasQuote = !!(composer.quoteHtml && composer.quoteHtml.trim().length > 0);

  const handleAttachFile = async () => {
    const selected = await open({ multiple: true });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    const added: OutgoingAttachment[] = paths.map((p) => ({
      filename: p.split(/[\\/]/).pop() || "attachment",
      path: p,
      isInline: false,
    }));
    setAttachments((prev) => [...prev, ...added]);
  };

  const handleInsertInlineImage = async () => {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "gif", "webp"] }],
    });
    if (!selected || typeof selected !== "string") return;
    try {
      const { readFile } = await import("@tauri-apps/plugin-fs");
      const bytes = await readFile(selected);
      const ext = selected.split(".").pop()?.toLowerCase() || "png";
      const mime = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
      let bin = "";
      for (let i = 0; i < bytes.length; i++) {
        bin += String.fromCharCode(bytes[i]);
      }
      editorRef.current?.insertImageDataUri(`data:${mime};base64,${btoa(bin)}`);
    } catch (err) {
      setError(`Failed to insert image: ${err}`);
    }
  };

  const handleInsertLink = () => {
    const url = window.prompt("Enter URL (https://...):");
    if (!url) return;
    editorRef.current?.insertLink(url);
  };

  const handleSend = async () => {
    setError(null);
    if (toChips.length === 0 && ccChips.length === 0 && bccChips.length === 0) {
      setError("Please add at least one recipient.");
      return;
    }

    setSending(true);
    try {
      const currentBody = editorRef.current?.getHtml() ?? bodyHtml;
      const combinedInner = hasQuote
        ? `${currentBody}${composer.quoteHtml}`
        : currentBody;
      const finalHtml = serializeOutlookHtml(combinedInner, settings);
      const plainText = editorRef.current?.getText() || "";

      await useMailStore.getState().queueSend(
        {
          accountId,
          to: toChips,
          cc: ccChips,
          bcc: bccChips,
          subject: subject.trim(),
          htmlBody: finalHtml,
          textBody: plainText,
          inReplyTo: composer.inReplyTo ?? null,
          references: composer.references ?? null,
          attachments,
        },
        settings.undoSendDelay !== false
      );

      // Optimistic close — zero waiting!
      closeComposer();
    } catch (err) {
      setError(String(err));
    } finally {
      setSending(false);
    }
  };

  const iconBtn =
    "h-7 w-7 flex items-center justify-center rounded-[4px] text-[var(--ol-muted)] hover:bg-[var(--ol-hover)] hover:text-[var(--ol-text)] cursor-pointer";
  const tbBtn =
    "p-1 rounded-[3px] text-[#323130] hover:bg-black/10 cursor-pointer flex items-center justify-center";

  const containerCls =
    variant === "modal"
      ? "w-full max-w-[860px] h-[86vh] flex flex-col rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-2xl overflow-hidden"
      : variant === "fullpane"
      ? "w-full h-full flex flex-col rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-sm overflow-hidden"
      : "w-full flex flex-col rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] shadow-sm overflow-hidden";

  return (
    <div className={containerCls}>
      {/* Minimal Outlook Top Action Bar */}
      <div className="h-[46px] px-4 border-b border-[var(--ol-border)] flex items-center justify-between gap-3 bg-[var(--ol-card)] shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            onClick={handleSend}
            disabled={sending}
            className="flex items-center gap-1.5 h-8 px-4 rounded-[4px] bg-[#0f6cbd] hover:bg-[#115ea3] text-white text-[13px] font-semibold cursor-pointer disabled:opacity-60 shrink-0"
          >
            <Send className="w-3.5 h-3.5" />
            {sending ? "Sending..." : "Send"}
          </button>
          <div className="flex items-center gap-1.5 min-w-0 text-[12px] text-[var(--ol-muted)]">
            <span className="shrink-0">From:</span>
            <select
              value={accountId}
              onChange={(e) => setAccountId(e.target.value)}
              className="max-w-[300px] truncate bg-transparent text-[var(--ol-text)] font-medium focus:outline-none cursor-pointer"
            >
              {accounts.map((a) => (
                <option key={a.id} value={a.id} className="text-black">
                  {a.displayName} &lt;{a.email}&gt;
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            onClick={() => setShowToolbar((v) => !v)}
            className={`h-7 px-2 rounded-[4px] text-[12.5px] font-serif font-semibold cursor-pointer ${
              showToolbar
                ? "bg-[var(--ol-selected)] text-[var(--ol-accent)]"
                : "text-[var(--ol-muted)] hover:bg-[var(--ol-hover)] hover:text-[var(--ol-text)]"
            }`}
            title="Show/hide formatting toolbar"
          >
            Aa
          </button>
          <button onClick={handleAttachFile} className={iconBtn} title="Attach file">
            <Paperclip className="w-4 h-4" />
          </button>
          <button
            onClick={() => setComposerDetached(!composerDetached)}
            className={iconBtn}
            title={composerDetached ? "Dock inline" : "Pop out to modal"}
          >
            {composerDetached ? (
              <Minimize2 className="w-3.5 h-3.5" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" />
            )}
          </button>
          <button
            onClick={closeComposer}
            className="h-7 w-7 flex items-center justify-center rounded-[4px] text-[var(--ol-muted)] hover:bg-red-500/15 hover:text-red-500 cursor-pointer"
            title="Discard draft"
          >
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Clean Borderless Recipient & Subject Rows */}
      <div className="bg-[var(--ol-card)] shrink-0">
        <RecipientTokenRow
          label="To"
          accountId={accountId}
          chips={toChips}
          onChange={setToChips}
          rightSlot={
            <div className="flex items-center gap-2 text-[12px]">
              {!showCc && (
                <button
                  type="button"
                  onClick={() => setShowCc(true)}
                  className="text-[var(--ol-muted)] hover:text-[var(--ol-accent)] cursor-pointer"
                >
                  Cc
                </button>
              )}
              {!showBcc && (
                <button
                  type="button"
                  onClick={() => setShowBcc(true)}
                  className="text-[var(--ol-muted)] hover:text-[var(--ol-accent)] cursor-pointer"
                >
                  Bcc
                </button>
              )}
            </div>
          }
        />

        {showCc && (
          <RecipientTokenRow
            label="Cc"
            accountId={accountId}
            chips={ccChips}
            onChange={setCcChips}
          />
        )}

        {showBcc && (
          <RecipientTokenRow
            label="Bcc"
            accountId={accountId}
            chips={bccChips}
            onChange={setBccChips}
          />
        )}

        {variant !== "inline" && (
          <div className="h-[40px] px-4 flex items-center border-b border-[var(--ol-border)]">
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder="Add a subject"
              className="w-full bg-transparent text-[14px] text-[var(--ol-text)] placeholder:text-[var(--ol-muted)] outline-none"
            />
          </div>
        )}

        {attachments.length > 0 && (
          <div className="px-4 py-1.5 border-b border-[var(--ol-border)] flex flex-wrap gap-1.5 bg-[var(--ol-bg)]">
            {attachments.map((att, i) => (
              <div
                key={`${att.filename}-${i}`}
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-card)] text-[11.5px] text-[var(--ol-text)]"
              >
                <Paperclip className="w-3 h-3 text-[var(--ol-muted)]" />
                <span>{att.filename}</span>
                <button
                  onClick={() =>
                    setAttachments((prev) => prev.filter((_, idx) => idx !== i))
                  }
                  className="text-[var(--ol-muted)] hover:text-red-500 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Collapsible Ultra-Slim Formatting Toolbar */}
      {showToolbar && (
        <div className="px-3 py-1 bg-[#F8F8F8] border-b border-[#E1E1E1] flex items-center gap-0.5 flex-wrap shrink-0">
          <button
            onClick={() => editorRef.current?.execCommand("undo")}
            className={tbBtn}
            title="Undo"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("redo")}
            className={tbBtn}
            title="Redo"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <div className="h-4 w-[1px] bg-[#D1D1D1] mx-1" />
          <select
            onChange={(e) => editorRef.current?.applyFontFamily(e.target.value)}
            defaultValue={settings.defaultFontFamily}
            className="h-6 px-1.5 text-[11.5px] rounded-[3px] border border-[#D1D1D1] bg-white text-[#1a1a1a]"
            title="Font Family"
          >
            {FONT_FAMILIES.map((f) => (
              <option key={f.label} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          <select
            onChange={(e) => editorRef.current?.applyFontSize(e.target.value)}
            defaultValue={settings.defaultFontSize}
            className="h-6 px-1 text-[11.5px] rounded-[3px] border border-[#D1D1D1] bg-white text-[#1a1a1a]"
            title="Font Size"
          >
            {FONT_SIZES.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <div className="h-4 w-[1px] bg-[#D1D1D1] mx-1" />
          <button
            onClick={() => editorRef.current?.execCommand("bold")}
            className={tbBtn}
            title="Bold"
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("italic")}
            className={tbBtn}
            title="Italic"
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("underline")}
            className={tbBtn}
            title="Underline"
          >
            <Underline className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("strikeThrough")}
            className={tbBtn}
            title="Strikethrough"
          >
            <Strikethrough className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("hiliteColor", "#FFF59D")}
            className={tbBtn}
            title="Highlight"
          >
            <Highlighter className="w-3.5 h-3.5" />
          </button>
          <label className="flex items-center px-1 cursor-pointer" title="Text Color">
            <input
              type="color"
              defaultValue="#000000"
              onChange={(e) =>
                editorRef.current?.execCommand("foreColor", e.target.value)
              }
              className="w-4 h-4 border-0 p-0 cursor-pointer"
            />
          </label>
          <div className="h-4 w-[1px] bg-[#D1D1D1] mx-1" />
          <button
            onClick={() => editorRef.current?.execCommand("insertUnorderedList")}
            className={tbBtn}
            title="Bulleted List"
          >
            <List className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("insertOrderedList")}
            className={tbBtn}
            title="Numbered List"
          >
            <ListOrdered className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("justifyLeft")}
            className={tbBtn}
            title="Align Left"
          >
            <AlignLeft className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("justifyCenter")}
            className={tbBtn}
            title="Align Center"
          >
            <AlignCenter className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.execCommand("justifyRight")}
            className={tbBtn}
            title="Align Right"
          >
            <AlignRight className="w-3.5 h-3.5" />
          </button>
          <div className="h-4 w-[1px] bg-[#D1D1D1] mx-1" />
          <button onClick={handleInsertLink} className={tbBtn} title="Insert Link">
            <Link2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={handleInsertInlineImage}
            className={tbBtn}
            title="Insert Image"
          >
            <ImagePlus className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => editorRef.current?.clearFormatting()}
            className={tbBtn}
            title="Clear Formatting"
          >
            <RemoveFormatting className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Open Message Body Canvas */}
      <div className="flex-1 overflow-y-auto bg-white">
        <EmailHtmlEditor
          ref={editorRef}
          value={bodyHtml}
          onChange={setBodyHtml}
          autoFocus
          minHeight={variant === "inline" ? 180 : 280}
          defaultFontFamily={settings.defaultFontFamily}
          defaultFontSize={settings.defaultFontSize}
          defaultTextColor={settings.defaultTextColor}
        />

        {hasQuote && (
          <div className="px-3.5 pb-4">
            <button
              type="button"
              onClick={() => setShowQuote((v) => !v)}
              className="inline-flex items-center justify-center h-5 px-2.5 rounded-[3px] border border-[#D1D1D1] bg-[#F3F2F1] hover:bg-[#E1DFDD] text-[#323130] cursor-pointer"
              title={showQuote ? "Hide original message" : "Show original message"}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
            {showQuote && (
              <div
                className="mt-2 text-[#1a1a1a]"
                dangerouslySetInnerHTML={{
                  __html: sanitizeEmailHtml(composer.quoteHtml || ""),
                }}
              />
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="px-4 py-2 bg-red-50 border-t border-red-200 text-red-700 text-[12px] shrink-0">
          {error}
        </div>
      )}
    </div>
  );
};

export const ComposerModal: React.FC = () => {
  const { composer, composerDetached } = useMailStore();
  if (!composer || !composerDetached) return null;
  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <ComposerCard variant="modal" />
    </div>
  );
};
