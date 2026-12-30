/**
 * E2E: passkeys (AUTH-PASSKEYS) with a Chromium virtual authenticator.
 *
 * - The after-sign-in card adds a passkey, then goes on to the app by itself (1.5 s), once only.
 * - /passkeys/setup goes back to its return target by itself; without one it stays.
 * - "Sign in with a passkey" on the sign-in page signs the user in with no password.
 * - The account hub lists, renames and removes a passkey (in-app dialog, Undo).
 *
 * Local stack only (CDP WebAuthn.addVirtualAuthenticator, localhost RP): it skips
 * against deployed QA/stage. Every test signs up its own account and deletes it in
 * afterEach, pass or fail (keyed deletes on the local D1 only).
 */
import { test, expect, type Page } from '@playwright/test';
import { register } from '../../fixtures/auth';
import { addVirtualAuthenticator, deleteLocalAccount, isLocalStack, signOutClean, signUpToCard } from '../../utils/passkey-local';
import { TEST_URLS, generateTestEmail } from '../../utils/test-data';

test.use({ trace: 'off' });

test.skip(({ browserName }) => browserName !== 'chromium' || !isLocalStack, 'virtual authenticator: Chromium on the local stack only');

/**
 * The hub's Passkeys card shows no error: the list loaded (empty text or rows) and the
 * status line is not in its error tone. Catches "Something went wrong. Try again." on load.
 */
async function expectCardHealthy(page: Page): Promise<void> {
  const card = page.locator('#passkeys');
  await expect(card).toBeVisible({ timeout: 15000 });
  await expect(card.locator('#passkeysEmpty:visible, #passkeyList [data-passkey-id]').first()).toBeVisible({ timeout: 15000 });
  await expect(card.locator('#passkeyStatus[data-tone="error"]')).toHaveCount(0);
  await expect(card.locator('[data-tone="error"], .error-message')).toHaveCount(0);
}

const accounts: string[] = [];
test.afterEach(() => {
  for (const email of accounts.splice(0)) deleteLocalAccount(email);
});

