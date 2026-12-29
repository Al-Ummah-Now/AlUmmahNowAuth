/**
 * Larger text on a phone: no accounts page or dialog is wider than a 320px screen at 150% or 200% (the browser's own text
 * size), so nothing is read by scrolling sideways, no tab, button or title is broken inside a word, and an Arabic page does
 * not open scrolled away from its start. A dialog stays on the screen whole and scrolls when it is taller.
 * In the Arabic dialogs, also at the normal text size, the quote marks and brackets around a name stand on its two sides.
 * Pictures: apps/admin/hydration-shots/width-*.png and dialog-*.png.
 */
import { devices, expect, test, type BrowserType, type Page } from "@playwright/test";

const ADMIN = ["dashboard", "users", "invites", "roles", "role", "sessions", "clients", "audit", "moderation", "moderation-request", "themes", "theme", "deleted", "release-notes", "security", "signing-keys", "account-events", "passkeys"];
const admin = (name: string) => [name, `/admin/${name}?signedIn=1`] as const;
const DELETION = ["ready", "started", "reauth", "out", "done"].map((state) => [`delete-account-${state}`, `/delete-account?state=${state}`] as const);
const PAGES = [...ADMIN.map(admin), ["profile", "/profile?"], ["profile-out", "/profile?signedOut=1"], ...DELETION] as const;

/** What is wrong with the shown page, or with the open dialog. */
async function flaws(page: Page, dialog = false): Promise<string[]> {
  return page.evaluate(async (inDialog) => {
    await document.fonts.ready;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    const out: string[] = [];
    const root = inDialog ? [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')].filter((d) => d.getClientRects().length).at(-1)! : document.querySelector("main")!;
    const edge = (inDialog ? root : document.querySelector(".aun-header")!).getBoundingClientRect();
    const box = inDialog ? root : document.documentElement;
    const by = box.scrollWidth - box.clientWidth;
    const texts = (of: Element) => {
      const walk = document.createTreeWalker(of, NodeFilter.SHOW_TEXT, (n) => (n.parentElement!.closest(".sr-only, .visually-hidden, option") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT));
      const nodes: Node[] = [];
      for (let node = walk.nextNode(); node; node = walk.nextNode()) nodes.push(node);
      return nodes;
    };
    const rect = (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const outside = (node: Node, r: DOMRect) => {
      const t = rect(node);
      return t.width > 1 && (t.right > r.right + 1 || t.left < r.left - 1);
    };
    const name = (node: Node) => `«${node.textContent!.trim().slice(0, 30)}»`;
    const words = texts(root).filter((node) => outside(node, edge)).map(name);
    if (by > 0 || (inDialog && words.length)) out.push(`${by}px too wide ${words.slice(0, 5).join(", ")}`);
    if (inDialog && (edge.left < 0 || edge.right > innerWidth || edge.top < 0 || edge.bottom > innerHeight))
      out.push(`dialog runs off the screen: ${[edge.left, edge.top, edge.right, edge.bottom].map(Math.round)} of ${innerWidth}x${innerHeight}`);
    const boxes = [...root.querySelectorAll<HTMLElement>('.inline-flex[class~="py-0.5"], button, a.btn')].filter((b) => b.getClientRects().length && texts(b).some((node) => outside(node, b.getBoundingClientRect())));
    if (boxes.length) out.push(`words run out of a badge or button: ${boxes.map((b) => b.textContent!.trim()).join(", ")}`);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const small = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"], input[type="radio"]')].filter((b) => {
      const r = b.getBoundingClientRect();
      return r.width > 1 && Math.min(r.width, r.height) < rem - 0.5;
    });
    if (small.length && !matchMedia("(min-width: 20rem)").matches) out.push(`${small.length} checkboxes smaller than the text: ${small[0].name || small[0].id || small[0].getAttribute("aria-label")}`);
    // a word of a tab, a button, a title, a label or a permission's name stands whole on one line
    const broken = new Set<string>();
    for (const part of root.querySelectorAll(':is([role="tab"], button, .btn, h1, h2, h3, label, [data-permission-name])')) {
      for (const node of texts(part)) for (const word of node.textContent!.matchAll(/[^\s:@./_-]+/g)) {
        if (/\S*@\S*/.exec(node.textContent!)?.[0].includes(word[0])) continue; // an email address may break anywhere
        const range = document.createRange();
        range.setStart(node, word.index);
        range.setEnd(node, word.index + word[0].length);
        const lines = [...range.getClientRects()].filter((r) => r.width > 0);
        if (lines.some((r) => r.top > lines[0].top + lines[0].height / 2)) broken.add(word[0]);
      }
    }
    // in a right-to-left sentence, the marks around a name stand on its outer sides: the opening one right, the closing one left
    if (getComputedStyle(root).direction === "rtl") for (const node of texts(root)) {
      const at = (from: number, to: number) => {
        const range = document.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        return [...range.getClientRects()].filter((r) => r.width > 0);
      };
      for (const m of node.textContent!.matchAll(/«[^«»]+»|\(\u2068[^()]+\)/g)) {
        const end = m.index + m[0].length;
        const [open, close, inside] = [at(m.index, m.index + 1)[0], at(end - 1, end)[0], at(m.index + 1, end - 1)];
        if (!open || !close) continue;
        const beside = (mark: DOMRect) => inside.filter((r) => Math.abs(r.top - mark.top) < mark.height / 2);
        if (beside(open).some((r) => r.right > open.left + 1) || beside(close).some((r) => r.left < close.right - 1)) out.push(`marks not around the name: ${m[0]}`);
      }
    }
    if (broken.size) out.push(`broken inside a word: ${[...broken].join(", ")}`);
    return out;
  }, dialog);
}

