interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

const LAYOUT_TAGS = new Set([
  "BODY",
  "DIV",
  "TABLE",
  "THEAD",
  "TBODY",
  "TFOOT",
  "TR",
  "TD",
  "TH",
  "P",
  "SPAN",
  "SECTION",
  "ARTICLE",
  "BLOCKQUOTE",
]);

const TEXT_TAGS = new Set([
  "P",
  "DIV",
  "SPAN",
  "TD",
  "TH",
  "LI",
  "A",
  "FONT",
  "B",
  "STRONG",
  "I",
  "EM",
  "U",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "BLOCKQUOTE",
]);

const NAMED_COLORS: Record<string, string> = {
  black: "#000000",
  white: "#ffffff",
  navy: "#000080",
  darkblue: "#00008b",
  blue: "#0000ff",
  gray: "#808080",
  grey: "#808080",
  darkgray: "#a9a9a9",
  darkgrey: "#a9a9a9",
  dimgray: "#696969",
  dimgrey: "#696969",
  darkslategray: "#2f4f4f",
  darkslategrey: "#2f4f4f",
  charcoal: "#333333",
  silver: "#c0c0c0",
  whitesmoke: "#f5f5f5",
  snow: "#fffafa",
  ivory: "#fffff0",
  linen: "#faf0e6",
  aliceblue: "#f0f8ff",
  ghostwhite: "#f8f8ff",
  maroon: "#800000",
  darkred: "#8b0000",
  green: "#008000",
  darkgreen: "#006400",
  purple: "#800080",
  teal: "#008080",
};

