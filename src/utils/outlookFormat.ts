import type { AppSettings, MessageDetail } from "../types";

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function formatOutlookDateTime(unixTs: number): string {
  if (!unixTs) return "";
  const d = new Date(unixTs * 1000);
  return d.toLocaleString(undefined, {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

export function formatListTimestamp(unixTs: number): string {
  if (!unixTs) return "";
  const d = new Date(unixTs * 1000);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  }
  const sameYear = d.getFullYear() === now.getFullYear();
  if (sameYear) {
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  }
  return d.toLocaleDateString(undefined, {
    year: "2-digit",
    month: "numeric",
    day: "numeric",
  });
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Generates the exact Classic Outlook reply / reply-all / forward header & quoted body block.
 */
export function buildClassicOutlookQuoteBlock(
  original: MessageDetail,
  signatureHtml?: string,
  settings?: AppSettings
): string {
  const font = settings?.defaultFontFamily || "Calibri, Aptos, 'Segoe UI', Arial, sans-serif";
  const size = settings?.defaultFontSize || "11pt";
  const color = settings?.defaultTextColor || "#000000";

  const fromLabel =
    original.fromName && original.fromName !== original.fromEmail
      ? `${original.fromName} <${original.fromEmail}>`
      : original.fromEmail;

  const sentLabel = formatOutlookDateTime(original.dateTs);
  const ccLine = original.ccAddr?.trim()
    ? `<b>Cc:</b> ${escapeHtml(original.ccAddr)}<br>`
    : "";

  const originalBody = original.bodyHtml
    ? original.bodyHtml
    : `<pre style="font-family:${font};font-size:${size};white-space:pre-wrap;margin:0;">${escapeHtml(
        original.bodyText || ""
      )}</pre>`;

  const sigBlock =
    signatureHtml && signatureHtml.trim().length > 0
      ? `<div style="margin-top:12px;margin-bottom:12px;">${signatureHtml}</div>`
      : "";

  return [
    `<p style="font-family:${font};font-size:${size};color:${color};margin:0 0 8px 0;"><br></p>`,
    sigBlock,
    `<div style="border:none;border-top:1px solid #E1E1E1;padding-top:8px;margin-top:12px;font-family:${font};font-size:${size};color:#000000;">`,
    `<b>From:</b> ${escapeHtml(fromLabel)}<br>`,
    `<b>Sent:</b> ${escapeHtml(sentLabel)}<br>`,
    `<b>To:</b> ${escapeHtml(original.toAddr || "")}<br>`,
    ccLine,
    `<b>Subject:</b> ${escapeHtml(original.subject || "")}`,
    `</div>`,
    `<div style="margin-top:10px;">${originalBody}</div>`,
  ].join("");
}

/**
 * Wraps outgoing HTML with base Classic Outlook body defaults WITHOUT forcing borders,
 * background colors, or full-width overrides onto layout tables/cells.
 */
export function serializeOutlookHtml(html: string, settings: AppSettings): string {
  const font = settings.defaultFontFamily || "Calibri, Aptos, 'Segoe UI', Arial, sans-serif";
  const size = settings.defaultFontSize || "11pt";
  const color = settings.defaultTextColor || "#000000";

  return `<!DOCTYPE html><html><head><meta charset="utf-8"></head><body style="margin:0;padding:0;font-family:${font};font-size:${size};color:${color};">${html}</body></html>`;
}

export function stripReplyPrefix(subject: string): string {
  return subject.replace(/^(re|fwd|fw):\s*/i, "").trim();
}

export function parseRecipientList(input: string): string[] {
  return input
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}