/** The dialogs each page opens (one per kind of button). */
const DIALOGS: Record<string, number> = {
  users: 4, invites: 1, roles: 1, role: 4, sessions: 1, themes: 2, deleted: 2, security: 1, "signing-keys": 1, passkeys: 1,
  "clients-change": 7, profile: 2, "delete-account-ready": 1,
};

for (const text of [100, 150, 200]) for (const lang of ["en", "ar"]) {
  const phone = async (chromium: BrowserType, baseURL: string | undefined, look: (page: Page) => Promise<void>) => {
    const { defaultBrowserType: _type, ...device } = devices["Pixel 7"];
    const browser = await chromium.launch({ args: [`--blink-settings=defaultFontSize=${(16 * text) / 100}`] });
    try {
      const context = await browser.newContext({ ...device, deviceScaleFactor: 1, reducedMotion: "reduce", colorScheme: "dark", baseURL, viewport: { width: 320, height: 740 } });
      await look(await context.newPage());
    } finally {
      await browser.close();
    }
  };

  // at the normal text size only the Arabic dialogs: a name's quote marks and brackets
  if (text === 100 && lang === "en") continue;

  if (text > 100) test(`no page is wider than the phone at ${text}%: ${lang}`, async ({ playwright, baseURL }, info) => {
    test.skip(info.project.name !== "chromium", "only Chrome takes the reader's text size as a setting");
    test.setTimeout(180_000);
    await phone(playwright.chromium, baseURL, async (page) => {
      const problems: string[] = [];
      for (const [name, path] of PAGES) {
        await page.goto(`${path}&lang=${lang}`);
        await expect(page.locator(".aun-header .aun-brand:visible").first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        problems.push(...(await flaws(page)).map((flaw) => `${name}: ${flaw}`));
        await page.screenshot({ path: `apps/admin/hydration-shots/width-${name}-${lang}-text${text}.png`, fullPage: true });
      }
      expect(problems).toEqual([]);
    });
  });

  test(`every dialog stays on the phone at ${text}%: ${lang}`, async ({ playwright, baseURL }, info) => {
    test.skip(info.project.name !== "chromium", "only Chrome takes the reader's text size as a setting");
    test.setTimeout(300_000);
    await phone(playwright.chromium, baseURL, async (page) => {
      const problems: string[] = [];
      const opened: Record<string, number> = {};
      const dialog = page.locator('[role="dialog"]:visible, [role="alertdialog"]:visible, dialog[open]');
      const shoot = async (name: string, n: number) => {
        problems.push(...(await flaws(page, true)).map((flaw) => `${name} ${n}: ${flaw}`));
        const file = `apps/admin/hydration-shots/dialog-${name}-${n}-${lang}-text${text}`;
        await page.screenshot({ path: `${file}.png` });
        const more = await dialog.last().evaluate((d) => {
          const taller = d.scrollHeight > d.clientHeight + 1;
          d.scrollTop = d.scrollHeight;
          return taller;
        });
        if (more) await page.screenshot({ path: `${file}-end.png` });
      };
      const pages = [...ADMIN.filter((name) => name !== "clients"), "clients-change"].map(admin);
      for (const [name, path] of [...pages, ["profile", "/profile?"] as const, DELETION[0]]) {
        const open = async () => {
          await page.goto(`${path}&lang=${lang}`);
          await page.waitForLoadState("networkidle");
          if (path.startsWith("/admin/")) await page.waitForFunction(() => (window as unknown as { __hydrated?: boolean }).__hydrated === true);
          // the filter that offers "Translate missing"
          if (name === "clients-change") {
            await page.locator("main button[aria-pressed]").nth(1).click();
            await expect(page.locator("main button[aria-pressed] ~ button:not([aria-pressed])")).toBeVisible();
          }
        };
        await open();
        // one button of each kind: its icon and its words, the row's own name left out
        const buttons = page.locator('main button:visible:enabled:not([aria-expanded], [aria-pressed], [role], [type="submit"])');
        const kinds = await buttons.evaluateAll((all) => {
          const seen = new Set<string>();
          return all.flatMap((b, i) => {
            const kind = `${b.querySelector("svg")?.getAttribute("class") ?? ""}|${b.textContent!.trim()}`;
            return seen.has(kind) ? [] : (seen.add(kind), [i]);
          });
        });
        let n = 0;
        for (const i of kinds) {
          if (i !== kinds[0]) await open();
          await buttons.nth(i).click();
          if (!(await dialog.last().waitFor({ timeout: 500 }).then(() => true, () => false))) continue;
          await expect(dialog.last().locator(".animate-spin")).toHaveCount(0);
          await shoot(name, ++n);
          // a confirmation opened from inside the dialog (a person's roles)
          const inner = dialog.last().locator("button.h-8.w-8");
          if (await inner.count()) {
            await inner.first().click();
            await expect(dialog).toHaveCount(2);
            await shoot(name, ++n);
          }
          // the new secret, after its confirmation
          if (name === "clients-change" && (await dialog.last().evaluate((d) => d.tagName)) === "DIALOG") {
            await dialog.last().locator("button").last().click();
            if (await page.locator('[role="dialog"] code').waitFor({ timeout: 1500 }).then(() => true, () => false)) await shoot(name, ++n);
          }
        }
        if (n) opened[name] = n;
      }
      expect(problems).toEqual([]);
      expect(opened).toEqual(DIALOGS);
    });
  });
}
