/**
 * E2E: an email, a new password or an emailed code that cannot be sent is explained at the box, in the page's language, never by the
 * browser's own bubble (apps/auth/src/ui/field-errors.ts): sign in, sign up, forgot password.
 * With JavaScript nothing is sent; without it the server's page says the same. No account, no email.
 */
import { createHash, randomBytes } from 'node:crypto';
import { test, expect, type Page } from '@playwright/test';
import { TEST_URLS } from '../../utils/test-data';

const AUTH = TEST_URLS.authServer;
test.skip(!/^http:\/\/localhost[:/]/.test(AUTH), 'local stack only: the unit tests cover the server');

const PROFILE = { id: '109a1087-6626-40f7-8a7f-7f42f83f4f30', redirect: 'http://localhost:3302/callback' };
const COPY = {
  en: { missing: 'Enter your email address.', invalid: 'Enter a valid, complete email address.', password: 'Enter your password.', hint: 'At least 8 characters', short: 'This password is too short. Use at least 8 characters.', blank: 'A password can’t be only spaces. Add other characters.', long: 'This password is too long. Use a shorter one.', code: 'Enter the code from your email.', partCode: 'The code has 6 digits. Enter all of them.', note: 'a code is on its way', again: 'a new code is on its way' },
  ar: { missing: 'أدخل بريدك الإلكتروني.', invalid: 'أدخل بريدًا إلكترونيًا صحيحًا وكاملًا.', password: 'أدخل كلمة المرور.', hint: '٨ أحرف على الأقل', short: 'كلمة المرور قصيرة جدًا. استخدم ٨ أحرف على الأقل.', blank: 'لا يمكن أن تكون كلمة المرور مسافات فقط. أضف أحرفًا أخرى.', long: 'كلمة المرور طويلة جدًا. استخدم كلمة مرور أقصر.', code: 'أدخل الرمز الذي وصلك بالبريد.', partCode: 'الرمز مكوّن من ٦ أرقام. أدخلها كلها.', note: 'فالرمز في طريقه إليك', again: 'فهناك رمز جديد في طريقه إليك' },
};

async function open(page: Page, form: 'authorize' | 'register' | 'change', lang: 'en' | 'ar'): Promise<void> {
  const challenge = createHash('sha256').update(randomBytes(32)).digest('base64url');
  await page.goto(`${AUTH}/authorize?client_id=${PROFILE.id}&response_type=code&state=s&provider=password&redirect_uri=${encodeURIComponent(PROFILE.redirect)}&code_challenge=${challenge}&code_challenge_method=S256`);
  const url = new URL(page.url());
  url.pathname = `/password/${form}`;
  url.searchParams.set('lang', lang);
  await page.goto(url.toString());
}

const email = (page: Page) => page.locator('input[name="email"]');
const submit = (page: Page) => page.locator('form[data-component="form"] > button[data-component="button"]').first();

/** The message is shown, belongs to the box for assistive technology, and the box has the focus. */
async function expectError(page: Page, field: string, text: string): Promise<void> {
  const input = page.locator(`input[name="${field}"]`);
  await expect(page.locator('[data-aun-field-error]')).toHaveText([text]);
  await expect(input).toHaveAttribute('aria-invalid', 'true');
  await expect(input).toHaveAccessibleDescription(text);
  await expect(input).toBeFocused();
}

for (const lang of ['en', 'ar'] as const) {
  for (const form of ['authorize', 'register', 'change'] as const) {
    test(`${form} (${lang}): an incomplete email is explained at the box and nothing is sent`, async ({ page }) => {
      await open(page, form, lang);
      const posts: string[] = [];
      page.on('request', (r) => r.method() === 'POST' && r.url().includes('/password/') && posts.push(r.url()));
      await submit(page).click();
      await expectError(page, 'email', COPY[lang].missing);
      for (const typed of ['bad@', 'bad@x']) {
        await email(page).fill(typed);
        await expect(page.locator('[data-aun-field-error]')).toHaveCount(0);
        await submit(page).click();
        await expectError(page, 'email', COPY[lang].invalid);
      }
      expect(posts).toEqual([]);
      if (form === 'change') return;
      // A good address moves on to the next empty box, in the same style
      await email(page).fill('maryam@e2e.alummahnow.net');
      if (form === 'register') {
        await submit(page).click();
        await expectError(page, 'password', COPY[lang].password);
        expect(posts).toEqual([]);
      }
    });
  }
}

/** Refused by the rule for a new password: too short (also when each character is several units), blank, too long. */
const REFUSED = [['abcdefg', 'short'], ['👨‍👩‍👧‍👦'.repeat(7), 'short'], [' '.repeat(12), 'blank'], ['a'.repeat(4097), 'long']] as const;

