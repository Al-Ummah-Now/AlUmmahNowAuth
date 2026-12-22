import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { CfClient } from '../cf-api.ts';
import { countRealSuperAdmins, runSuperAdminCheck } from '../check-super-admin.ts';
import { checkNoBootstrapEmails } from '../check-wrangler-config.ts';
import { AUTH_DBS } from '../secrets-manifest.ts';

const ROOT = resolve(__dirname, '../../..');
const noWait = async () => undefined;
const client = (...answers: (number | Error | null)[]) => {
	const request = vi.fn(async () => {
		const next = answers.shift();
		if (next instanceof Error) throw next;
		return [{ results: next === null ? [] : [{ count: next }] }];
	});
	return { cf: { accountId: 'a', request } as unknown as CfClient, request };
};

describe('check-super-admin', () => {
	it('asks the environment\'s own database, for a count only', async () => {
		const { cf, request } = client(2);
		expect(await countRealSuperAdmins(cf, 'stage', noWait)).toBe(2);
		const [method, path, body] = request.mock.calls[0] as unknown as [string, string, { sql: string }];
		expect([method, path]).toEqual(['POST', `/d1/database/${AUTH_DBS.stage}/query`]);
		expect(body.sql).toMatch(/^SELECT \(\s*SELECT COUNT\(/);
		expect(body.sql).not.toMatch(/\b(INSERT|UPDATE|DELETE)\b/);
	});

	it('tries again after a passing failure, and gives up after three', async () => {
		expect(await countRealSuperAdmins(client(new Error('502'), null, 1).cf, 'qa', noWait)).toBe(1);
		const { cf, request } = client(new Error('1'), new Error('2'), new Error('3'), 1);
		await expect(countRealSuperAdmins(cf, 'qa', noWait)).rejects.toThrow('3');
		expect(request).toHaveBeenCalledTimes(3);
	});

	it('passes with one, fails with none, and tells "none" from "could not check"', async () => {
		expect(await runSuperAdminCheck(async () => 1, 'production', false)).toEqual({ line: 'PASS  production has 1 real Super Admin', code: 0 });
		const none = await runSuperAdminCheck(async () => 0, 'production', false);
		expect(none).toMatchObject({ code: 1, line: expect.stringMatching(/^::error .*no real Super Admin/) });
		const unknown = await runSuperAdminCheck(() => Promise.reject(new Error('502')), 'production', false);
		expect(unknown).toMatchObject({ code: 1, line: expect.stringContaining('Could not check') });
		expect(await runSuperAdminCheck(async () => 0, 'stage', true)).toMatchObject({ code: 0, line: expect.stringMatching(/^::warning /) });
	});
});

describe('where it runs', () => {
	const release = readFileSync(join(ROOT, '.github/workflows/release.yml'), 'utf8');
	const at = (text: string) => {
		const i = release.indexOf(text);
		expect(i, text).toBeGreaterThan(-1);
		return i;
	};
	it('on production after the promote and every step a release needs, so it holds nothing back', () => {
		const check = at('check-super-admin.ts --env production\n');
		for (const step of ['Promote (0%', 'Queue consumers (production)', 'Audit pipeline check (production)']) expect(check).toBeGreaterThan(at(`- name: ${step}`));
	});
	it('on stage and QA as a warning', () => {
		expect(at('check-super-admin.ts --env stage --warn-only')).toBeGreaterThan(at('- name: Deploy candidates to stage'));
		expect(readFileSync(join(ROOT, '.github/workflows/qa-e2e.yml'), 'utf8')).toContain('check-super-admin.ts --env qa --warn-only');
	});
	it('no workflow needs the list, and no config may hold it', () => {
		expect(release).not.toContain('BOOTSTRAP_ADMIN_EMAILS');
		expect(checkNoBootstrapEmails('w.json', '{"vars":{"BOOTSTRAP_ADMIN_EMAILS":"a@b.org"}}')).toHaveLength(1);
		expect(checkNoBootstrapEmails('w.json', '{"vars":{}}')).toEqual([]);
	});
});
