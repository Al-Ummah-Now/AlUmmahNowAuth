/**
 * QA runs the same code as production on its own migration history (`migrations-qa/`), so a migration added to only
 * one of the two directories breaks one of them at run time. The two schemas have to be the same.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../..');

/** What only QA has, and why */
const QA_ONLY = new Map([['CREATE TABLE database_identity (name TEXT PRIMARY KEY);', 'tells the QA database apart from the others']]);

const objects = (file: string) =>
	readFileSync(join(ROOT, file), 'utf8')
		.split('\n')
		.filter((line) => line.startsWith('CREATE '))
		.sort();

describe('QA and production database schemas', () => {
	it('are the same: a new migration goes into migrations/ and migrations-qa/', () => {
		const production = objects('apps/auth/schema.snapshot.sql');
		const qa = objects('apps/auth/schema.qa.snapshot.sql');
		expect(production.length).toBeGreaterThan(20);
		expect(qa.filter((line) => !QA_ONLY.has(line))).toEqual(production);
	});
});
