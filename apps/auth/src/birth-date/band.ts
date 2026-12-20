/**
 * The `age_band` claim (wiki E20 §5.1): the only thing said of a date of birth, and only in access tokens of the apps
 * that ask for it. Computed for each token, at sign-in and at each refresh, so a birthday reaches every app within one
 * token's life with no job. Never in `/userinfo`, ID tokens, webhooks or another client's token; stored nowhere.
 */
import { BRAND, perBrand } from '../../../../packages/ui/src/brand/index.ts';
import { logger } from '../logger';
import { bandOf, parseBirthDate, type AgeBand } from './date';
import { birthDateOn } from './setting';
import { readBirthDate, type BirthDateEnv } from './store';

export const AGE_BAND_CLAIM = 'age_band';

/** Clients whose tokens may include `age_band` (BRAND.clients.ageBand). */
export const AGE_BAND_CLIENTS: ReadonlySet<string> = perBrand(() => new Set(BRAND.clients.ageBand), 'set');

/** Extra access-token claims for one token. No date, no age, or an unreadable one: no claim (the API then asks for the date). */
export async function ageBandClaims(env: BirthDateEnv, token: { type: string; clientID: string; properties?: unknown }, now = Date.now()): Promise<{ age_band: AgeBand } | undefined> {
	const userId = (token.properties as { id?: unknown } | undefined)?.id;
	if (token.type !== 'user' || typeof userId !== 'string' || !userId || !AGE_BAND_CLIENTS.has(token.clientID)) return undefined;
	try {
		if (!(await birthDateOn(env.AUTH_DB, now))) return undefined;
		const stored = await readBirthDate(env, userId);
		const date = stored ? parseBirthDate(stored.birthDate) : null;
		const band = date ? bandOf(date, now) : null;
		return band ? { [AGE_BAND_CLAIM]: band } : undefined;
	} catch {
		// The error's own text may quote what was read
		logger.error('[birth-date] Band not computed; the token has none');
		return undefined;
	}
}

/** For `claims_supported`: listed only while the setting is on (wiki E20 §5.2, the Videos admin's check). */
export async function ageBandClaimsSupported(env: BirthDateEnv): Promise<string[]> {
	return (await birthDateOn(env.AUTH_DB)) ? [AGE_BAND_CLAIM] : [];
}
