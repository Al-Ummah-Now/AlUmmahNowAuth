import * as v from 'valibot';

const Email = v.pipe(v.string(), v.maxLength(254), v.email());

export function passwordEmail(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const email = value.trim().toLowerCase();
	return v.is(Email, email) ? email : undefined;
}

/** Keep the fields the password provider reads and blank ambiguous or invalid values for its normal error UI. */
export function normalizePasswordForm(form: FormData, turnstileField: string): boolean {
	let changed = false;
	const limits: Readonly<Record<string, number>> = { email: 254, password: 4096, repeat: 4096, action: 32, code: 32, [turnstileField]: 2048 };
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
