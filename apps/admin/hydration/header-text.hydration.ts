/**
 * The shared header with larger text on a phone (AlUmmahNow docs/design/NAV.md "Larger text"), on the admin and the
 * profile page: the bar keeps its size and holds fewer things. Nothing leaves the screen or touches, the logo is
 * whole, and language and light/dark are each in the bar or in the menu, never in both. At the normal size nothing
 * leaves the bar and no menu button is added.
 *
 * Chrome takes the reader's text size as its own setting, which also moves the rem breakpoints; WebKit has none here,
 * so it gets page zoom, which narrows the page by as much. Pictures: apps/admin/hydration-shots/.
 */
import { devices, expect, test, type Page } from "@playwright/test";

const WIDTHS = [320, 344, 360, 390, 430, 600];
const PAGES = [
  { name: "admin", path: "/admin/dashboard?signedIn=1", menu: true, last: "account" },
  { name: "profile", path: "/profile?", menu: false, last: "account" },
  { name: "profile-out", path: "/profile?signedOut=1", menu: false, last: "signIn" },
];

const measure = (page: Page) => page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  const header = document.querySelector<HTMLElement>(".aun-header")!;
  const shown = (e: Element | null | undefined): e is HTMLElement => !!e && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const controls = { menu: ".aun-menu-btn", logo: ".aun-brand", lang: ".aun-lang", mode: ".aun-mode", account: ".aun-acct-btn", signIn: ".aun-signin" };
  // from the header's own edge: the page under it may be wider than the screen at 200% (as before this menu), and in
  // Arabic it then opens scrolled sideways, the header with it
  const edge = header.getBoundingClientRect();
  const bar = Object.entries(controls).flatMap(([name, selector]) => {
    const el = [...header.querySelectorAll(selector)].find(shown);
    if (!el) return [];
    const r = el.getBoundingClientRect();
    return [{ name, left: r.left - edge.left, right: r.right - edge.left, height: r.height, cut: name !== "logo" && el.scrollWidth > el.clientWidth + 1 }];
  }).sort((a, b) => a.left - b.left);
  // The menu is closed: a row is in it when neither it nor the group that holds it is taken away
  const menu = ["mode", "lang"].filter((name) => {
    const row = document.querySelector(`.aun-more-${name}`)!;
    return getComputedStyle(row).display !== "none";
  });
  return {
    bar, menu, width: document.documentElement.clientWidth, headerWidth: edge.width, height: header.getBoundingClientRect().height,
    mark: header.querySelector(".aun-brand-mark")!.getBoundingClientRect().width, headerWide: header.scrollWidth - header.clientWidth, rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
  };
});

