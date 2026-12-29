/**
 * Larger text on a phone: no accounts page is wider than a 320px screen at 150% or 200% (the browser's own text size), so
 * nothing is read by scrolling sideways, no tab, button or title is broken inside a word, and an Arabic page does not open scrolled away from its start.
 * Pictures: apps/admin/hydration-shots/width-*.png.
 */
import { devices, expect, test } from "@playwright/test";

const ADMIN = ["dashboard", "users", "invites", "roles", "role", "sessions", "clients", "audit", "moderation", "moderation-request", "themes", "theme", "deleted", "release-notes", "security", "signing-keys", "account-events", "passkeys"];
const PAGES = [...ADMIN.map((name) => [name, `/admin/${name}?signedIn=1`]), ["profile", "/profile?"], ["profile-out", "/profile?signedOut=1"]] as const;

for (const text of [150, 200]) for (const lang of ["en", "ar"]) test(`no page is wider than the phone at ${text}%: ${lang}`, async ({ playwright, baseURL }, info) => {
  test.skip(info.project.name !== "chromium", "only Chrome takes the reader's text size as a setting");
  test.setTimeout(180_000);
  const { defaultBrowserType: _type, ...device } = devices["Pixel 7"];
  const browser = await playwright.chromium.launch({ args: [`--blink-settings=defaultFontSize=${(16 * text) / 100}`] });
  try {
    const context = await browser.newContext({ ...device, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "dark", baseURL, viewport: { width: 320, height: 740 } });
    const page = await context.newPage();
    const problems: string[] = [];
    for (const [name, path] of PAGES) {
      await page.goto(`${path}&lang=${lang}`);
      await expect(page.locator(".aun-header .aun-brand:visible").first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      const over = await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const root = document.documentElement;
        const edge = document.querySelector(".aun-header")!.getBoundingClientRect();
        const words: string[] = [];
        const walk = document.createTreeWalker(document.querySelector("main")!, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(node);
          const r = range.getBoundingClientRect();
          if (r.width > 1 && (r.right > edge.right + 1 || r.left < edge.left - 1)) words.push(`«${node.textContent!.trim().slice(0, 30)}» ${Math.round(r.left - edge.left)}..${Math.round(r.right - edge.left)}`);
        }
        const badges = [...document.querySelectorAll<HTMLElement>('main .inline-flex[class~="py-0.5"]')].filter((b) => b.getClientRects().length && b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent!.trim());
        // a word of a tab, a button, a title or a permission's name stands whole on one line
        const broken: string[] = [];
        for (const part of document.querySelectorAll('main :is([role="tab"], button, h1, h2, h3, [data-permission-name])')) {
          const texts = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
          for (let node = texts.nextNode(); node; node = texts.nextNode()) for (const word of node.textContent!.matchAll(/[^\s:@.\/-]+/g)) {
            const range = document.createRange();
            range.setStart(node, word.index);
            range.setEnd(node, word.index + word[0].length);
            const lines = [...range.getClientRects()].filter((r) => r.width > 0);
            if (lines.some((r) => r.top > lines[0].top + lines[0].height / 2)) broken.push(word[0]);
          }
        }
        return { broken: [...new Set(broken)], by: root.scrollWidth - root.clientWidth, words: words.slice(0, 5), badges };
      });
      if (over.badges.length) problems.push(`${name}: words run out of a badge: ${over.badges.join(", ")}`);
      if (over.broken.length) problems.push(`${name}: broken inside a word: ${over.broken.join(", ")}`);
      if (over.by > 0) problems.push(`${name}: ${over.by}px too wide ${over.words.join(", ")}`);
      await page.screenshot({ path: `apps/admin/hydration-shots/width-${name}-${lang}-text${text}.png`, fullPage: true });
    }
    expect(problems).toEqual([]);
  } finally {
    await browser.close();
  }
});
