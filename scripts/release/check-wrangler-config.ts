/**
 * Release-pipeline config check (SPEC §8). Runs in CI and before every deploy:
 *   node --experimental-strip-types scripts/release/check-wrangler-config.ts
 * Exits 1 and lists every problem if a deployed config or deploy command is wrong.
 */
import { fileURLToPath } from 'node:url';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { APPS } from './apps.ts';
import { parseJsonc } from './jsonc.ts';
import { checkApp, resolveEnv, type WranglerConfig } from './wrangler-config.ts';
import { checkDeployCommands, scanPackageScripts, scanWorkflow, type DeployCommand } from './deploy-commands.ts';

export function runCheck(root: string): string[] {
	const errors: string[] = [];

	for (const rule of APPS) {
		const path = join(root, rule.configPath);
		if (!existsSync(path)) {
			errors.push(`${rule.app}: ${rule.configPath} not found`);
			continue;
		}
		errors.push(...checkApp(rule, parseJsonc(readFileSync(path, 'utf8')) as WranglerConfig));
	}
	for (const dir of new Set(APPS.map((rule) => rule.dir))) {
		if (!existsSync(join(root, dir))) continue;
		for (const file of readdirSync(join(root, dir)).filter((f) => /^wrangler.*\.jsonc?$/.test(f))) {
			errors.push(...checkNoBootstrapEmails(`${dir}/${file}`, readFileSync(join(root, dir, file), 'utf8')));
		}
	}

	errors.push(...checkAccountEvents(root));

	const commands: DeployCommand[] = [];
	const workflowDir = join(root, '.github/workflows');
	if (existsSync(workflowDir)) {
		for (const file of readdirSync(workflowDir).filter((f) => /\.ya?ml$/.test(f))) {
			commands.push(...scanWorkflow(`.github/workflows/${file}`, readFileSync(join(workflowDir, file), 'utf8')));
		}
	}
	for (const rule of APPS) {
		const pkgPath = join(root, rule.dir, 'package.json');
		if (existsSync(pkgPath)) {
			commands.push(...scanPackageScripts(`${rule.dir}/package.json`, rule.dir, JSON.parse(readFileSync(pkgPath, 'utf8'))));
		}
	}
	errors.push(...checkDeployCommands(commands, APPS));
	return errors;
}

/** Who may become the first Super Admin is a Worker secret (docs/BOOTSTRAP_ADMIN.md): this repository is public. */
export function checkNoBootstrapEmails(path: string, text: string): string[] {
	return text.includes('BOOTSTRAP_ADMIN_EMAILS') ? [`${path}: BOOTSTRAP_ADMIN_EMAILS must be a Worker secret, never in a config file`] : [];
}

/** The admin shows Account events exactly where the Auth server sends them (#507): the same ACCOUNT_EVENTS in every environment. */
export function checkAccountEvents(root: string, read = (path: string) => readFileSync(join(root, path), 'utf8')): string[] {
	const value = (path: string, env: string | null) => resolveEnv(parseJsonc(read(path)) as WranglerConfig, env).vars.ACCOUNT_EVENTS;
	const pairs: [where: string, auth: [string, string | null], admin: [string, string | null]][] = [
		['production', ['apps/auth/wrangler.json', 'production'], ['apps/admin/wrangler.json', null]],
		['stage', ['apps/auth/wrangler.json', 'stage'], ['apps/admin/wrangler.json', 'stage']],
		['qa', ['apps/auth/wrangler.qa.json', null], ['apps/admin/wrangler.qa.json', null]],
		['dev', ['apps/auth/wrangler.dev.json', null], ['apps/admin/wrangler.dev.json', null]],
	];
	return pairs.flatMap(([where, auth, admin]) => {
		const [a, b] = [value(...auth), value(...admin)];
		return a === b ? [] : [`${where}: vars.ACCOUNT_EVENTS is ${JSON.stringify(a)} in auth and ${JSON.stringify(b)} in admin; they must match`];
	});
}

const isMain = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMain) {
	const root = resolve(process.argv[2] ?? process.cwd());
	const errors = runCheck(root);
	if (errors.length > 0) {
		process.stderr.write(`Wrangler config check failed (${errors.length}):\n${errors.map((e) => `  - ${e}`).join('\n')}\n`);
		process.exit(1);
	}
	process.stdout.write(`Wrangler config check passed (${APPS.map((a) => a.app).join(', ')}).\n`);
}
