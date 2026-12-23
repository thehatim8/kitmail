import React, { useEffect, useRef, useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Bold,
  Check,
  Code2,
  Highlighter,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Monitor,
  Moon,
  PenTool,
  RemoveFormatting,
  Search,
  Settings,
  ShieldCheck,
  Strikethrough,
  Sun,
  Trash2,
  Underline,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import { api } from "../api/tauri";
import type { AppSettings, Signature } from "../types";
import { getAvatarColor, getInitials } from "../utils/avatar";
import {
  EmailHtmlEditor,
  sanitizeEmailHtml,
  type EmailHtmlEditorHandle,
} from "./EmailHtmlEditor";

type SectionId = "general" | "accounts" | "compose" | "privacy";

const FONT_FAMILIES = [
  { label: "Calibri", value: "Calibri, Aptos, 'Segoe UI', Arial, sans-serif" },
  { label: "Aptos", value: "Aptos, Calibri, 'Segoe UI', Arial, sans-serif" },
  { label: "Segoe UI", value: "'Segoe UI', Calibri, Arial, sans-serif" },
  { label: "Arial", value: "Arial, Helvetica, sans-serif" },
  { label: "Verdana", value: "Verdana, Geneva, sans-serif" },
  { label: "Georgia", value: "Georgia, serif" },
  { label: "Times New Roman", value: "'Times New Roman', Times, serif" },
  { label: "Tahoma", value: "Tahoma, Geneva, sans-serif" },
];

const FONT_SIZES = ["9pt", "10pt", "11pt", "12pt", "14pt", "16pt"];

const ToggleSwitch: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
}> = ({ checked, onChange }) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`w-9 h-5 rounded-full relative transition-colors shrink-0 cursor-pointer ${
      checked ? "bg-[#0f6cbd]" : "bg-[#8a8886]/40"
    }`}
  >
    <span
      className={`absolute top-0.5 w-4 h-4 rounded-full bg-white shadow transition-transform ${
        checked ? "translate-x-[18px]" : "translate-x-[2px]"
      }`}
    />
  </button>
);

