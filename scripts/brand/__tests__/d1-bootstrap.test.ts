/**
 * Clean brand D1 bootstrap tests: verifies a second brand gets the full Auth schema,
 * only its own tenant/clients/roles, zero Al Ummah Now seed data, and a valid migration ledger.
 */
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ALUMMAHNOW_BRAND } from '../../../packages/ui/src/brand/default/brand.ts';
import type { Brand } from '../../../packages/ui/src/brand/types.ts';
import { buildBrandBootstrapSql } from '../d1-bootstrap.ts';

const HAMZA_LABS_QA_BRAND: Brand = {
	...ALUMMAHNOW_BRAND,
	id: 'hamzalabs',
	name: { en: 'Hamza Labs', ar: 'مختبرات حمزة' },
	nameWithArticle: { en: 'a Hamza Labs' },
	nameWithLam: { ar: 'لمختبرات حمزة' },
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
		descriptionsAr: { 'Administrative access': 'صلاحيات الإدارة', 'Basic member access': 'صلاحيات العضو الأساسية' },
	},
};

describe('buildBrandBootstrapSql', () => {
	it('initializes an empty SQLite DB with full schema, only brand clients/roles, and no Al Ummah Now seed data', () => {
		const sql = buildBrandBootstrapSql({
			brand: HAMZA_LABS_QA_BRAND,
			env: 'qa',
			extraClients: [
				{
					id: 'tamma-qa',
					name: 'Tamma',
					grantTypes: ['authorization_code', 'refresh_token'],
					scopes: ['openid', 'profile', 'email'],
					redirectUris: ['https://tamma.qa.hamzalabs.dev/auth/callback'],
				},
			],
		});

		const db = new DatabaseSync(':memory:');
		try {
			db.exec(sql);

			const tenants = db.prepare('SELECT id, domain, name FROM tenants').all() as { id: string; domain: string; name: string }[];
			expect(tenants).toEqual([{ id: 'default', domain: 'auth.qa.hamzalabs.dev', name: 'Hamza Labs' }]);

			const clients = db.prepare('SELECT id, name, redirect_uris FROM oauth_clients ORDER BY id').all() as { id: string; name: string; redirect_uris: string }[];
			expect(clients.map((c) => c.id)).toEqual(['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', 'tamma-qa']);
			// Zero Al Ummah Now hosts or client ids in seeded data
			for (const c of clients) {
				expect(c.redirect_uris).not.toContain('alummahnow');
			}

			const roles = db.prepare('SELECT id, name FROM rbac_roles ORDER BY id').all() as { id: string; name: string }[];
			expect(roles.map((r) => r.id)).toEqual(['role_admin', 'role_member', 'role_platform_admin', 'role_super_admin']);

			const systemUser = db.prepare('SELECT id, email FROM users WHERE id = ?').get('user_system') as { id: string; email: string } | undefined;
			expect(systemUser).toEqual({ id: 'user_system', email: 'system@openauth.local' });

			const backfill = db.prepare('SELECT value FROM auth_settings WHERE key = ?').get('audit_daily_counts_backfill') as { value: string } | undefined;
			expect(JSON.parse(backfill?.value ?? '{}')).toMatchObject({ done: 1 });

			const d1Migrations = db.prepare('SELECT name FROM d1_migrations').all() as { name: string }[];
			expect(d1Migrations.map((m) => m.name)).toContain('0004_seed_data.sql');
			expect(d1Migrations.map((m) => m.name)).toContain('0059_mcp_gateway_client.sql');

			const openauthMigrations = db.prepare('SELECT name FROM _openauth_migrations').all() as { name: string }[];
			expect(openauthMigrations.map((m) => m.name)).toContain('001_schema.sql');
			expect(openauthMigrations.map((m) => m.name)).toContain('002_seed.sql');

			// Production bootstrap omits localhost redirect URIs by default
			const prodSql = buildBrandBootstrapSql({ brand: HAMZA_LABS_QA_BRAND, env: 'production' });
			expect(prodSql).not.toContain('http://localhost:');
			expect(prodSql).toContain('https://account.hamzalabs.dev/callback');
			expect(prodSql).toContain('https://admin.auth.hamzalabs.dev/auth/callback');
		} finally {
			db.close();
		}
	});

	it('seeds a second tenant under its own ID, without the platform admin role', () => {
		const db = new DatabaseSync(':memory:');
		try {
			db.exec(buildBrandBootstrapSql({ brand: HAMZA_LABS_QA_BRAND, env: 'qa', tenantId: 'hamzalabs' }));
			const tenantsOf = (table: string) => (db.prepare(`SELECT DISTINCT tenant_id AS t FROM ${table}`).all() as { t: string }[]).map((r) => r.t);
			expect((db.prepare('SELECT id FROM tenants').all() as { id: string }[]).map((r) => r.id)).toEqual(['hamzalabs']);
			for (const table of ['users', 'rbac_roles', 'oauth_clients']) expect(tenantsOf(table), table).toEqual(['hamzalabs']);
			expect(db.prepare("SELECT id FROM rbac_roles WHERE id = 'role_platform_admin'").get()).toBeUndefined();
		} finally {
			db.close();
		}
		expect(() => buildBrandBootstrapSql({ brand: HAMZA_LABS_QA_BRAND, env: 'qa', tenantId: "x'; DROP" })).toThrow('not a tenant ID');
	});
});
