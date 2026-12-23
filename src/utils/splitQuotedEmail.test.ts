/**
 * Unit test suite for `splitQuotedEmail` covering all 5 required cases:
 *  1. Outlook `<hr>` + `<p><b>From:</b>...<b>Sent:</b>...<b>To:</b>...<b>Subject:</b>...</p>`
 *  2. Outlook `<div id="divRplyFwdMsg">`
 *  3. Separate sibling `<div>` lines for `From:`, `Sent:`, `To:`, `Cc:`, `Subject:`
 *  4. Gmail `.gmail_quote`
 *  5. Forward with no top text (must NOT collapse into blank body)
 *
 * Run inside any DOM-enabled test runner (e.g., Vitest + jsdom / happy-dom).
 */
import { splitQuotedEmail } from "./splitQuotedEmail";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(`Assertion failed: ${message}`);
}

export function runSplitQuotedEmailTests() {
  // 1. Classic Outlook <hr> + <p><b>From:</b>...
  {
    const html = `
      <div><p>Thanks for the update! See you tomorrow.</p><p>Best,<br>Hateem</p></div>
      <hr>
      <p><b>From:</b> Alice &lt;alice@example.com&gt;<br>
         <b>Sent:</b> Monday, December 22, 2026 10:00 AM<br>
         <b>To:</b> Hateem &lt;hateem@example.com&gt;<br>
         <b>Subject:</b> Meeting</p>
      <p>Previous message body here.</p>
    `;
    const res = splitQuotedEmail(html);
    assert(res.quotedHtml !== null, "Case 1: expected quotedHtml");
    assert(res.mainHtml.includes("Thanks for the update"), "Case 1: mainHtml keeps reply");
    assert(res.mainHtml.includes("Hateem"), "Case 1: mainHtml keeps signature");
    assert(!res.mainHtml.includes("<hr"), "Case 1: dangling <hr> moved into quote");
    assert(res.quotedHtml!.includes("Previous message body"), "Case 1: quote keeps body");
  }

  // 2. Outlook <div id="divRplyFwdMsg">
  {
    const html = `
      <div>Got it, working on this now.</div>
      <div id="appendonsend"></div>
      <hr>
      <div id="divRplyFwdMsg"><b>From:</b> Bob &lt;bob@example.com&gt;</div>
      <div>Original thread content.</div>
    `;
    const res = splitQuotedEmail(html);
    assert(res.quotedHtml !== null, "Case 2: expected quotedHtml");
    assert(res.mainHtml.includes("Got it"), "Case 2: mainHtml keeps reply");
    assert(!res.mainHtml.includes("divRplyFwdMsg"), "Case 2: wrapper moved into quote");
    assert(res.quotedHtml!.includes("Original thread content"), "Case 2: quote keeps thread");
  }

  // 3. Separate sibling <div> lines for From:, Sent:, To:, Cc:, Subject:
  {
    const html = `
      <div>Sounds good!</div>
      <div><br></div>
      <div>From: Carol &lt;carol@example.com&gt;</div>
      <div>Sent: Tuesday, December 23, 2026 9:00 AM</div>
      <div>To: Hateem &lt;hateem@example.com&gt;</div>
      <div>Cc: Team &lt;team@example.com&gt;</div>
      <div>Subject: Re: Budget</div>
      <div>Earlier email body.</div>
    `;
    const res = splitQuotedEmail(html);
    assert(res.quotedHtml !== null, "Case 3: expected quotedHtml");
    assert(res.mainHtml.includes("Sounds good"), "Case 3: mainHtml keeps reply");
    assert(!res.mainHtml.includes("carol@example.com"), "Case 3: From div moved to quote");
    assert(res.quotedHtml!.includes("Earlier email body"), "Case 3: quote keeps earlier body");
  }

  // 4. Gmail .gmail_quote
  {
    const html = `
      <div>Yes, confirmed for 3 PM.</div>
      <div class="gmail_quote">
        <div class="gmail_attr">On Mon, Dec 22, 2026 Alice wrote:</div>
        <blockquote class="gmail_quote">Are we still on for 3 PM?</blockquote>
      </div>
    `;
    const res = splitQuotedEmail(html);
    assert(res.quotedHtml !== null, "Case 4: expected quotedHtml");
    assert(res.mainHtml.includes("Yes, confirmed"), "Case 4: mainHtml keeps reply");
    assert(res.quotedHtml!.includes("still on for 3 PM"), "Case 4: quote keeps blockquote");
  }

  // 5. Pure forward with NO top intro text (must NOT collapse into blank body)
  {
    const html = `
      <hr>
      <p><b>From:</b> Dave &lt;dave@example.com&gt;<br>
         <b>Sent:</b> Monday, December 22, 2026 2:00 PM<br>
         <b>To:</b> Hateem &lt;hateem@example.com&gt;<br>
         <b>Subject:</b> Invoice</p>
      <p>Please find the invoice attached.</p>
    `;
    const res = splitQuotedEmail(html);
    assert(res.quotedHtml === null, "Case 5: must NOT collapse pure forward");
    assert(res.mainHtml.includes("Please find the invoice attached"), "Case 5: keeps body visible");
  }

  return 5;
}

import { describe, it, expect } from "vitest";
describe("splitQuotedEmail", () => {
  it("passes all 5 Outlook/Gmail/forward quote splitting cases", () => {
    expect(runSplitQuotedEmailTests()).toBe(5);
  });
});
