import * as v from 'valibot';

/** The longest address accepted, and the rule it must match. The page's script checks the same two (ui/field-errors.ts). */
export const MAX_EMAIL_LENGTH = 254;
export const EMAIL_RULE = v.EMAIL_REGEX;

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
	const limits: Readonly<Record<string, number>> = { email: 254, password: 4096, repeat: 4096, action: 32, code: 32, [RESEND_FIELD]: 1, [turnstileField]: 2048 };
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
