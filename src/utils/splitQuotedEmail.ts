export interface SplitEmailResult {
  mainHtml: string;
  quotedHtml: string | null;
}

const EXPLICIT_QUOTE_SELECTORS = [
  "#divRplyFwdMsg",
  "#appendonsend",
  ".OutlookMessageHeader",
  ".gmail_quote",
  ".gmail_quote_container",
  ".yahoo_quoted",
  'blockquote[type="cite"]',
];

const HEADER_FIELDS = ["sent:", "date:", "to:", "cc:", "subject:"];

function isDividerOrEmptySpacer(node: Node | null): boolean {
  if (!node) return false;
  if (node.nodeType === 3) {
    // Text node: only whitespace / nbsp
    return (node.textContent || "").replace(/\u00a0/g, " ").trim().length === 0;
  }
  if (node.nodeType !== 1) return false;
  const el = node as HTMLElement;
  const tag = el.tagName;

  if (tag === "HR" || tag === "BR") return true;

  // Border-top divider div/p
  const style = (el.getAttribute("style") || "").toLowerCase();
  const hasBorderTop = /border-top\s*:/.test(style) && !/border-top\s*:\s*none/.test(style);
  const text = (el.textContent || "").replace(/\u00a0/g, " ").trim();
  if (hasBorderTop && text.length === 0) return true;

  // 1x1 tracking pixel wrapper
  const imgs = el.querySelectorAll("img");
  if (text.length === 0 && imgs.length > 0) {
    const allTiny = Array.from(imgs).every((img) => {
      const w = Number(img.getAttribute("width") || "0");
      const h = Number(img.getAttribute("height") || "0");
      const alt = (img.getAttribute("alt") || "").toLowerCase();
      return (w > 0 && w <= 2) || (h > 0 && h <= 2) || alt.includes("__tpx__");
    });
    if (allTiny) return true;
  }

  // Pure empty spacer <p>/<div>
  if ((tag === "P" || tag === "DIV") && text.length === 0 && imgs.length === 0) {
    return true;
  }

  return false;
}

function countHeaderKeywords(text: string): number {
  const lower = text.toLowerCase();
  let count = 0;
  for (const field of HEADER_FIELDS) {
    if (lower.includes(field)) count++;
  }
  return count;
}

function hasMeaningfulContent(root: HTMLElement): boolean {
  const text = (root.textContent || "").replace(/\u00a0/g, " ").trim();
  if (text.length >= 2) return true;
  const imgs = Array.from(root.querySelectorAll("img"));
  return imgs.some((img) => {
    const w = Number(img.getAttribute("width") || "0");
    const h = Number(img.getAttribute("height") || "0");
    const alt = (img.getAttribute("alt") || "").toLowerCase();
    return !(w > 0 && w <= 2) && !(h > 0 && h <= 2) && !alt.includes("__tpx__");
  });
}

function findDocumentOrderIndex(root: HTMLElement, target: Node): number {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
  let idx = 0;
  let curr = walker.nextNode();
  while (curr) {
    if (curr === target) return idx;
    idx++;
    curr = walker.nextNode();
  }
  return Number.MAX_SAFE_INTEGER;
}

function findSplitCandidate(doc: Document): Element | null {
  const candidates: Element[] = [];

  // Rule 1: Explicit email client wrappers
  for (const sel of EXPLICIT_QUOTE_SELECTORS) {
    const el = doc.body.querySelector(sel);
    if (el) candidates.push(el);
  }

  // Rule 2: Classic Outlook / Exchange `From:` header sequence
  const blockEls = Array.from(doc.body.querySelectorAll("div, p, table, blockquote"));
  for (const el of blockEls) {
    const text = (el.textContent || "").replace(/\u00a0/g, " ").trim();
    if (!/^from:\s+/i.test(text)) continue;

    // Avoid matching a huge outer wrapper <div> that merely starts with the entire email
    if (text.length > 2000) continue;

    let matchCount = countHeaderKeywords(text);
    if (matchCount < 2) {
      // Inspect next 1..6 sibling elements
      let sib: Element | null = el.nextElementSibling;
      let checked = 0;
      while (sib && checked < 6) {
        const sibText = (sib.textContent || "").replace(/\u00a0/g, " ").trim();
        matchCount += countHeaderKeywords(sibText);
        if (matchCount >= 2) break;
        sib = sib.nextElementSibling;
        checked++;
      }
    }

    if (matchCount >= 2) {
      candidates.push(el);
      break;
    }
  }

  // Rule 3: Plain attribution line "On ... wrote:"
  for (const el of blockEls) {
    const text = (el.textContent || "").replace(/\u00a0/g, " ").trim();
    if (/^on .+ wrote:\s*$/i.test(text) && text.length < 300) {
      const next = el.nextElementSibling;
      if (next) {
        candidates.push(el);
        break;
      }
    }
  }

  if (candidates.length === 0) return null;

  // Pick earliest match in document order
  candidates.sort(
    (a, b) => findDocumentOrderIndex(doc.body, a) - findDocumentOrderIndex(doc.body, b)
  );
  return candidates[0];
}

/**
 * Splits a sanitized email HTML body into `{ mainHtml, quotedHtml }` using DOMParser.
 * Collapses Outlook/Exchange/Gmail/Apple Mail quoted reply history cleanly behind a `...` pill,
 * while guarding against collapsing forwards that have no top intro text.
 */
export function splitQuotedEmail(rawHtml: string): SplitEmailResult {
  if (!rawHtml || !rawHtml.trim()) {
    return { mainHtml: rawHtml, quotedHtml: null };
  }

  const parser = new DOMParser();
  const doc = parser.parseFromString(rawHtml, "text/html");
  let splitNode: Node | null = findSplitCandidate(doc);
  if (!splitNode) {
    return { mainHtml: rawHtml, quotedHtml: null };
  }

  // Walk backwards over immediately preceding <hr>, border-top dividers, empty spacers, or tracking pixels
  while (splitNode.previousSibling && isDividerOrEmptySpacer(splitNode.previousSibling)) {
    splitNode = splitNode.previousSibling;
  }

  // Slice splitNode and every following sibling — and trailing siblings of parent wrappers up to body
  const quoteContainer = doc.createElement("div");

  let currentStart: Node | null = splitNode;
  while (currentStart && currentStart.parentNode && currentStart !== doc.body) {
    const parent: Node = currentStart.parentNode;
    let nodeToMove: Node | null = currentStart;
    const batch: Node[] = [];
    while (nodeToMove) {
      const next: Node | null = nodeToMove.nextSibling;
      batch.push(nodeToMove);
      nodeToMove = next;
    }
    for (const n of batch) {
      quoteContainer.appendChild(n);
    }
    if (parent === doc.body) break;
    currentStart = parent.nextSibling;
  }

  const quotedHtml = quoteContainer.innerHTML.trim();
  if (!quotedHtml) {
    return { mainHtml: rawHtml, quotedHtml: null };
  }

  // Edge case guard: if mainHtml has almost no visible text or images (e.g. pure forward), don't collapse!
  if (!hasMeaningfulContent(doc.body)) {
    return { mainHtml: rawHtml, quotedHtml: null };
  }

  return {
    mainHtml: doc.body.innerHTML,
    quotedHtml,
  };
}
