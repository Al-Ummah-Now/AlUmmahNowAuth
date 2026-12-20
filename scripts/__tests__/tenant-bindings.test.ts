/**
 * Every binding and variable of the Workers has a tenant rule (packages/tenancy/src/bindings.ts). A new
 * one without a rule would throw for every tenant but the default one, so this fails first.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import ts from 'typescript';
import { BINDING_RULES } from '../../packages/tenancy/src/bindings.ts';

const ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
/** Resolved apart from the table: it means a different address in each app. */
const SPECIAL = new Set(['APP_URL']);

function names(config: unknown): string[] {
	if (Array.isArray(config)) return config.flatMap(names);
	if (!config || typeof config !== 'object') return [];
	return Object.entries(config).flatMap(([key, value]) => {
		if (key === 'vars') return Object.keys(value as object);
		if ((key === 'binding' || key === 'name') && typeof value === 'string' && /^[A-Z][A-Z0-9_]*$/.test(value)) return [value];
		return names(value);
	});
}

describe('tenant rules for bindings', () => {
	const files = ['auth', 'profile', 'admin', 'audit-consumer'].flatMap((app) =>
		readdirSync(join(ROOT, 'apps', app)).filter((f) => /^wrangler.*\.jsonc?$/.test(f)).map((f) => join('apps', app, f))
	);

	it.each(files)('%s', (file) => {
		const { config, error } = ts.parseConfigFileTextToJson(file, readFileSync(join(ROOT, file), 'utf8'));
		expect(error).toBeUndefined();
		const found = [...new Set(names(config))].map((n) => n.replace(/__.*$/, ''));
		expect(found.length).toBeGreaterThan(0);
		expect(found.filter((n) => !SPECIAL.has(n) && !(n in BINDING_RULES))).toEqual([]);
	});
});
