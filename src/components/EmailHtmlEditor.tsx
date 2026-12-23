import React, { useEffect, useImperativeHandle, useRef, forwardRef } from "react";
import DOMPurify from "dompurify";

export const EMAIL_ALLOWED_TAGS = [
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
  "td",
  "th",
  "colgroup",
  "col",
  "div",
  "span",
  "p",
  "br",
  "b",
  "strong",
  "i",
  "em",
  "u",
  "s",
  "strike",
  "sub",
  "sup",
  "a",
  "img",
  "ul",
  "ol",
  "li",
  "blockquote",
  "hr",
  "font",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
];

export const EMAIL_ALLOWED_ATTR = [
  "style",
  "width",
  "height",
  "cellpadding",
  "cellspacing",
  "border",
  "align",
  "valign",
  "bgcolor",
  "href",
  "target",
  "rel",
  "src",
  "alt",
  "title",
  "class",
  "colspan",
  "rowspan",
];

const EMAIL_URI_REGEXP =
  /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|cid|data):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i;

/**
 * Strips only Word/Outlook junk (`<meta>`, `<link>`, `<title>`, `<style>` blocks,
 * conditional comments, `<o:p>`, `mso-*` CSS properties) while strictly preserving
 * layout tables, attributes, inline styles, linked images, and base64 data URIs.
 */
export function cleanOutlookHtml(rawHtml: string): string {
  if (!rawHtml) return "";

  let html = rawHtml;

  // Remove conditional comments like <!--[if gte mso 9]>...<![endif]--> and regular HTML comments
  html = html.replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, "");
  html = html.replace(/<!--[\s\S]*?-->/g, "");

  // Extract <body> inner HTML if full HTML document was pasted
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*?)<\/body>/i);
  if (bodyMatch) {
    html = bodyMatch[1];
  }

  // Strip StartFragment / EndFragment markers
  html = html.replace(/<!--StartFragment-->|<!--EndFragment-->/gi, "");

  // Remove <meta>, <link>, <title>, <xml>, <style>...</style>
  html = html.replace(/<(style|xml|title)[^>]*>[\s\S]*?<\/\1>/gi, "");
  html = html.replace(/<(meta|link)[^>]*\/?>/gi, "");

  // Strip Office namespace wrapper tags like <o:p>...</o:p>, <v:...>, <w:...>
  html = html.replace(/<\/?[ovw]:[^>]*>/gi, "");

  // Remove mso-* CSS declarations inside style="..." attributes, preserving all other inline CSS
  html = html.replace(/style\s*=\s*(["'])([\s\S]*?)\1/gi, (_m, quote: string, css: string) => {
    const cleaned = css
      .split(";")
      .map((decl) => decl.trim())
      .filter((decl) => {
        if (!decl) return false;
        const prop = decl.split(":")[0]?.trim().toLowerCase() || "";
        return !prop.startsWith("mso-") && !prop.startsWith("-aw-");
      })
      .join("; ");
    return cleaned ? `style=${quote}${cleaned}${quote}` : "";
  });

  // Remove empty class="MsoNormal" style junk classes while keeping non-Mso classes
  html = html.replace(/class\s*=\s*(["'])(.*?)\1/gi, (_m, quote: string, classes: string) => {
    const kept = classes
      .split(/\s+/)
      .filter((c) => c && !/^mso/i.test(c))
      .join(" ");
    return kept ? `class=${quote}${kept}${quote}` : "";
  });

  // Sanitize strictly with DOMPurify preserving email layout tags, attributes, and data:image/*
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: EMAIL_ALLOWED_TAGS,
    ALLOWED_ATTR: EMAIL_ALLOWED_ATTR,
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur"],
    ALLOWED_URI_REGEXP: EMAIL_URI_REGEXP,
    KEEP_CONTENT: true,
  });
}