function parseCssColor(raw: string | null | undefined): RGBA | null {
  if (!raw) return null;
  const s = raw.trim().toLowerCase();
  if (!s || s === "transparent" || s === "inherit" || s === "initial" || s === "currentcolor") {
    return null;
  }
  const mapped = NAMED_COLORS[s] ?? s;

  if (mapped.startsWith("#")) {
    const hex = mapped.slice(1);
    if (hex.length === 3) {
      return {
        r: parseInt(hex[0] + hex[0], 16),
        g: parseInt(hex[1] + hex[1], 16),
        b: parseInt(hex[2] + hex[2], 16),
        a: 1,
      };
    }
    if (hex.length === 6) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
    if (hex.length === 8) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  const rgbMatch = mapped.match(
    /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/
  );
  if (rgbMatch) {
    return {
      r: Math.min(255, Math.max(0, Number(rgbMatch[1]))),
      g: Math.min(255, Math.max(0, Number(rgbMatch[2]))),
      b: Math.min(255, Math.max(0, Number(rgbMatch[3]))),
      a: rgbMatch[4] !== undefined ? Math.min(1, Math.max(0, Number(rgbMatch[4]))) : 1,
    };
  }
  return null;
}

function relativeLuminance({ r, g, b }: RGBA): number {
  const toLinear = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function rgbToHsl({ r, g, b }: RGBA): { h: number; s: number; l: number } {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;

  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    switch (max) {
      case rn:
        h = (gn - bn) / d + (gn < bn ? 6 : 0);
        break;
      case gn:
        h = (bn - rn) / d + 2;
        break;
      case bn:
        h = (rn - gn) / d + 4;
        break;
    }
    h *= 60;
  }
  return { h, s, l };
}

function hslToHex(h: number, s: number, l: number): string {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (h < 60) {
    rp = c;
    gp = x;
  } else if (h < 120) {
    rp = x;
    gp = c;
  } else if (h < 180) {
    gp = c;
    bp = x;
  } else if (h < 240) {
    gp = x;
    bp = c;
  } else if (h < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }
  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(rp)}${toHex(gp)}${toHex(bp)}`;
}

const DARK_CARD_BG: RGBA = { r: 36, g: 36, b: 36, a: 1 }; // #242424

/**
 * Hides 1x1 / tiny tracking pixels when remote images are blocked so no broken image icon appears.
 */
export function hideTrackingPixelsAndBlockRemoteImages(html: string, allowRemoteImages: boolean): string {
  if (allowRemoteImages) return html;
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    const alt = (img.getAttribute("alt") || "").toLowerCase();
    const wAttr = Number(img.getAttribute("width") || "0");
    const hAttr = Number(img.getAttribute("height") || "0");
    const isTinyPixel =
      (wAttr > 0 && wAttr <= 2) ||
      (hAttr > 0 && hAttr <= 2) ||
      alt.includes("__tpx__");

    if (isTinyPixel) {
      img.setAttribute("style", "display:none !important;");
      img.removeAttribute("src");
      return;
    }

    if (/^https?:\/\//i.test(src)) {
      img.setAttribute("data-blocked-src", src);
      img.setAttribute("src", "");
      if (!alt) img.setAttribute("alt", "[Blocked remote image]");
    }
  });
  return doc.body.innerHTML;
}

/**
 * Deterministic DOM luminance remapper for Outlook-style Dark Reading Mode.
 * Never uses `filter: invert()`. Preserves photos, logos, and saturated CTA buttons.
 */
export function adaptHtmlForDarkMode(html: string): string {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");

  // Track preserved non-transparent backgrounds per element for text contrast check
  const preservedBg = new WeakMap<Element, RGBA>();

  const getEffectiveBg = (el: Element): RGBA => {
    let curr: Element | null = el;
    while (curr) {
      const bg = preservedBg.get(curr);
      if (bg) return bg;
      curr = curr.parentElement;
    }
    return DARK_CARD_BG;
  };

  // Pass 1: Normalize opaque high-luminance backgrounds on layout wrappers to transparent
  const allEls = Array.from(doc.body.querySelectorAll("*"));
  for (const el of allEls) {
    if (el.tagName === "IMG") continue;
    const htmlEl = el as HTMLElement;
    const rawBg =
      htmlEl.style.backgroundColor ||
      el.getAttribute("bgcolor") ||
      (htmlEl.style.background && !htmlEl.style.background.includes("url(")
        ? htmlEl.style.background.split(/\s+/)[0]
        : null);

    const parsedBg = parseCssColor(rawBg);
    if (!parsedBg || parsedBg.a < 0.5) continue;

    const lum = relativeLuminance(parsedBg);
    const { s } = rgbToHsl(parsedBg);

    if (lum > 0.75 && s < 0.25 && LAYOUT_TAGS.has(el.tagName)) {
      // Strip blinding white / near-white wrapper background so it blends into #242424
      htmlEl.style.setProperty("background-color", "transparent", "important");
      if (htmlEl.style.background && !htmlEl.style.background.includes("url(")) {
        htmlEl.style.setProperty("background", "transparent", "important");
      }
      el.removeAttribute("bgcolor");
    } else if (lum > 0.85 && s < 0.15) {
      htmlEl.style.setProperty("background-color", "transparent", "important");
      el.removeAttribute("bgcolor");
    } else {
      // Preserve intentional saturated/accent button or badge background
      preservedBg.set(el, parsedBg);
    }
  }

  // Pass 2: Remap dark text colors sitting on the dark #242424 surface
  for (const el of allEls) {
    if (el.tagName === "IMG" || !TEXT_TAGS.has(el.tagName)) continue;
    const htmlEl = el as HTMLElement;
    const rawColor = htmlEl.style.color || el.getAttribute("color");
    const parsedColor = parseCssColor(rawColor);
    if (!parsedColor) continue;

    const effBg = getEffectiveBg(el);
    const bgLum = relativeLuminance(effBg);

    // Only remap text sitting on a dark background (skip text inside preserved light boxes)
    if (bgLum >= 0.35) continue;

    const textLum = relativeLuminance(parsedColor);
    const { h, s, l } = rgbToHsl(parsedColor);

    if (textLum < 0.25) {
      if (s < 0.22) {
        // Dark neutral (black, #111, #222, #333, #444) -> crisp light text
        const remapped = l < 0.18 ? "#f3f3f3" : "#d4d4d8";
        htmlEl.style.setProperty("color", remapped, "important");
        el.removeAttribute("color");
      } else {
        // Dark saturated accent (e.g. #0f4c81, #1d4ed8, #2b579a) -> keep hue, boost lightness to 68-75%
        const boostedL = Math.max(0.68, Math.min(0.75, l + 0.42));
        const boostedS = Math.min(0.88, Math.max(0.55, s));
        htmlEl.style.setProperty("color", hslToHex(h, boostedS, boostedL), "important");
        el.removeAttribute("color");
      }
    }
  }

  return doc.body.innerHTML;
}
