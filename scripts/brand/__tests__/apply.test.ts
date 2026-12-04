/**
 * Build-time brand swap tests (white-label step 7):
 * - Al Ummah Now's default brand passes `validateBrand`
 * - Missing or malformed fields are rejected clearly
 * - `applyBrand` renders a valid active module and compiles an external brand's theme directory
 */
import { mkdtempSync, cpSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALUMMAHNOW_BRAND } from '../../../packages/ui/src/brand/default/brand.ts';
import type { Brand } from '../../../packages/ui/src/brand/types.ts';
import { applyBrand, renderActiveBrandModule, ROOT } from '../apply.ts';
import { validateBrand } from '../validate.ts';

describe('validateBrand', () => {
	it('accepts Al Ummah Now default brand', () => {
		const res = validateBrand(ALUMMAHNOW_BRAND);
		expect(res.ok).toBe(true);
	});

	it('reports missing required fields clearly', () => {
		const res = validateBrand({ id: 'BAD ID', name: { en: '' } });
		expect(res.ok).toBe(false);
		if (!res.ok) {
			expect(res.errors.some((e) => e.startsWith('id:'))).toBe(true);
			expect(res.errors.some((e) => e.startsWith('hosts:'))).toBe(true);
			expect(res.errors.some((e) => e.startsWith('clients:'))).toBe(true);
			expect(res.errors.some((e) => e.startsWith('roles:'))).toBe(true);
			expect(res.errors.some((e) => e.startsWith('services:'))).toBe(true);
		}
	});
});

describe('applyBrand', () => {
	it('validates and compiles a second brand with its own theme directory (dry-run, no repo mutation)', () => {
		const tmp = mkdtempSync(join(tmpdir(), 'brand-apply-'));
		try {
			const themesDir = join(tmp, 'themes');
			const customThemeDir = join(themesDir, 'hamza-labs');
			// Copy an existing valid v1 theme package and rename its id to hamza-labs
			cpSync(join(ROOT, 'packages/ui/src/auth-theme/themes/zujaj'), customThemeDir, { recursive: true });
			const themeJsonPath = join(customThemeDir, 'theme.json');
			const themeJson = JSON.parse(readFileSync(themeJsonPath, 'utf8')) as { id: string };
			themeJson.id = 'hamza-labs';
			writeFileSync(themeJsonPath, JSON.stringify(themeJson, null, 2));

			const brand: Brand = {
				...ALUMMAHNOW_BRAND,
				id: 'hamzalabs',
				name: { en: 'Hamza Labs', ar: 'مختبرات حمزة' },
				nameWithArticle: { en: 'a Hamza Labs' },
				nameWithLam: { ar: 'لمختبرات حمزة' },
				site: { url: 'https://hamzalabs.dev', emailLogoUrl: 'https://hamzalabs.dev/apple-touch-icon.png' },
				hosts: {
					zone: 'hamzalabs.dev',
					auth: {
						issuer: { production: 'https://auth.hamzalabs.dev', qa: 'https://auth.qa.hamzalabs.dev' },
						profile: { production: 'https://account.hamzalabs.dev', qa: 'https://account.qa.hamzalabs.dev' },
						admin: { production: 'https://admin.auth.hamzalabs.dev', qa: 'https://admin.auth.qa.hamzalabs.dev' },
					},
					platformDomains: ['hamzalabs.dev'],
					shortLinkDomains: [],
					siteZoneDomains: [],
					e2eEmailDomain: 'e2e.hamzalabs.dev',
					apps: {},
				},
				clients: {
					profile: '11111111-1111-4111-8111-111111111111',
					admin: '22222222-2222-4222-8222-222222222222',
					confidential: ['22222222-2222-4222-8222-222222222222'],
					pkceRequired: ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'],
					adminNative: [],
					nativePasskey: [],
					ageBand: [],
				},
				roles: {
					staff: ['super_admin', 'admin'],
					labelsAr: { 'super admin': 'مشرف عام', admin: 'مشرف', member: 'عضو' },
					descriptionsAr: { 'Administrative access': 'صلاحيات الإدارة' },
				},
				services: {
					errorsIngest: false,
					sitesRegistry: false,
					videosErase: false,
					frontChannelLogout: false,
					invites: false,
				},
				fileSlug: 'hamzalabs',
				theme: { ...ALUMMAHNOW_BRAND.theme, defaultThemeId: 'hamza-labs' },
				email: { from: 'Hamza Labs <login@hamzalabs.dev>', support: 'support@hamzalabs.dev' },
			};

			const brandPath = join(tmp, 'brand.json');
			writeFileSync(brandPath, JSON.stringify(brand, null, 2));

			const result = applyBrand({ brandPath, themesDir, dryRun: true });
			expect(result.brand.id).toBe('hamzalabs');
			expect(result.themeIds).toEqual(['hamza-labs']);

			const rendered = renderActiveBrandModule(result.brand);
			expect(rendered).toContain('export const ACTIVE_BRAND: Brand =');
			expect(rendered).toContain('"https://auth.hamzalabs.dev"');

			// Rejects when defaultThemeId is missing from the compiled themes
			writeFileSync(brandPath, JSON.stringify({ ...brand, theme: { ...brand.theme, defaultThemeId: 'nonexistent' } }));
			expect(() => applyBrand({ brandPath, themesDir, dryRun: true })).toThrow(/not among the built-in themes/);
		} finally {
			rmSync(tmp, { recursive: true, force: true });
		}
	});
});
