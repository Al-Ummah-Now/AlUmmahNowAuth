/**
 * Brand clients and roles (white-label step 5): Al Ummah Now's client lists and role
 * definitions are unchanged, and a second brand supplies its own staff roles and role labels.
 */
import { describe, expect, it } from 'vitest';
import { ALUMMAHNOW_BRAND } from '../../../../packages/ui/src/brand/default/brand.ts';
import { BRAND, type Brand } from '../../../../packages/ui/src/brand/index.ts';
import { isStaff, isStaffRole, STAFF_ROLES } from '../../../../packages/ui/src/passkey-policy.ts';
import { ROLE_DESCRIPTIONS_AR, ROLE_NAMES_AR, roleDescription, roleLabel } from '../../../../packages/ui/src/role-names.ts';
import { ADMIN_NATIVE_CLIENT_IDS } from '../admin-native-clients';
import { AGE_BAND_CLIENTS } from '../birth-date/band';
import { CONFIDENTIAL_CLIENTS } from '../confidential-clients';
import { NATIVE_PASSKEY_CLIENT_IDS } from '../passkeys/native';
import { PKCE_REQUIRED_CLIENTS } from '../pkce-clients';
import { CONSENT_COPY } from '../agents/consent-copy';

const OTHER_BRAND: Brand = {
	...ALUMMAHNOW_BRAND,
	id: 'hamzalabs',
	name: { en: 'Hamza Labs', ar: 'مختبرات حمزة' },
	nameWithArticle: { en: 'a Hamza Labs' },
	nameWithLam: { ar: 'لمختبرات حمزة' },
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
};

describe('BRAND.clients and BRAND.roles', () => {
	it('preserves Al Ummah Now client lists', () => {
		expect(BRAND.clients.profile).toBe('109a1087-6626-40f7-8a7f-7f42f83f4f30');
		expect(BRAND.clients.admin).toBe('1448ed27-39a6-417d-b4c8-07f881e81269');
		expect(CONFIDENTIAL_CLIENTS).toEqual(BRAND.clients.confidential);
		expect(PKCE_REQUIRED_CLIENTS).toEqual(BRAND.clients.pkceRequired);
		expect(ADMIN_NATIVE_CLIENT_IDS.size).toBe(10);
		expect(NATIVE_PASSKEY_CLIENT_IDS.size).toBe(12);
		expect(AGE_BAND_CLIENTS.size).toBe(12);
	});

	it('preserves Al Ummah Now roles and labels', () => {
		expect(STAFF_ROLES).toEqual(BRAND.roles.staff);
		expect(isStaffRole('content_editor')).toBe(true);
		expect(isStaff(['billing_viewer'])).toBe(true);
		expect(isStaff(['member'])).toBe(false);
		expect(ROLE_NAMES_AR['super admin']).toBe('مشرف عام');
		expect(roleLabel('billing_admin', 'en')).toBe('Billing Admin');
		expect(roleLabel('super_admin', 'ar')).toBe('مشرف عام');
		expect(ROLE_DESCRIPTIONS_AR['Writes and edits Al Ummah Now']).toBe('يكتب ويحرّر محتوى الأمة الآن');
		expect(roleDescription('Writes and edits Al Ummah Now', 'ar')).toBe('يكتب ويحرّر محتوى الأمة الآن');
	});

	it('uses a second brand for staff checks and role labels', () => {
		expect(isStaffRole('admin', OTHER_BRAND)).toBe(true);
		expect(isStaffRole('content_editor', OTHER_BRAND)).toBe(false);
		expect(isStaff(['content_reviewer'], OTHER_BRAND)).toBe(false);
		expect(roleLabel('admin', 'ar', OTHER_BRAND)).toBe('مشرف');
		expect(roleLabel('scholar', 'ar', OTHER_BRAND)).toBe('scholar');
		expect(roleLabel('billing_admin', 'en', OTHER_BRAND)).toBe('Billing admin');
		expect(roleDescription('Administrative access', 'ar', OTHER_BRAND)).toBe('صلاحيات الإدارة');
		expect(roleDescription('Writes and edits Al Ummah Now', 'ar', OTHER_BRAND)).toBe('Writes and edits Al Ummah Now');
	});

	it('keeps agent consent copy unchanged for Al Ummah Now', () => {
		expect(CONSENT_COPY.en.intro).toBe('{clientName} is asking to act for you on Al Ummah Now.');
		expect(CONSENT_COPY.en.unknownWarning).toContain('not an Al Ummah Now app');
		expect(CONSENT_COPY.ar.intro).toBe('يطلب «{clientName}» التصرف نيابةً عنك على الأمة الآن.');
		expect(CONSENT_COPY.ar.unknownWarning).toContain('ليس تطبيقًا من الأمة الآن');
	});
});
