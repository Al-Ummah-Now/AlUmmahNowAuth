import * as v from 'valibot';

/** The longest address accepted, and the rule it must match. The page's script checks the same two (ui/field-errors.ts). */
export const MAX_EMAIL_LENGTH = 254;
export const EMAIL_RULE = v.EMAIL_REGEX;

/** A new password has at least this many characters. Signing in never checks it: an older, shorter password keeps working. */
export const MIN_PASSWORD_LENGTH = 8;
/** The longest password read from any form (UTF-16 units), so its size costs nothing to hash. */
export const MAX_PASSWORD_LENGTH = 4096;
/** Text nobody sees: spaces of any kind, control characters and marks such as a zero-width space or a direction mark. */
export const BLANK_TEXT = /^[\p{White_Space}\p{Cc}\p{Default_Ignorable_Code_Point}]*$/u;
/** One character nobody sees; a space is not one, it counts. */
export const UNSEEN_CHARACTER = /^[\p{Cc}\p{Default_Ignorable_Code_Point}]*$/u;

export type NewPasswordProblem = 'passwordBlank' | 'passwordShort' | 'passwordLong';

/**
 * The one rule for a new password, wherever it is set: sign-up, "Add a password", Forgot password and
 * Change password all end in the provider's `validatePassword` (index.ts). Characters are counted as
 * people see them (a letter with its marks, or an emoji, is one), in the text exactly as it is hashed.
 * The page's script checks the same with the same constants (ui/field-errors.ts).
 */
export function newPasswordProblem(password: string): NewPasswordProblem | undefined {
	if (password.length > MAX_PASSWORD_LENGTH) return 'passwordLong';
	if (BLANK_TEXT.test(password)) return 'passwordBlank';
	let seen = 0;
	for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(password)) {
		if (!UNSEEN_CHARACTER.test(segment) && ++seen >= MIN_PASSWORD_LENGTH) return undefined;
	}
	return 'passwordShort';
}

/** Marks a "Resend code" post on the reset code page, so the page can say a new code is on its way. */
export const RESEND_FIELD = 'resend';

const Email = v.pipe(v.string(), v.maxLength(MAX_EMAIL_LENGTH), v.regex(EMAIL_RULE));

export function passwordEmail(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const email = value.trim().toLowerCase();
	return v.is(Email, email) ? email : undefined;
}

/** Keep the fields the password provider and the page (`resend`) read and blank ambiguous or invalid values for its normal error UI. */
export function normalizePasswordForm(form: FormData, turnstileField: string): boolean {
	let changed = false;
	const limits: Readonly<Record<string, number>> = { email: 254, password: MAX_PASSWORD_LENGTH, repeat: MAX_PASSWORD_LENGTH, action: 32, code: 32, [RESEND_FIELD]: 1, [turnstileField]: 2048 };
	for (const key of new Set(form.keys())) {
		const values = form.getAll(key);
		const value = values[0];
		if (!Object.hasOwn(limits, key)) {
			form.delete(key);
			changed = true;
		} else if (values.length !== 1 || typeof value !== 'string' || value.length > limits[key]) {
			form.set(key, '');
			changed = true;
		} else if (key === 'email') {
			const normalized = passwordEmail(value) ?? '';
			if (normalized !== value) {
				form.set(key, normalized);
				changed = true;
			}
		}
	}
	return changed;
}
