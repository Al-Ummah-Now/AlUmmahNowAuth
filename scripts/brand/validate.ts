/**
 * Runtime validator for a white-label `Brand` JSON file (used by `scripts/brand/apply.ts`
 * and `scripts/brand/d1-bootstrap.ts`). Catches missing or malformed fields before any
 * build or deploy runs.
 */
import type { Brand, EmailColors, PerEnv } from '../../packages/ui/src/brand/types.ts';

const EMAIL_COLOR_KEYS: readonly (keyof EmailColors)[] = [
	'page',
	'card',
	'text',
	'soft',
	'line',
	'link',
	'button',
	'buttonText',
	'codeBg',
	'codeLine',
	'codeText',
	'accent',
	'warnBg',
	'warnLine',
];

const SERVICE_KEYS = ['errorsIngest', 'sitesRegistry', 'videosErase', 'frontChannelLogout', 'invites'] as const;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isStringMap = (v: unknown): v is Record<string, string> => isObj(v) && Object.values(v).every((x) => typeof x === 'string');

function isHttpUrl(v: unknown): boolean {
	if (!nonEmpty(v)) return false;
	try {
		const u = new URL(v);
		return u.protocol === 'https:' || u.protocol === 'http:';
	} catch {
		return false;
	}
}

function checkPerEnv(v: unknown, path: string, errors: string[]): void {
	if (!isObj(v)) {
		errors.push(`${path}: must be an object with at least "production"`);
		return;
	}
	if (!isHttpUrl(v.production)) errors.push(`${path}.production: must be an http(s) URL`);
	for (const k of ['stage', 'qa'] as const) {
		if (v[k] !== undefined && !isHttpUrl(v[k])) errors.push(`${path}.${k}: must be an http(s) URL`);
	}
}

function checkEmailColors(v: unknown, path: string, errors: string[]): void {
	if (!isObj(v)) {
		errors.push(`${path}: must be an object`);
		return;
	}
	for (const key of EMAIL_COLOR_KEYS) {
		if (!nonEmpty(v[key])) errors.push(`${path}.${key}: required non-empty color string`);
	}
}