for (const lang of ['en', 'ar'] as const) {
  test(`a new password (${lang}): the rule is under the box before typing; one it refuses is explained there and nothing is sent`, async ({ page }) => {
    await open(page, 'register', lang);
    const password = page.locator('input[name="password"]');
    const hint = page.locator('#aun-password-hint');
    await expect(hint).toBeVisible();
    await expect(password).toHaveAccessibleDescription(COPY[lang].hint);
    const posts: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && r.url().includes('/password/') && posts.push(r.url()));
    await email(page).fill(nobody());
    for (const [typed, message] of REFUSED) {
      await password.fill(typed);
      await page.locator('input[name="repeat"]').fill(typed);
      await submit(page).click();
      await expectError(page, 'password', COPY[lang][message]);
      await expect(hint).toBeHidden();
      await password.fill('');
      await expect(page.locator('[data-aun-field-error]')).toHaveCount(0);
      await expect(hint).toBeVisible();
      await expect(password).toHaveAccessibleDescription(COPY[lang].hint);
    }
    expect(posts).toEqual([]);
    // Eight that fit, spaces among them, go on to the next box
    await password.fill('ab cd ef');
    await page.locator('input[name="repeat"]').fill('');
    await submit(page).click();
    await expectError(page, 'repeat', lang === 'en' ? 'Enter the password again.' : 'أدخل كلمة المرور مرة أخرى.');
  });
}

test('sign in does not check the rule: an older, shorter password is sent', async ({ page }) => {
  await page.route('**/sign-in/method', (route) => route.fulfill({ json: { password: true } }));
  await open(page, 'authorize', 'en');
  await expect(page.locator('#aun-password-hint')).toHaveCount(0);
  await email(page).fill(nobody());
  await page.locator('input[name="password"]').fill('abc');
  const post = page.waitForRequest((r) => r.method() === 'POST' && r.url().includes('/password/authorize'));
  await submit(page).click();
  await post;
});

const nobody = () => `nobody-${randomBytes(5).toString('hex')}@e2e.alummahnow.net`;

for (const lang of ['en', 'ar'] as const) {
  test(`the emailed code (${lang}): an empty or incomplete one is explained at the box and nothing is sent; "Resend code" still works`, async ({ page }) => {
    await open(page, 'change', lang);
    await email(page).fill(nobody());
    await submit(page).click();
    const code = page.locator('input[name="code"]');
    await expect(page.locator('[data-aun-code-note]')).toContainText(COPY[lang].note);
    const posts: string[] = [];
    page.on('request', (r) => r.method() === 'POST' && r.url().includes('/password/') && posts.push(r.url()));
    await submit(page).click();
    await expectError(page, 'code', COPY[lang].code);
    for (const typed of ['123', '١٢٣']) {
      await code.fill(typed);
      await expect(page.locator('[data-aun-field-error]')).toHaveCount(0);
      await submit(page).click();
      await expectError(page, 'code', COPY[lang].partCode);
    }
    expect(posts).toEqual([]);
    await page.locator('form:not([data-component]) button').click();
    await expect(page.locator('[data-aun-code-note]')).toContainText(COPY[lang].again);
    // A whole code, in either numerals, goes to the server
    await code.fill('٠٠٠٠٠٠');
    await submit(page).click();
    await expect(page.locator('[data-component="form-alert"]')).toBeVisible();
    expect(posts).toHaveLength(2);
  });
}

test('sign in: an account with a password and an empty password box is asked for it at the box', async ({ page }) => {
  await page.route('**/sign-in/method', (route) => route.fulfill({ json: { password: true } }));
  await open(page, 'authorize', 'en');
  await email(page).fill('maryam@e2e.alummahnow.net');
  await submit(page).click();
  await expectError(page, 'password', COPY.en.password);
});

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false });
  for (const lang of ['en', 'ar'] as const) {
    test(`sign in (${lang}): an address only the server refuses comes back with the message at the box`, async ({ page }) => {
      await open(page, 'authorize', lang);
      await email(page).fill('bad@x');
      await page.locator('input[name="password"]').fill(`x-${randomBytes(6).toString('hex')}`);
      await submit(page).click();
      await expectError(page, 'email', COPY[lang].invalid);
      await expect(email(page)).toHaveValue('bad@x');
    });

    test(`a new password (${lang}): one the server refuses comes back with the message at the box`, async ({ page }) => {
      await open(page, 'register', lang);
      await expect(page.locator('input[name="password"]')).toHaveAccessibleDescription(COPY[lang].hint);
      const address = nobody();
      for (const [typed, message] of REFUSED) {
        await email(page).fill(address);
        await page.locator('input[name="password"]').fill(typed);
        await page.locator('input[name="repeat"]').fill(typed);
        await submit(page).click();
        await expectError(page, 'password', COPY[lang][message]);
        await expect(email(page)).toHaveValue(address);
      }
    });

    test(`the emailed code (${lang}): one only the server refuses comes back with the message at the box`, async ({ page }) => {
      await open(page, 'change', lang);
      await email(page).fill(nobody());
      await submit(page).click();
      await page.locator('input[name="code"]').fill('12345a');
      await submit(page).click();
      await expectError(page, 'code', COPY[lang].partCode);
    });
  }
});