export function sanitizeEmailHtml(html: string): string {
  return DOMPurify.sanitize(html, {
    ALLOWED_TAGS: EMAIL_ALLOWED_TAGS,
    ALLOWED_ATTR: EMAIL_ALLOWED_ATTR,
    FORBID_TAGS: ["script", "iframe", "object", "embed", "form"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur"],
    ALLOWED_URI_REGEXP: EMAIL_URI_REGEXP,
    KEEP_CONTENT: true,
  });
}

export interface EmailHtmlEditorHandle {
  focus: () => void;
  execCommand: (command: string, value?: string) => void;
  applyFontFamily: (fontFamily: string) => void;
  applyFontSize: (fontSize: string) => void;
  insertLink: (url: string) => void;
  insertImageDataUri: (dataUri: string, alt?: string) => void;
  insertHtmlAtCaret: (html: string) => void;
  clearFormatting: () => void;
  getHtml: () => string;
  getText: () => string;
  setHtml: (html: string) => void;
}

interface EmailHtmlEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
  minHeight?: number | string;
  defaultFontFamily?: string;
  defaultFontSize?: string;
  defaultTextColor?: string;
  className?: string;
  autoFocus?: boolean;
}

function insertHtmlIntoEditor(editor: HTMLElement, html: string) {
  editor.focus();
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0) {
    const range = sel.getRangeAt(0);
    if (editor.contains(range.commonAncestorContainer)) {
      range.deleteContents();
      const temp = document.createElement("div");
      temp.innerHTML = html;
      const frag = document.createDocumentFragment();
      let lastNode: Node | null = null;
      while (temp.firstChild) {
        lastNode = frag.appendChild(temp.firstChild);
      }
      range.insertNode(frag);
      if (lastNode) {
        range.setStartAfter(lastNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      return;
    }
  }
  // Fallback if selection wasn't inside the editor
  document.execCommand("insertHTML", false, html);
}

export const EmailHtmlEditor = forwardRef<EmailHtmlEditorHandle, EmailHtmlEditorProps>(
  (
    {
      value,
      onChange,
      placeholder,
      minHeight = 220,
      defaultFontFamily = "Calibri, Aptos, 'Segoe UI', Arial, sans-serif",
      defaultFontSize = "11pt",
      defaultTextColor = "#000000",
      className = "",
      autoFocus = false,
    },
    ref
  ) => {
    const editorRef = useRef<HTMLDivElement>(null);
    const lastEmittedRef = useRef<string>(value);

    // Sync external value changes without clobbering caret during typing
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      if (value !== lastEmittedRef.current) {
        el.innerHTML = value || "";
        lastEmittedRef.current = value || "";
      }
    }, [value]);

    // Initial mount hydration
    useEffect(() => {
      const el = editorRef.current;
      if (!el) return;
      el.innerHTML = value || "";
      lastEmittedRef.current = value || "";
      if (autoFocus) {
        el.focus();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(true);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const emitChange = () => {
      const el = editorRef.current;
      if (!el) return;
      const html = el.innerHTML;
      lastEmittedRef.current = html;
      onChange(html);
    };

    const runExec = (command: string, val?: string) => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      document.execCommand("styleWithCSS", false, "true");
      document.execCommand(command, false, val);
      emitChange();
    };

    const wrapSelectionWithStyle = (styleProp: "fontFamily" | "fontSize", cssVal: string) => {
      const el = editorRef.current;
      if (!el) return;
      el.focus();
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (range.collapsed) {
        const span = document.createElement("span");
        span.style[styleProp] = cssVal;
        span.innerHTML = "&#8203;";
        range.insertNode(span);
        range.setStart(span.firstChild!, 1);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      } else {
        const contents = range.extractContents();
        const span = document.createElement("span");
        span.style[styleProp] = cssVal;
        span.appendChild(contents);
        range.insertNode(span);
        range.selectNodeContents(span);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      emitChange();
    };

    useImperativeHandle(ref, () => ({
      focus: () => editorRef.current?.focus(),
      execCommand: (command, val) => runExec(command, val),
      applyFontFamily: (fontFamily) => wrapSelectionWithStyle("fontFamily", fontFamily),
      applyFontSize: (fontSize) => wrapSelectionWithStyle("fontSize", fontSize),
      insertLink: (url) => {
        const safeUrl = url.trim();
        if (!safeUrl) return;
        const normalized = /^(https?:|mailto:|tel:)/i.test(safeUrl)
          ? safeUrl
          : `https://${safeUrl}`;
        runExec("createLink", normalized);
      },
      insertImageDataUri: (dataUri, alt = "") => {
        const el = editorRef.current;
        if (!el) return;
        const imgHtml = `<img src="${dataUri}" alt="${alt.replace(/"/g, "&quot;")}" style="max-width:100%;height:auto;" />`;
        insertHtmlIntoEditor(el, imgHtml);
        emitChange();
      },
      insertHtmlAtCaret: (html) => {
        const el = editorRef.current;
        if (!el) return;
        const cleaned = sanitizeEmailHtml(html);
        insertHtmlIntoEditor(el, cleaned);
        emitChange();
      },
      clearFormatting: () => {
        runExec("removeFormat");
      },
      getHtml: () => editorRef.current?.innerHTML || "",
      getText: () => editorRef.current?.innerText || "",
      setHtml: (html: string) => {
        const el = editorRef.current;
        if (!el) return;
        el.innerHTML = html;
        lastEmittedRef.current = html;
        onChange(html);
      },
    }));

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      const el = editorRef.current;
      if (!el) return;

      const clipboard = e.clipboardData;
      if (!clipboard) return;

      // 1. Prefer HTML clipboard data (Outlook, Word, web signatures with tables & inline styles)
      const pastedHtml = clipboard.getData("text/html");
      if (pastedHtml && pastedHtml.trim().length > 0) {
        e.preventDefault();
        const cleaned = cleanOutlookHtml(pastedHtml);
        insertHtmlIntoEditor(el, cleaned);
        emitChange();
        return;
      }

      // 2. Check for raw image files/blobs in clipboard
      const items = Array.from(clipboard.items || []);
      const imageItems = items.filter((item) => item.type.startsWith("image/"));
      if (imageItems.length > 0) {
        e.preventDefault();
        imageItems.forEach((item) => {
          const file = item.getAsFile();
          if (!file) return;
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") {
              const imgHtml = `<img src="${reader.result}" style="max-width:100%;height:auto;" />`;
              insertHtmlIntoEditor(el, imgHtml);
              emitChange();
            }
          };
          reader.readAsDataURL(file);
        });
        return;
      }

      // 3. Fallback: plain text paste
      const plain = clipboard.getData("text/plain");
      if (plain) {
        e.preventDefault();
        const escaped = plain
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/\r?\n/g, "<br>");
        insertHtmlIntoEditor(el, escaped);
        emitChange();
      }
    };

    const isEmpty = !value || value === "<br>" || value.trim() === "";

    return (
      <div className="relative w-full h-full">
        {placeholder && isEmpty && (
          <div
            className="pointer-events-none select-none absolute top-3 left-3.5 text-[#8A8886]"
            style={{ fontFamily: defaultFontFamily, fontSize: defaultFontSize }}
          >
            {placeholder}
          </div>
        )}
        <div
          ref={editorRef}
          contentEditable
          suppressContentEditableWarning
          onInput={emitChange}
          onPaste={handlePaste}
          spellCheck
          style={{
            minHeight: typeof minHeight === "number" ? `${minHeight}px` : minHeight,
            fontFamily: defaultFontFamily,
            fontSize: defaultFontSize,
            color: defaultTextColor,
          }}
          className={`email-html-editor outline-none px-3.5 py-3 bg-white text-black leading-[1.45] break-words ${className}`}
        />
      </div>
    );
  }
);

EmailHtmlEditor.displayName = "EmailHtmlEditor";