export function validateBrand(raw: unknown): { ok: true; brand: Brand } | { ok: false; errors: string[] } {
	const errors: string[] = [];
	if (!isObj(raw)) return { ok: false, errors: ['brand: must be a JSON object'] };

	if (!nonEmpty(raw.id) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.id)) errors.push('id: required lowercase slug (a-z, 0-9, -)');
	if (!isObj(raw.name) || !nonEmpty(raw.name.en) || !nonEmpty(raw.name.ar)) errors.push('name: requires non-empty en and ar');
	if (!isObj(raw.nameWithArticle) || !nonEmpty(raw.nameWithArticle.en)) errors.push('nameWithArticle.en: required non-empty string');
	if (!isObj(raw.nameWithLam) || !nonEmpty(raw.nameWithLam.ar)) errors.push('nameWithLam.ar: required non-empty string');
	if (!nonEmpty(raw.fileSlug) || !/^[a-z0-9][a-z0-9-]*$/.test(raw.fileSlug)) errors.push('fileSlug: required lowercase slug');

	if (!isObj(raw.site)) {
		errors.push('site: required object');
	} else {
		if (!isHttpUrl(raw.site.url)) errors.push('site.url: must be an http(s) URL');
		if (!isHttpUrl(raw.site.emailLogoUrl)) errors.push('site.emailLogoUrl: must be an http(s) URL');
	}

	if (!isObj(raw.hosts)) {
		errors.push('hosts: required object');
	} else {
		const h = raw.hosts;
		if (!nonEmpty(h.zone)) errors.push('hosts.zone: required non-empty domain');
		if (!isObj(h.auth)) {
			errors.push('hosts.auth: required object');
		} else {
			checkPerEnv(h.auth.issuer, 'hosts.auth.issuer', errors);
			checkPerEnv(h.auth.profile, 'hosts.auth.profile', errors);
			checkPerEnv(h.auth.admin, 'hosts.auth.admin', errors);
		}
		if (!isStringArray(h.platformDomains)) errors.push('hosts.platformDomains: required string[]');
		if (!isStringArray(h.shortLinkDomains)) errors.push('hosts.shortLinkDomains: required string[]');
		if (!isStringArray(h.siteZoneDomains)) errors.push('hosts.siteZoneDomains: required string[]');
		if (!nonEmpty(h.e2eEmailDomain)) errors.push('hosts.e2eEmailDomain: required non-empty domain');
		if (h.docs !== undefined && !isHttpUrl(h.docs)) errors.push('hosts.docs: must be an http(s) URL');
		if (h.fontCdn !== undefined && !isHttpUrl(h.fontCdn)) errors.push('hosts.fontCdn: must be an http(s) URL');
		if (!isObj(h.apps)) {
			errors.push('hosts.apps: required object (may be empty {})');
		} else {
			for (const appKey of ['www', 'videos', 'cms', 'contentAdmin'] as const) {
				if (h.apps[appKey] !== undefined) checkPerEnv(h.apps[appKey] as PerEnv, `hosts.apps.${appKey}`, errors);
			}
		}
		if (h.videosApi !== undefined) checkPerEnv(h.videosApi, 'hosts.videosApi', errors);
		if (h.agentMcp !== undefined) checkPerEnv(h.agentMcp, 'hosts.agentMcp', errors);
	}

	if (!isObj(raw.clients)) {
		errors.push('clients: required object');
	} else {
		const c = raw.clients;
		if (!nonEmpty(c.profile)) errors.push('clients.profile: required non-empty client id');
		if (!nonEmpty(c.admin)) errors.push('clients.admin: required non-empty client id');
		for (const listKey of ['confidential', 'pkceRequired', 'adminNative', 'nativePasskey', 'ageBand'] as const) {
			if (!isStringArray(c[listKey])) errors.push(`clients.${listKey}: required string[]`);
		}
	}

	if (!isObj(raw.roles)) {
		errors.push('roles: required object');
	} else {
		const r = raw.roles;
		if (!isStringArray(r.staff) || r.staff.length === 0) errors.push('roles.staff: required non-empty string[]');
		if (!isStringMap(r.labelsAr)) errors.push('roles.labelsAr: required Record<string, string>');
		if (r.labelsEn !== undefined && !isStringMap(r.labelsEn)) errors.push('roles.labelsEn: must be Record<string, string>');
		if (!isStringMap(r.descriptionsAr)) errors.push('roles.descriptionsAr: required Record<string, string>');
	}

	if (!isObj(raw.services)) {
		errors.push('services: required object');
	} else {
		for (const key of SERVICE_KEYS) {
			if (typeof raw.services[key] !== 'boolean') errors.push(`services.${key}: required boolean`);
		}
	}

	if (!isObj(raw.theme)) {
		errors.push('theme: required object');
	} else {
		if (!nonEmpty(raw.theme.defaultThemeId)) errors.push('theme.defaultThemeId: required non-empty theme id');
		if (!isObj(raw.theme.email)) {
			errors.push('theme.email: required object');
		} else {
			checkEmailColors(raw.theme.email.light, 'theme.email.light', errors);
			checkEmailColors(raw.theme.email.dark, 'theme.email.dark', errors);
			if (!nonEmpty(raw.theme.email.header)) errors.push('theme.email.header: required color string');
			if (!nonEmpty(raw.theme.email.headerText)) errors.push('theme.email.headerText: required color string');
			if (!nonEmpty(raw.theme.email.lantern)) errors.push('theme.email.lantern: required color string');
		}
	}

	if (!isObj(raw.email)) {
		errors.push('email: required object');
	} else {
		if (!nonEmpty(raw.email.from)) errors.push('email.from: required RFC 5322 sender');
		if (!nonEmpty(raw.email.support) || !raw.email.support.includes('@')) errors.push('email.support: required email address');
	}

	return errors.length ? { ok: false, errors } : { ok: true, brand: raw as unknown as Brand };
}
