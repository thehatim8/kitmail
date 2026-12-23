import React, { useEffect, useState } from "react";
import { CheckCircle2, Trash2, X, XCircle } from "lucide-react";
import { useMailStore } from "../store/useMailStore";
import { api } from "../api/tauri";
import type { ConnectionTestResult, EncryptionMode, IncomingProtocol } from "../types";

export const AccountModal: React.FC = () => {
  const {
    accountModalOpen,
    editingAccount,
    closeAccountModal,
    refreshAccountsAndFolders,
    setStatus,
  } = useMailStore();

  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [protocol, setProtocol] = useState<IncomingProtocol>("IMAP");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [incomingHost, setIncomingHost] = useState("");
  const [incomingPort, setIncomingPort] = useState(993);
  const [incomingEncryption, setIncomingEncryption] = useState<EncryptionMode>("SSL");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState(465);
  const [smtpEncryption, setSmtpEncryption] = useState<EncryptionMode>("SSL");
  const [smtpAuth, setSmtpAuth] = useState(true);
  const [pop3LeaveOnServer, setPop3LeaveOnServer] = useState(true);
  const [imapSaveSent, setImapSaveSent] = useState(true);

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (accountModalOpen) {
      setTestResult(null);
      setError(null);
      if (editingAccount) {
        setDisplayName(editingAccount.displayName);
        setEmail(editingAccount.email);
        setProtocol(editingAccount.protocol);
        setUsername(editingAccount.username);
        setPassword("");
        setIncomingHost(editingAccount.incomingHost);
        setIncomingPort(editingAccount.incomingPort);
        setIncomingEncryption(editingAccount.incomingEncryption);
        setSmtpHost(editingAccount.smtpHost);
        setSmtpPort(editingAccount.smtpPort);
        setSmtpEncryption(editingAccount.smtpEncryption);
        setSmtpAuth(editingAccount.smtpAuth);
        setPop3LeaveOnServer(editingAccount.pop3LeaveOnServer);
        setImapSaveSent(editingAccount.imapSaveSent);
      } else {
        setDisplayName("");
        setEmail("");
        setProtocol("IMAP");
        setUsername("");
        setPassword("");
        setIncomingHost("");
        setIncomingPort(993);
        setIncomingEncryption("SSL");
        setSmtpHost("");
        setSmtpPort(465);
        setSmtpEncryption("SSL");
        setSmtpAuth(true);
        setPop3LeaveOnServer(true);
        setImapSaveSent(true);
      }
    }
  }, [accountModalOpen, editingAccount]);

  if (!accountModalOpen) return null;

  const buildInput = () => ({
    id: editingAccount?.id ?? null,
    displayName: displayName.trim(),
    email: email.trim(),
    protocol,
    username: username.trim() || email.trim(),
    password: password || null,
    incomingHost: incomingHost.trim(),
    incomingPort: Number(incomingPort),
    incomingEncryption,
    smtpHost: smtpHost.trim(),
    smtpPort: Number(smtpPort),
    smtpEncryption,
    smtpAuth,
    pop3LeaveOnServer,
    imapSaveSent,
  });

  const handleProtocolChange = (p: IncomingProtocol) => {
    setProtocol(p);
    if (p === "POP3") {
      setIncomingPort(incomingEncryption === "SSL" ? 995 : 110);
    } else {
      setIncomingPort(incomingEncryption === "SSL" ? 993 : 143);
    }
  };

  const handleIncomingEncChange = (enc: EncryptionMode) => {
    setIncomingEncryption(enc);
    if (protocol === "IMAP") {
      setIncomingPort(enc === "SSL" ? 993 : 143);
    } else {
      setIncomingPort(enc === "SSL" ? 995 : 110);
    }
  };

  const handleSmtpEncChange = (enc: EncryptionMode) => {
    setSmtpEncryption(enc);
    setSmtpPort(enc === "SSL" ? 465 : enc === "STARTTLS" ? 587 : 25);
  };

  const handleTest = async () => {
    setError(null);
    setTestResult(null);
    setTesting(true);
    try {
      const res = await api.testConnection(buildInput());
      setTestResult(res);
    } catch (err) {
      setError(String(err));
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setError(null);
    if (!email.trim()) {
      setError("Email address is required.");
      return;
    }
    if (!editingAccount && !password) {
      setError("Password is required for a new account.");
      return;
    }
    setSaving(true);
    try {
      await api.saveAccount(buildInput());
      setStatus(`Saved account "${displayName || email}"`);
      closeAccountModal();
      await refreshAccountsAndFolders();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!editingAccount) return;
    if (!window.confirm(`Remove account "${editingAccount.email}" and its local cache?`)) {
      return;
    }
    await api.deleteAccount(editingAccount.id);
    closeAccountModal();
    await refreshAccountsAndFolders();
  };

  const inputCls =
    "w-full h-8 px-2.5 text-[12.5px] rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-bg)] text-[var(--ol-text)] focus:outline-none focus:border-[var(--ol-accent)]";
  const labelCls = "block text-[11.5px] font-medium text-[var(--ol-muted)] mb-1";

  return (
    <div className="fixed inset-0 z-50 bg-black/35 flex items-center justify-center p-4">
      <div className="w-full max-w-[560px] max-h-[90vh] flex flex-col rounded-[6px] border border-[var(--ol-border)] bg-[var(--ol-surface)] shadow-2xl overflow-hidden">
        <div className="px-4 py-2.5 bg-[var(--ol-sidebar)] border-b border-[var(--ol-border)] flex items-center justify-between">
          <span className="text-[14px] font-semibold text-[var(--ol-text)]">
            {editingAccount ? "Account Settings" : "Add Email Account"}
          </span>
          <button
            onClick={closeAccountModal}
            className="p-1 rounded hover:bg-black/10 text-[var(--ol-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 overflow-y-auto space-y-4 text-[12.5px]">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className={labelCls}>Display Name (Sender Name)</label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g. Hateem"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                  if (!username) setUsername(e.target.value);
                }}
                placeholder="user@domain.com"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>Username</label>
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Defaults to email address"
                className={inputCls}
              />
            </div>
            <div>
              <label className={labelCls}>
                Password {editingAccount ? "(leave blank to keep)" : ""}
              </label>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Saved securely in OS keyring"
                className={inputCls}
              />
            </div>
          </div>

          {/* Incoming */}
          <div className="p-3 rounded-[4px] border border-[var(--ol-border)] space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[var(--ol-text)]">Incoming Mail Server</span>
              <div className="flex rounded-[4px] border border-[var(--ol-border)] overflow-hidden text-[11.5px]">
                <button
                  onClick={() => handleProtocolChange("IMAP")}
                  className={`px-2.5 py-0.5 cursor-pointer ${
                    protocol === "IMAP"
                      ? "bg-[var(--ol-accent)] text-white font-semibold"
                      : "text-[var(--ol-muted)]"
                  }`}
                >
                  IMAP
                </button>
                <button
                  onClick={() => handleProtocolChange("POP3")}
                  className={`px-2.5 py-0.5 cursor-pointer border-l border-[var(--ol-border)] ${
                    protocol === "POP3"
                      ? "bg-[var(--ol-accent)] text-white font-semibold"
                      : "text-[var(--ol-muted)]"
                  }`}
                >
                  POP3
                </button>
              </div>
            </div>
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-6">
                <label className={labelCls}>Host</label>
                <input
                  type="text"
                  value={incomingHost}
                  onChange={(e) => setIncomingHost(e.target.value)}
                  placeholder={protocol === "IMAP" ? "imap.domain.com" : "pop.domain.com"}
                  className={inputCls}
                />
              </div>
              <div className="col-span-2">
                <label className={labelCls}>Port</label>
                <input
                  type="number"
                  value={incomingPort}
                  onChange={(e) => setIncomingPort(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
              <div className="col-span-4">
                <label className={labelCls}>Encryption</label>
                <select
                  value={incomingEncryption}
                  onChange={(e) => handleIncomingEncChange(e.target.value as EncryptionMode)}
                  className={inputCls}
                >
                  <option value="SSL">SSL/TLS</option>
                  <option value="STARTTLS">STARTTLS</option>
                  <option value="NONE">None</option>
                </select>
              </div>
            </div>

            {protocol === "POP3" ? (
              <label className="flex items-center gap-2 text-[12px] text-[var(--ol-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={pop3LeaveOnServer}
                  onChange={(e) => setPop3LeaveOnServer(e.target.checked)}
                />
                Leave a copy of messages on the server
              </label>
            ) : (
              <label className="flex items-center gap-2 text-[12px] text-[var(--ol-text)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={imapSaveSent}
                  onChange={(e) => setImapSaveSent(e.target.checked)}
                />
                Save copy of sent emails to IMAP Sent folder
              </label>
            )}
          </div>

          {/* Outgoing SMTP */}
          <div className="p-3 rounded-[4px] border border-[var(--ol-border)] space-y-2.5">
            <span className="font-semibold text-[var(--ol-text)] block">
              Outgoing Mail Server (SMTP)
            </span>
            <div className="grid grid-cols-12 gap-2.5">
              <div className="col-span-6">
                <label className={labelCls}>Host</label>
                <input
                  type="text"
                  value={smtpHost}
                  onChange={(e) => setSmtpHost(e.target.value)}
                  placeholder="smtp.domain.com"
                  className={inputCls}
                />
              </div>
              <div className="col-span-2">
                <label className={labelCls}>Port</label>
                <input
                  type="number"
                  value={smtpPort}
                  onChange={(e) => setSmtpPort(Number(e.target.value))}
                  className={inputCls}
                />
              </div>
              <div className="col-span-4">
                <label className={labelCls}>Encryption</label>
                <select
                  value={smtpEncryption}
                  onChange={(e) => handleSmtpEncChange(e.target.value as EncryptionMode)}
                  className={inputCls}
                >
                  <option value="SSL">SSL/TLS</option>
                  <option value="STARTTLS">STARTTLS</option>
                  <option value="NONE">None</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-[12px] text-[var(--ol-text)] cursor-pointer">
              <input
                type="checkbox"
                checked={smtpAuth}
                onChange={(e) => setSmtpAuth(e.target.checked)}
              />
              Outgoing server requires authentication
            </label>
          </div>

          {/* Test Connection Result */}
          {testResult && (
            <div className="p-2.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-bg)] space-y-1 text-[12px]">
              <div className="flex items-start gap-2">
                {testResult.incomingOk ? (
                  <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span>{testResult.incomingMessage}</span>
              </div>
              <div className="flex items-start gap-2">
                {testResult.outgoingOk ? (
                  <CheckCircle2 className="w-4 h-4 text-green-600 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                )}
                <span>{testResult.outgoingMessage}</span>
              </div>
            </div>
          )}

          {error && (
            <div className="p-2 rounded-[4px] bg-red-50 border border-red-200 text-red-700 text-[12px]">
              {error}
            </div>
          )}
        </div>

        <div className="px-4 py-2.5 border-t border-[var(--ol-border)] bg-[var(--ol-sidebar)] flex items-center justify-between">
          <div>
            {editingAccount && (
              <button
                onClick={handleDelete}
                className="flex items-center gap-1 px-2.5 py-1.5 rounded-[4px] text-[12px] text-red-600 hover:bg-red-50 cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={handleTest}
              disabled={testing}
              className="px-3 py-1.5 rounded-[4px] border border-[var(--ol-border)] bg-[var(--ol-surface)] text-[12px] hover:bg-black/5 cursor-pointer disabled:opacity-50"
            >
              {testing ? "Testing..." : "Test Connection"}
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="px-4 py-1.5 rounded-[4px] bg-[var(--ol-accent)] hover:bg-[var(--ol-accent-hover)] text-white text-[12px] font-semibold cursor-pointer disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Account"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