export const SettingsModal: React.FC = () => {
  const {
    settingsModalOpen,
    closeSettings,
    settings,
    saveSettings,
    accounts,
    signaturesByAccount,
    saveSignature,
    setStatus,
    trustedImageRules,
    autoLoadRemoteImages,
    setAutoLoadImages,
    removeImageRule,
    loadImageTrustRules,
    openAddAccount,
    openEditAccount,
    refreshAccountsAndFolders,
  } = useMailStore();

  const [section, setSection] = useState<SectionId>("general");
  const [savedBadge, setSavedBadge] = useState(false);
  const [sigAccountId, setSigAccountId] = useState(accounts[0]?.id || "");
  const [sigDraft, setSigDraft] = useState<Signature>({
    accountId: "",
    name: "Default",
    htmlContent: "",
    includeOnNew: true,
    includeOnReply: false,
  });
  const [rawHtmlMode, setRawHtmlMode] = useState(false);
  const [ruleSearch, setRuleSearch] = useState("");
  const sigEditorRef = useRef<EmailHtmlEditorHandle>(null);

  useEffect(() => {
    if (settingsModalOpen) {
      loadImageTrustRules();
      const firstId = sigAccountId || accounts[0]?.id || "";
      setSigAccountId(firstId);
      setRawHtmlMode(false);
      if (firstId && signaturesByAccount[firstId]) {
        setSigDraft(signaturesByAccount[firstId]);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settingsModalOpen]);

  useEffect(() => {
    if (!sigAccountId) return;
    if (signaturesByAccount[sigAccountId]) {
      setSigDraft(signaturesByAccount[sigAccountId]);
    } else {
      setSigDraft({
        accountId: sigAccountId,
        name: "Default",
        htmlContent: "",
        includeOnNew: true,
        includeOnReply: false,
      });
    }
  }, [sigAccountId, signaturesByAccount]);

  if (!settingsModalOpen) return null;

  const flashSaved = () => {
    setSavedBadge(true);
    window.setTimeout(() => setSavedBadge(false), 1800);
  };

  const updateSetting = async <K extends keyof AppSettings>(
    key: K,
    value: AppSettings[K]
  ) => {
    await saveSettings({ ...settings, [key]: value });
    flashSaved();
  };

  const handleSaveSignature = async () => {
    if (!sigAccountId) return;
    const finalHtml = rawHtmlMode
      ? sanitizeEmailHtml(sigDraft.htmlContent)
      : sanitizeEmailHtml(sigEditorRef.current?.getHtml() ?? sigDraft.htmlContent);
    await saveSignature({
      ...sigDraft,
      accountId: sigAccountId,
      htmlContent: finalHtml,
    });
    setStatus("Signature saved.");
    flashSaved();
  };

  const handleInsertImage = async () => {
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
      sigEditorRef.current?.insertImageDataUri(`data:${mime};base64,${btoa(bin)}`);
    } catch (err) {
      setStatus(`Failed to insert image: ${err}`);
    }
  };

  const handleDeleteAccount = async (id: string, email: string) => {
    if (!window.confirm(`Remove account "${email}" and its local cache?`)) return;
    await api.deleteAccount(id);
    await refreshAccountsAndFolders();
  };

  const navItems: Array<{ id: SectionId; label: string; icon: React.ReactNode }> = [
    { id: "general", label: "General", icon: <Settings className="w-4 h-4" /> },
    { id: "accounts", label: "Accounts", icon: <Users className="w-4 h-4" /> },
    {
      id: "compose",
      label: "Compose & Signatures",
      icon: <PenTool className="w-4 h-4" />,
    },
    {
      id: "privacy",
      label: "Privacy & Security",
      icon: <ShieldCheck className="w-4 h-4" />,
    },
  ];

  const sectionTitle =
    navItems.find((n) => n.id === section)?.label || "Settings";

  const filteredRules = trustedImageRules.filter((r) =>
    r.pattern.toLowerCase().includes(ruleSearch.trim().toLowerCase())
  );

  const tbBtn =
    "p-1 rounded-[3px] text-[#323130] hover:bg-black/10 cursor-pointer flex items-center justify-center";

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4">
      <div className="max-w-4xl w-[90vw] h-[78vh] rounded-xl overflow-hidden shadow-2xl border border-[var(--ol-border)] bg-[var(--ol-card)] flex">
        {/* Left Navigation Rail */}
        <nav className="w-[216px] shrink-0 bg-[var(--ol-sidebar)] border-r border-[var(--ol-border)] flex flex-col py-4 px-2">
          <div className="px-3 pb-3 text-[15px] font-semibold text-[var(--ol-text)]">
            Settings
          </div>
          <div className="space-y-0.5">
            {navItems.map((item) => {
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => setSection(item.id)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-md text-[13px] text-left cursor-pointer border-l-[3px] transition-colors ${
                    active
                      ? "bg-[var(--ol-selected)] text-[var(--ol-accent)] font-semibold border-l-[var(--ol-accent-bar)]"
                      : "text-[var(--ol-text)] hover:bg-[var(--ol-hover)] border-l-transparent"
                  }`}
                >
                  {item.icon}
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right Content Pane */}
        <div className="flex-1 min-w-0 flex flex-col bg-[var(--ol-bg)]">
          {/* Header */}
          <div className="px-6 py-4 bg-[var(--ol-card)] border-b border-[var(--ol-border)] flex items-center justify-between">
            <div className="flex items-center gap-3">
              <h2 className="text-[17px] font-semibold text-[var(--ol-text)]">
                {sectionTitle}
              </h2>
              {savedBadge && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-green-500/15 text-green-600 dark:text-green-400 text-[11px] font-medium">
                  <Check className="w-3 h-3" />
                  Saved
                </span>
              )}
            </div>
            <button
              onClick={closeSettings}
              className="p-1.5 rounded-md hover:bg-[var(--ol-hover)] text-[var(--ol-muted)] cursor-pointer"
              title="Close Settings"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* Scrollable Settings Body */}
          <div className="flex-1 overflow-y-auto p-6 space-y-5 text-[13px]">
            {section === "general" && (
              <>
                {/* Appearance Cards */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] space-y-3">
                  <div>
                    <div className="font-semibold text-[var(--ol-text)]">Appearance</div>
                    <div className="text-[12px] text-[var(--ol-muted)]">
                      Choose how KitMail looks on your desktop.
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    {(
                      [
                        { id: "system", label: "System", icon: <Monitor className="w-5 h-5" /> },
                        { id: "light", label: "Light", icon: <Sun className="w-5 h-5" /> },
                        { id: "dark", label: "Dark", icon: <Moon className="w-5 h-5" /> },
                      ] as const
                    ).map((opt) => {
                      const active = settings.theme === opt.id;
                      return (
                        <button
                          key={opt.id}
                          onClick={() => updateSetting("theme", opt.id)}
                          className={`p-3.5 rounded-lg border flex flex-col items-center gap-2 cursor-pointer transition-all ${
                            active
                              ? "border-[#0f6cbd] bg-[var(--ol-selected)] text-[var(--ol-accent)] font-semibold"
                              : "border-[var(--ol-border)] hover:bg-[var(--ol-hover)] text-[var(--ol-text)]"
                          }`}
                        >
                          {opt.icon}
                          <span className="text-[12.5px]">{opt.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Mail & Reading */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] space-y-4">
                  <div className="font-semibold text-[var(--ol-text)]">Mail &amp; Reading</div>

                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[var(--ol-text)]">
                        Group messages into conversations
                      </div>
                      <div className="text-[12px] text-[var(--ol-muted)]">
                        Combine incoming and sent replies into chronological threads.
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={settings.conversationThreading !== false}
                      onChange={(v) => updateSetting("conversationThreading", v)}
                    />
                  </div>

                  <div className="border-t border-[var(--ol-border)] pt-4 flex items-center justify-between gap-4">
                    <div>
                      <div className="font-medium text-[var(--ol-text)]">
                        Undo Send delay (5 seconds)
                      </div>
                      <div className="text-[12px] text-[var(--ol-muted)]">
                        Briefly hold queued emails so you can cancel right after clicking Send.
                      </div>
                    </div>
                    <ToggleSwitch
                      checked={settings.undoSendDelay !== false}
                      onChange={(v) => updateSetting("undoSendDelay", v)}
                    />
                  </div>
                </div>

                {/* Sync */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-[var(--ol-text)]">Sync frequency</div>
                    <div className="text-[12px] text-[var(--ol-muted)]">
                      Background refresh interval for checking new mail.
                    </div>
                  </div>
                  <select
                    value={settings.syncIntervalSecs}
                    onChange={(e) =>
                      updateSetting("syncIntervalSecs", Number(e.target.value))
                    }
                    className="h-9 px-3 rounded-md border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)] text-[12.5px] focus:outline-none focus:border-[var(--ol-accent)]"
                  >
                    <option value={15}>Every 15 seconds</option>
                    <option value={30}>Real-time + 30 seconds</option>
                    <option value={60}>Every 1 minute</option>
                    <option value={180}>Every 3 minutes</option>
                    <option value={300}>Every 5 minutes</option>
                    <option value={0}>Manual only</option>
                  </select>
                </div>

                {/* Diagnostics */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-[var(--ol-text)]">Diagnostics</div>
                    <div className="text-[12px] text-[var(--ol-muted)]">
                      Redacted rotating logs (max 2 × 3 MB). Passwords and email bodies are never recorded.
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={async () => {
                        try {
                          const text = await api.readDiagnosticLogs();
                          await navigator.clipboard.writeText(text);
                          setStatus("Diagnostic log copied to clipboard.");
                          flashSaved();
                        } catch (err) {
                          setStatus(`Failed to copy log: ${err}`);
                        }
                      }}
                      className="px-3 py-1.5 rounded-md border border-[var(--ol-border)] hover:bg-[var(--ol-hover)] text-[12px] cursor-pointer"
                    >
                      Copy Log
                    </button>
                    <button
                      onClick={async () => {
                        try {
                          const { openPath } = await import("@tauri-apps/plugin-opener");
                          const dir = await api.getLogsDir();
                          await openPath(dir);
                        } catch (err) {
                          setStatus(`Failed to open logs folder: ${err}`);
                        }
                      }}
                      className="px-3 py-1.5 rounded-md border border-[var(--ol-border)] hover:bg-[var(--ol-hover)] text-[12px] cursor-pointer"
                    >
                      Open Logs Folder
                    </button>
                  </div>
                </div>
              </>
            )}

            {section === "accounts" && (
              <div className="space-y-3">
                <div className="flex justify-end">
                  <button
                    onClick={() => {
                      closeSettings();
                      openAddAccount();
                    }}
                    className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-md bg-[#0f6cbd] hover:bg-[#115ea3] text-white text-[12.5px] font-semibold cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Add Account
                  </button>
                </div>
                {accounts.length === 0 ? (
                  <div className="p-8 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] text-center text-[var(--ol-muted)]">
                    No accounts connected yet.
                  </div>
                ) : (
                  accounts.map((acc) => {
                    const bg = getAvatarColor(acc.email);
                    const initials = getInitials(acc.displayName, acc.email);
                    return (
                      <div
                        key={acc.id}
                        className="p-4 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] flex items-center justify-between gap-4"
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <div
                            style={{ backgroundColor: bg }}
                            className="w-10 h-10 rounded-full shrink-0 flex items-center justify-center text-white font-semibold text-[13px]"
                          >
                            {initials}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-[var(--ol-text)] truncate">
                                {acc.displayName || acc.email}
                              </span>
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase bg-[var(--ol-selected)] text-[var(--ol-accent)]">
                                {acc.protocol}
                              </span>
                            </div>
                            <div className="text-[12px] text-[var(--ol-muted)] truncate">
                              {acc.email}
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => {
                              closeSettings();
                              openEditAccount(acc);
                            }}
                            className="px-3 py-1 rounded-md border border-[var(--ol-border)] hover:bg-[var(--ol-hover)] text-[12px] cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            onClick={() => handleDeleteAccount(acc.id, acc.email)}
                            className="p-1.5 rounded-md text-red-500 hover:bg-red-500/10 cursor-pointer"
                            title="Remove account"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            )}

            {section === "compose" && (
              <>
                {/* Default Compose Font */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] space-y-3">
                  <div className="font-semibold text-[var(--ol-text)]">
                    Default Compose Font
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <select
                      value={settings.defaultFontFamily}
                      onChange={(e) => updateSetting("defaultFontFamily", e.target.value)}
                      className="h-9 px-3 rounded-md border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)] text-[12.5px]"
                    >
                      {FONT_FAMILIES.map((f) => (
                        <option key={f.label} value={f.value}>
                          {f.label}
                        </option>
                      ))}
                    </select>
                    <select
                      value={settings.defaultFontSize}
                      onChange={(e) => updateSetting("defaultFontSize", e.target.value)}
                      className="h-9 px-3 rounded-md border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)] text-[12.5px]"
                    >
                      {FONT_SIZES.map((s) => (
                        <option key={s} value={s}>
                          {s}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div
                    className="p-3 rounded-md border border-[var(--ol-border)] bg-white text-black"
                    style={{
                      fontFamily: settings.defaultFontFamily,
                      fontSize: settings.defaultFontSize,
                    }}
                  >
                    The quick brown fox jumps over the lazy dog.
                  </div>
                </div>

                {/* Email Signature */}
                <div className="rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] overflow-hidden">
                  <div className="px-5 py-3 border-b border-[var(--ol-border)] flex items-center justify-between gap-3">
                    <span className="font-semibold text-[var(--ol-text)]">
                      Email Signature
                    </span>
                    {accounts.length > 0 && (
                      <select
                        value={sigAccountId}
                        onChange={(e) => setSigAccountId(e.target.value)}
                        className="h-7 px-2 rounded border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[12px]"
                      >
                        {accounts.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.email}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {accounts.length === 0 ? (
                    <div className="p-5 text-[var(--ol-muted)]">
                      Add an account first to configure its HTML signature.
                    </div>
                  ) : (
                    <>
                      <div className="px-4 py-1 bg-[#F8F8F8] border-b border-[#E1E1E1] flex items-center justify-between gap-1">
                        <div className="flex items-center gap-0.5 flex-wrap">
                          <select
                            disabled={rawHtmlMode}
                            onChange={(e) =>
                              sigEditorRef.current?.applyFontFamily(e.target.value)
                            }
                            defaultValue={settings.defaultFontFamily}
                            className="h-6 px-1.5 text-[11.5px] rounded-[3px] border border-[#D1D1D1] bg-white text-[#1a1a1a]"
                          >
                            {FONT_FAMILIES.map((f) => (
                              <option key={f.label} value={f.value}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                          <select
                            disabled={rawHtmlMode}
                            onChange={(e) =>
                              sigEditorRef.current?.applyFontSize(e.target.value)
                            }
                            defaultValue={settings.defaultFontSize}
                            className="h-6 px-1 text-[11.5px] rounded-[3px] border border-[#D1D1D1] bg-white text-[#1a1a1a]"
                          >
                            {FONT_SIZES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                          <div className="h-4 w-[1px] bg-[#D1D1D1] mx-1" />
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => sigEditorRef.current?.execCommand("bold")}
                            className={tbBtn}
                          >
                            <Bold className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => sigEditorRef.current?.execCommand("italic")}
                            className={tbBtn}
                          >
                            <Italic className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => sigEditorRef.current?.execCommand("underline")}
                            className={tbBtn}
                          >
                            <Underline className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => sigEditorRef.current?.execCommand("strikeThrough")}
                            className={tbBtn}
                          >
                            <Strikethrough className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() =>
                              sigEditorRef.current?.execCommand("hiliteColor", "#FFF59D")
                            }
                            className={tbBtn}
                          >
                            <Highlighter className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() =>
                              sigEditorRef.current?.execCommand("insertUnorderedList")
                            }
                            className={tbBtn}
                          >
                            <List className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() =>
                              sigEditorRef.current?.execCommand("insertOrderedList")
                            }
                            className={tbBtn}
                          >
                            <ListOrdered className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => {
                              const url = window.prompt("Enter URL:");
                              if (url) sigEditorRef.current?.insertLink(url);
                            }}
                            className={tbBtn}
                          >
                            <Link2 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={handleInsertImage}
                            className={tbBtn}
                          >
                            <ImagePlus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            disabled={rawHtmlMode}
                            onClick={() => sigEditorRef.current?.clearFormatting()}
                            className={tbBtn}
                          >
                            <RemoveFormatting className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <button
                          onClick={() => {
                            if (!rawHtmlMode) {
                              const cur =
                                sigEditorRef.current?.getHtml() ?? sigDraft.htmlContent;
                              setSigDraft((p) => ({ ...p, htmlContent: cur }));
                            }
                            setRawHtmlMode((v) => !v);
                          }}
                          className={`flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium cursor-pointer border ${
                            rawHtmlMode
                              ? "bg-[#E6F2FA] border-[#0F6CBD] text-[#0F6CBD]"
                              : "border-transparent text-[#605E5C] hover:bg-black/5"
                          }`}
                        >
                          <Code2 className="w-3 h-3" />
                          HTML
                        </button>
                      </div>

                      <div className="min-h-[200px] max-h-[280px] overflow-y-auto bg-white border-b border-[var(--ol-border)]">
                        {rawHtmlMode ? (
                          <textarea
                            value={sigDraft.htmlContent}
                            onChange={(e) =>
                              setSigDraft({ ...sigDraft, htmlContent: e.target.value })
                            }
                            className="w-full h-[220px] p-3 font-mono text-[12px] bg-white text-black outline-none resize-none"
                          />
                        ) : (
                          <EmailHtmlEditor
                            ref={sigEditorRef}
                            value={sigDraft.htmlContent}
                            onChange={(html) =>
                              setSigDraft((p) => ({ ...p, htmlContent: html }))
                            }
                            placeholder="Paste your Outlook signature here..."
                            minHeight={200}
                            defaultFontFamily={settings.defaultFontFamily}
                            defaultFontSize={settings.defaultFontSize}
                            defaultTextColor={settings.defaultTextColor}
                          />
                        )}
                      </div>

                      <div className="px-5 py-3 flex items-center justify-between gap-4 flex-wrap">
                        <div className="flex items-center gap-5 text-[12px]">
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={sigDraft.includeOnNew}
                              onChange={(e) =>
                                setSigDraft({
                                  ...sigDraft,
                                  includeOnNew: e.target.checked,
                                })
                              }
                            />
                            Default for new messages
                          </label>
                          <label className="flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={sigDraft.includeOnReply}
                              onChange={(e) =>
                                setSigDraft({
                                  ...sigDraft,
                                  includeOnReply: e.target.checked,
                                })
                              }
                            />
                            Default for replies &amp; forwards
                          </label>
                        </div>
                        <button
                          onClick={handleSaveSignature}
                          className="px-4 py-1.5 rounded-md bg-[#0f6cbd] hover:bg-[#115ea3] text-white text-[12px] font-semibold cursor-pointer"
                        >
                          Save Signature
                        </button>
                      </div>
                    </>
                  )}
                </div>
              </>
            )}

            {section === "privacy" && (
              <>
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] flex items-center justify-between gap-4">
                  <div>
                    <div className="font-semibold text-[var(--ol-text)]">
                      Always auto-load remote images
                    </div>
                    <div className="text-[12px] text-[var(--ol-muted)]">
                      Automatically download remote images for all incoming emails.
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={autoLoadRemoteImages}
                    onChange={async (v) => {
                      await setAutoLoadImages(v);
                      flashSaved();
                    }}
                  />
                </div>

                {/* Searchable Trusted Senders & Domains */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div className="font-semibold text-[var(--ol-text)]">
                      Trusted Senders &amp; Domains ({trustedImageRules.length})
                    </div>
                    <div className="relative w-56">
                      <Search className="w-3.5 h-3.5 text-[var(--ol-muted)] absolute left-2.5 top-2 pointer-events-none" />
                      <input
                        type="text"
                        value={ruleSearch}
                        onChange={(e) => setRuleSearch(e.target.value)}
                        placeholder="Filter rules..."
                        className="w-full h-7 pl-8 pr-2 text-[12px] rounded-md border border-[var(--ol-border)] bg-[var(--ol-bg)] outline-none"
                      />
                    </div>
                  </div>

                  {filteredRules.length === 0 ? (
                    <div className="p-4 rounded-md border border-[var(--ol-border)] text-center text-[12px] text-[var(--ol-muted)]">
                      No matching trusted senders or domains.
                    </div>
                  ) : (
                    <div className="max-h-[200px] overflow-y-auto rounded-md border border-[var(--ol-border)] divide-y divide-[var(--ol-border)]">
                      {filteredRules.map((rule) => (
                        <div
                          key={rule.id}
                          className="px-3 py-2 flex items-center justify-between gap-3"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase bg-[var(--ol-selected)] text-[var(--ol-accent)]">
                              {rule.kind}
                            </span>
                            <span className="text-[12.5px] truncate">
                              {rule.pattern}
                            </span>
                          </div>
                          <button
                            onClick={() => removeImageRule(rule.id)}
                            className="text-[11.5px] text-red-500 hover:underline cursor-pointer shrink-0"
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Read-only Active Protections Summary */}
                <div className="p-5 rounded-lg border border-[var(--ol-border)] bg-[var(--ol-card)] space-y-2.5">
                  <div className="font-semibold text-[var(--ol-text)]">
                    Active Protections
                  </div>
                  {[
                    "Zero-Script Email Sandbox (strict iframe CSP, script-src 'none')",
                    "Dangerous Attachment Blocker (Outlook Level 1 extension list)",
                    "Strict TLS Certificate Verification (IMAP, POP3, SMTP)",
                  ].map((label) => (
                    <div
                      key={label}
                      className="flex items-center gap-2 text-[12.5px] text-[var(--ol-muted)]"
                    >
                      <ShieldCheck className="w-4 h-4 text-green-500 shrink-0" />
                      <span>{label}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
