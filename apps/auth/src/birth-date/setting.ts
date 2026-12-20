/** The `birth_date` setting (auth_settings), off until E20-P4: nothing asks for a date while it is off. */
import { perTenant } from '../../../../packages/tenancy/src/index.ts';
import { getSetting, putSetting } from '../passkeys/store';

export const BIRTH_DATE_SETTING = 'birth_date';
const CACHE_MS = 30_000;
const cache = perTenant(() => ({ current: null as { at: number; on: boolean } | null }));

export async function birthDateOn(db: D1Database, now = Date.now()): Promise<boolean> {
	const cached = cache().current;
	if (cached && now - cached.at < CACHE_MS) return cached.on;
	const on = (await getSetting<{ on?: unknown }>(db, BIRTH_DATE_SETTING))?.on === true;
	cache().current = { at: now, on };
	return on;
}

export async function writeBirthDateSetting(db: D1Database, on: boolean, updatedBy: string): Promise<void> {
	await putSetting(db, BIRTH_DATE_SETTING, { on }, updatedBy);
	cache().current = null;
}

/** Tests only. */
export function clearBirthDateSettingCache(): void {
	cache.clear();
}
