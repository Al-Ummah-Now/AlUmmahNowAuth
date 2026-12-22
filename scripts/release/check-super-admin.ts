/**
 * Every environment has at least one real Super Admin (docs/BOOTSTRAP_ADMIN.md, issue #195).
 *
 *   node --experimental-strip-types scripts/release/check-super-admin.ts --env production|stage|qa [--warn-only]
 *
 * Read-only. Prints a count, never who. "Real" is the rule sign-in itself uses (packages/ui/src/super-admins.ts):
 * a live account with a lasting role, not a system account, a seeded placeholder or a test address.
 * Exits 1 when there is none, or when it could not find out after three tries; --warn-only makes both a warning.
 */
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { DEFAULT_TENANT_ID } from '../../packages/tenancy/src/registry.ts';
import { realSuperAdminCountSql } from '../../packages/ui/src/super-admins.ts';
import { createCfClient, d1Query, type CfClient } from './cf-api.ts';
import { AUTH_DBS, type EnvName } from './secrets-manifest.ts';

const TRIES = 3;

/** How many real Super Admins the environment has. Throws when the database doesn't answer. */
export async function countRealSuperAdmins(
	cf: CfClient,
	env: EnvName,
	sleep: (ms: number) => Promise<void> = (ms) => new Promise((done) => setTimeout(done, ms))
): Promise<number> {
	for (let tried = 1; ; tried++) {
		try {
			const [row] = await d1Query<{ count: number }>(cf, AUTH_DBS[env], `SELECT ${realSuperAdminCountSql(DEFAULT_TENANT_ID)} AS count`);
			if (typeof row?.count !== 'number') throw new Error('the database gave no count');
			return row.count;
		} catch (error) {
			if (tried >= TRIES) throw error;
			await sleep(tried * 2_000);
		}
	}
}

/** The line to print and the exit code. */
export async function runSuperAdminCheck(count: () => Promise<number>, env: EnvName, warnOnly: boolean): Promise<{ line: string; code: 0 | 1 }> {
	let problem: string;
	try {
		const found = await count();
		if (found > 0) return { line: `PASS  ${env} has ${found} real Super Admin${found === 1 ? '' : 's'}`, code: 0 };
		problem = `${env} has no real Super Admin. Set one up: docs/BOOTSTRAP_ADMIN.md`;
	} catch (error) {
		problem = `Could not check ${env} for a Super Admin: ${error instanceof Error ? error.message : String(error)}`;
	}
	return { line: `::${warnOnly ? 'warning' : 'error'} title=Super admin check::${problem}`, code: warnOnly ? 0 : 1 };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
	const args = process.argv.slice(2);
	const env = args[args.indexOf('--env') + 1] as EnvName;
	if (!args.includes('--env') || !Object.hasOwn(AUTH_DBS, env)) {
		process.stderr.write('usage: check-super-admin.ts --env production|stage|qa [--warn-only]\n');
		process.exit(2);
	}
	const { line, code } = await runSuperAdminCheck(() => countRealSuperAdmins(createCfClient(), env), env, args.includes('--warn-only'));
	process.stdout.write(`${line}\n`);
	process.exitCode = code;
}