test.describe('Passkeys', () => {
  test.setTimeout(120000);

  test('the after-sign-in card adds a passkey, then the passkey signs in alone', async ({ page, context }) => {
    const email = generateTestEmail('pk-card');
    accounts.push(email);
    const authenticator = await addVirtualAuthenticator(context, page);

    await signUpToCard(page, email);
    await page.locator('[data-page="passkey"] [data-action="add"]').click();
    // "Passkey added" with Continue, then the page goes on to the app by itself
    await expect(page.locator('[data-page="passkey"] [data-slot="status"]')).toContainText('Passkey added', { timeout: 15000 });
    await expect(page.locator('[data-page="passkey"] [data-action="done"]')).toBeVisible();
    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });

    // The hub lists it
    await expect(page.locator('#passkeyList [data-passkey-id]')).toHaveCount(1, { timeout: 15000 });
    await expectCardHealthy(page);

    // Autofill (conditional UI): signed out with no cookies, the sign-in page offers the
    // passkey and the virtual authenticator (automatic presence) picks it, so the user is
    // back in the app with no password and no card
    await signOutClean(page, context, authenticator);
    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('[data-page="passkey"]')).toHaveCount(0);

    // The button, on a browser without conditional UI
    await context.addInitScript(() => {
      if (window.PublicKeyCredential) PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
    });
    await signOutClean(page, context, authenticator);
    await expect(page.locator('input[type="email"]')).toBeVisible({ timeout: 15000 });
    await page.locator('[data-passkey-button]').click();
    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('[data-page="passkey"]')).toHaveCount(0);
  });

  // 2026-11-19 prod (iOS Safari, sign-up in Arabic): the passkey was added, the card's
  // 1.5 s timer opened the app's one-time callback, the callback was slow and the user
  // tapped Continue; the second callback failed its state check and the app showed its
  // sign-in error page. The card goes to the callback once only.
  test('the after-sign-in card opens the app callback once, even with Continue tapped while it loads', async ({ page, context }) => {
    const email = generateTestEmail('pk-once');
    accounts.push(email);
    await addVirtualAuthenticator(context, page);
    await signUpToCard(page, email);

    // Hold the app's callback so the card stays on screen while it loads, as on a slow phone
    const callbacks: string[] = [];
    await page.route(/\/callback\?/, async (route) => {
      callbacks.push(route.request().url());
      await new Promise((r) => setTimeout(r, 3000));
      await route.continue();
    });
    // The taps come from inside the page: Playwright's own locators wait while a navigation is open
    const taps: { callbacks: number; disabled: boolean }[] = [];
    await page.exposeFunction('reportTap', (disabled: boolean) => taps.push({ callbacks: callbacks.length, disabled }));
    await page.evaluate(() => {
      const button = (action: string) => document.querySelector<HTMLButtonElement>(`[data-page="passkey"] [data-action="${action}"]`)!;
      const [done, skip] = [button('done'), button('skip')];
      const shown = new MutationObserver(() => {
        if (done.hidden) return;
        shown.disconnect();
        // Well after the card's 1.5 s, while the callback is held
        setTimeout(() => {
          (window as unknown as { reportTap: (disabled: boolean) => void }).reportTap(done.disabled);
          done.click();
          for (const b of [done, skip]) b.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        }, 2500);
      });
      shown.observe(done, { attributes: true });
    });
    await page.locator('[data-page="passkey"] [data-action="add"]').click();
    await expect(page.locator('[data-page="passkey"] [data-slot="status"]')).toContainText('Passkey added', { timeout: 15000 });
    await expect(page.locator('[data-page="passkey"] [data-action="done"]')).toBeVisible();
    // The timer has started the callback; then the user taps Continue
    await expect.poll(() => taps, { timeout: 10000 }).toEqual([{ callbacks: 1, disabled: true }]);

    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });
    expect(callbacks).toHaveLength(1);
    await expect(page.locator('#passkeyList [data-passkey-id]')).toHaveCount(1, { timeout: 15000 });
    await expectCardHealthy(page);
  });

  test('the account hub adds, renames and removes a passkey with Undo', async ({ page, context }) => {
    const email = generateTestEmail('hub');
    accounts.push(email);
    await addVirtualAuthenticator(context, page);
    await register(page, email);

    const rows = page.locator('#passkeyList [data-passkey-id]');
    await expect(page.locator('#passkeysEmpty')).toBeVisible({ timeout: 15000 });
    await expectCardHealthy(page);
    // "Add a passkey" opens the Auth setup page; the passkey is made there, then it comes back by itself
    await page.locator('#passkeyAdd').click();
    await expect(page.locator('[data-page="passkey"]')).toBeVisible({ timeout: 15000 });
    await page.locator('[data-page="passkey"] [data-action="add"]').click();
    await expect(page.locator('[data-page="passkey"] [data-slot="status"]')).toContainText('Passkey added', { timeout: 15000 });
    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });
    await expect(rows).toHaveCount(1, { timeout: 15000 });

    // Rename
    await rows.first().getByRole('button', { name: /^Rename/ }).click();
    const nameInput = page.getByRole('textbox', { name: 'Passkey name' });
    await nameInput.fill('Work laptop');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(rows.first().locator('.passkey-name')).toHaveText('Work laptop', { timeout: 10000 });

    // Remove asks in an in-app dialog, then offers Undo
    await rows.first().getByRole('button', { name: /^Remove/ }).click();
    const dialog = page.locator('#confirmDialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Remove this passkey?');
    await dialog.locator('#confirmAction').click();
    await expect(rows).toHaveCount(0, { timeout: 10000 });
    await page.locator('#passkeyUndo').click();
    await expect(rows).toHaveCount(1, { timeout: 10000 });
    await expect(rows.first().locator('.passkey-name')).toHaveText('Work laptop');

    // The restored passkey persists across a reload
    await page.reload();
    await expect(rows).toHaveCount(1, { timeout: 15000 });
    await expectCardHealthy(page);
  });

  test('/passkeys/setup without a return target stays on the page after adding, Continue goes to the hub', async ({ page, context }) => {
    const email = generateTestEmail('hub-noreturn');
    accounts.push(email);
    await addVirtualAuthenticator(context, page);
    await register(page, email);
    await expect(page.locator('#loggedInView')).toBeVisible({ timeout: 20000 });

    // As the native apps open it (setup_url has no return_to)
    await page.goto(`${TEST_URLS.authServer}/passkeys/setup`);
    await page.locator('[data-page="passkey"] [data-action="add"]').click();
    const status = page.locator('[data-page="passkey"] [data-slot="status"]');
    await expect(status).toContainText('Passkey added', { timeout: 15000 });
    await expect(status).not.toContainText('Taking you back');
    const setupUrl = page.url();
    await page.waitForTimeout(2500);
    expect(page.url()).toBe(setupUrl);
    await page.locator('[data-page="passkey"] [data-action="done"]').click();
    await expect(page.locator('#passkeyList [data-passkey-id]')).toHaveCount(1, { timeout: 20000 });
  });
});
