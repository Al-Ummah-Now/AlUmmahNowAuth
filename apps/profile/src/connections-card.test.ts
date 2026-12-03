import { describe, expect, it } from "vitest";
import { renderHomePage } from "./page";
import { MESSAGES } from "./i18n";

const base = {
  apps: [],
  user: { id: "u1", email: "amina@example.com", roles: [] },
  authServerUrl: "https://auth.qa.alummahnow.net",
  appUrl: "https://profile.auth.qa.alummahnow.net",
  clientId: "client",
  environment: "qa",
};

/**
 * "Connected apps and agents" (wiki AUN-AGENTS §8.3): the card starts hidden and appears once Auth
 * answers; while agent access is off (404) it never shows. Revoke goes through the in-page dialog.
 */
describe("account hub: connected apps and agents", () => {
  it.each(["en", "ar"] as const)("renders the hidden card with its copy (%s)", (locale) => {
    const t = MESSAGES[locale];
    const html = renderHomePage({ ...base, locale, path: locale === "ar" ? "/?lang=ar" : "/" });
    expect(html).toMatch(/<section class="profile-card connections-card" id="connections" aria-labelledby="connectionsHeading" hidden>/);
    expect(html).toContain(t.connectionsHeading);
    expect(html).toContain(t.connectionsEmpty);
    expect(html).toContain("if (status === 404) { document.getElementById('connections').hidden = true; return; }");
    expect(html).toContain("askToConfirm(T.connectionRevokeTitle");
    expect(html).not.toMatch(/\bconfirm\(|\balert\(|\bprompt\(/);
  });

  it("the Arabic copy has no Latin letters or ASCII digits", () => {
    for (const [key, value] of Object.entries(MESSAGES.ar)) {
      if (!key.startsWith("connection")) continue;
      expect(String(value).replace(/\{[a-z]+\}/g, ""), key).not.toMatch(/[A-Za-z0-9]/);
    }
  });
});
