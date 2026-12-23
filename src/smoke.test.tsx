import React from "react";
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { runSplitQuotedEmailTests } from "./utils/splitQuotedEmail.test";
import { adaptHtmlForDarkMode } from "./utils/adaptDarkEmailHtml";
import { cleanOutlookHtml } from "./components/EmailHtmlEditor";
import { ErrorBoundary } from "./components/ErrorBoundary";

describe("KitMail Frontend Smoke Tests", () => {
  it("splitQuotedEmail handles Outlook, #divRplyFwdMsg, sibling divs, Gmail, and pure forwards", () => {
    const count = runSplitQuotedEmailTests();
    expect(count).toBe(5);
  });

  it("adaptHtmlForDarkMode remaps dark text, strips white wrappers, keeps blue CTA white text & images", () => {
    const raw = `
      <div style="background-color: #ffffff;">
        <p style="color: #000000;">Hello world</p>
        <a href="https://example.com" style="background-color: #0099e5; color: #ffffff;">Click Me</a>
        <img src="https://example.com/pic.png" width="48" height="48" />
      </div>
    `;
    const adapted = adaptHtmlForDarkMode(raw);
    expect(adapted).toContain("background-color: transparent");
    expect(adapted).toContain("color: rgb(243, 243, 243)");
    expect(adapted).toContain("#0099e5");
    expect(adapted).toContain("#ffffff");
    expect(adapted).toContain("https://example.com/pic.png");
  });

  it("cleanOutlookHtml preserves 2-column tables, circular avatars, linked icons and strips scripts", () => {
    const pasted = `
      <!--[if gte mso 9]><xml>junk</xml><![endif]-->
      <style>.MsoNormal{margin:0;}</style>
      <script>alert('xss')</script>
      <table border="0" cellpadding="0" cellspacing="0">
        <tr>
          <td><img src="data:image/png;base64,iVBORw0KGgo=" style="border-radius: 50%;" onerror="alert(1)" /></td>
          <td><a href="https://example.com"><img src="https://example.com/icon.png" width="20" /></a></td>
        </tr>
      </table>
    `;
    const clean = cleanOutlookHtml(pasted);
    expect(clean).toContain("<table");
    expect(clean).toContain("border-radius: 50%");
    expect(clean).toContain("data:image/png;base64,");
    expect(clean).toContain('href="https://example.com"');
    expect(clean).not.toContain("<script");
    expect(clean).not.toContain("onerror");
  });

  it("ErrorBoundary catches forced render crash and displays Reload view recovery UI", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const Crasher: React.FC = () => {
      throw new Error("Simulated malformed email crash");
    };
    render(
      <ErrorBoundary scope="Reading Pane">
        <Crasher />
      </ErrorBoundary>
    );
    expect(screen.getByText(/Could not display Reading Pane/i)).toBeTruthy();
    expect(screen.getByText(/Simulated malformed email crash/i)).toBeTruthy();
    expect(screen.getByRole("button", { name: /Reload view/i })).toBeTruthy();
    spy.mockRestore();
  });
});