for (const text of [100, 130, 150, 200]) for (const lang of ["en", "ar"] as const) for (const at of PAGES) {
  test(`header with text at ${text}%: ${at.name} ${lang}`, async ({ playwright, baseURL }, info) => {
    test.setTimeout(60_000);
    const zoom = info.project.name === "webkit";
    const { defaultBrowserType: _type, ...device } = devices[zoom ? "iPhone 14" : "Pixel 7"];
    const browser = await playwright[zoom ? "webkit" : "chromium"].launch({ args: zoom || text === 100 ? [] : [`--blink-settings=defaultFontSize=${Math.round((16 * text) / 100)}`] });
    try {
      const context = await browser.newContext({ ...device, deviceScaleFactor: zoom ? text / 100 : 1, reducedMotion: "reduce", colorScheme: "dark", baseURL });
      const page = await context.newPage();
      const size = (width: number) => ({ width: Math.round(zoom ? (width * 100) / text : width), height: Math.round(zoom ? (740 * 100) / text : 740) });
      await page.setViewportSize(size(WIDTHS[0]!));
      await page.goto(`${at.path}&lang=${lang}`);
      await expect(page.locator(at.last === "account" ? ".aun-header .aun-acct-btn" : ".aun-header .aun-signin").first()).toBeVisible();
      const problems = new Set<string>();
      for (const theme of ["fawanees", "lantern", "zujaj", "nahas"]) {
        await page.evaluate((t) => { document.documentElement.dataset.theme = t; }, theme);
        for (const width of WIDTHS) {
          await page.setViewportSize(size(width));
          const s = await measure(page);
          const say = (what: string) => problems.add(`${width}px ${theme}: ${what}`);
          const inBar = s.bar.map((b) => b.name);
          const rem = zoom ? 16 : Math.round((16 * text) / 100);
          expect(s.rem, "the text size is the one under test").toBe(rem);
          if (Math.abs(s.headerWidth - s.width) > 0.5) say(`the header is ${s.headerWidth}px of ${s.width}`);
          if (s.headerWide > 0) say(`the bar is ${s.headerWide}px too wide`);
          if (Math.abs(s.mark - 2 * rem) > 0.5) say(`the logo is ${s.mark.toFixed(0)}px of ${2 * rem}`);
          for (const need of ["logo", at.last]) if (!inBar.includes(need)) say(`no ${need}`);
          for (const name of ["mode", "lang"]) {
            const places = Number(inBar.includes(name)) + Number(s.menu.includes(name));
            if (places !== 1) say(`${name} is in ${places} places`);
          }
          if (text === 100 && s.menu.length) say(`left the bar at the normal size: ${s.menu.join(", ")}`);
          // the admin's drawer button is always there; the profile's only while something is in its menu
          if (inBar.includes("menu") !== (at.menu || s.menu.length > 0)) say(`menu button in the bar: ${inBar.includes("menu")}`);
          // at the normal size the contract sets the logo's link against the menu button; its own 4px padding is the space seen
          const menuGap = s.width >= 20 * rem ? -0.5 : 3;
          s.bar.forEach((b, i) => {
            if (b.left < -0.5 || b.right > s.width + 0.5) say(`${b.name} leaves the screen`);
            if (b.cut) say(`${b.name} is cut`);
            if (b.height < 40 || b.right - b.left < (s.width >= 20 * rem ? 36 : 40)) say(`${b.name} is ${(b.right - b.left).toFixed(0)}x${b.height.toFixed(0)}`);
            const next = s.bar[i + 1];
            if (next && next.left - b.right < (b.name === "menu" || next.name === "menu" ? menuGap : 3)) say(`${b.name} and ${next.name} are ${(next.left - b.right).toFixed(1)}px apart`);
          });
          if (theme === "fawanees") await page.screenshot({ path: `apps/admin/hydration-shots/${zoom ? "webkit-" : ""}${at.name}-${lang}-${width}-text${text}.png` });
        }
      }
      expect([...problems]).toEqual([]);

      // The menu, at the narrowest: every row with its words, and light/dark does what its button did
      await page.evaluate(() => { document.documentElement.dataset.theme = "fawanees"; });
      await page.setViewportSize(size(WIDTHS[0]!));
      const { menu } = await measure(page);
      if (!menu.length) return;
      await page.locator(".aun-header .aun-menu-btn:visible").click();
      for (const name of menu) {
        const row = page.locator(`.aun-more-${name}`);
        await expect(row).toBeVisible();
        await expect(row).toHaveText(name === "lang" ? (lang === "ar" ? "التبديل إلى الإنجليزية: English" : "Switch to Arabic: العربية") : lang === "ar" ? /^التبديل إلى الوضع/ : /^Switch to (light|dark) mode$/);
        await expect(row.locator("svg:visible")).toHaveCount(1);
        expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(40);
        // innerWidth: a fixed menu is as wide as the page, which at 200% is still wider than the phone on some pages
        expect(await row.evaluate((el) => el.getBoundingClientRect().width - innerWidth), "the row is wider than the page").toBeLessThanOrEqual(0);
        // two lines of words stay in their own row
        expect(await row.evaluate((el) => { const words = document.createRange(); words.selectNodeContents(el); return words.getBoundingClientRect().height - el.getBoundingClientRect().height; }), "words outside the row").toBeLessThanOrEqual(1);
      }
      await page.screenshot({ path: `apps/admin/hydration-shots/${zoom ? "webkit-" : ""}${at.name}-${lang}-320-text${text}-menu.png` });
      if (menu.includes("mode")) {
        const row = page.locator(".aun-more-mode");
        const before = await row.innerText();
        await row.click();
        await expect(page.locator("html")).not.toHaveClass(/dark/);
        await expect(row).not.toHaveText(before);
      }
    } finally {
      await Promise.race([browser.close(), new Promise((done) => { setTimeout(done, 5_000); })]);
    }
  });
}
