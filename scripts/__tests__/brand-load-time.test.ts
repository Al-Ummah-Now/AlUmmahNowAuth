/**
 * One isolate serves every tenant, so nothing may read `BRAND` while a module loads: that value would
 * be the default tenant's for everyone. Reads belong in a function, or in `perBrand(() => …)`
 * (packages/ui/src/brand/index.ts).
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(import.meta.dirname, '../..');

/** Names in a file that stand for the current tenant's brand: BRAND, and everything built with perBrand anywhere. */
function loadTimeReads(file: string, source: string, lazyNames: ReadonlySet<string>): string[] {
	const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
	const own = new Set<string>();
	for (const s of sf.statements) {
		if (!ts.isImportDeclaration(s) || !s.importClause?.namedBindings || !ts.isNamedImports(s.importClause.namedBindings)) continue;
		for (const e of s.importClause.namedBindings.elements) {
			const name = (e.propertyName ?? e.name).text;
			if ((name === 'BRAND' && /brand\/index/.test((s.moduleSpecifier as ts.StringLiteral).text)) || lazyNames.has(name)) own.add(e.name.text);
		}
	}
	for (const name of perBrandNames(sf)) own.add(name);
	const found: string[] = [];
	const visit = (n: ts.Node): void => {
		if (ts.isFunctionLike(n) || ts.isTypeNode(n) || ts.isImportDeclaration(n) || ts.isTypeAliasDeclaration(n) || ts.isInterfaceDeclaration(n)) return;
		// Passing the object on is fine (`{ en, ar }`); looking inside it is not
		const looksInside =
			(ts.isPropertyAccessExpression(n) || ts.isElementAccessExpression(n) || ts.isSpreadElement(n) || ts.isSpreadAssignment(n)) && ts.isIdentifier(n.expression) && own.has(n.expression.text);
		const calledWith = ts.isCallExpression(n) && n.arguments.some((a) => ts.isIdentifier(a) && own.has(a.text));
		if (looksInside || calledWith) found.push(`${file}:${sf.getLineAndCharacterOfPosition(n.getStart()).line + 1} ${n.getText().slice(0, 80)}`);
		ts.forEachChild(n, visit);
	};
	sf.statements.forEach(visit);
	return found;
}

function perBrandNames(sf: ts.SourceFile): string[] {
	return sf.statements.filter(ts.isVariableStatement).flatMap((s) =>
		s.declarationList.declarations.flatMap((d) => {
			let init = d.initializer;
			while (init && (ts.isAsExpression(init) || ts.isSatisfiesExpression(init))) init = init.expression;
			return init && ts.isCallExpression(init) && init.expression.getText() === 'perBrand' && ts.isIdentifier(d.name) ? [d.name.text] : [];
		})
	);
}

const sources = execFileSync('git', ['ls-files', '-co', '--exclude-standard', 'apps', 'packages'], { cwd: ROOT, encoding: 'utf8' })
	.split('\n')
	.filter((f) => /\/(src|app|workers)\/.*\.tsx?$/.test(f) && !/__tests__|\.test\.|\.d\.ts$|test-setup/.test(f) && !f.startsWith('packages/ui/src/brand/'))
	.map((f) => [f, readFileSync(resolve(ROOT, f), 'utf8')] as const);

describe('the brand is read when the work runs', () => {
	it('no module reads BRAND while it loads', () => {
		const lazy = new Set(sources.filter(([, s]) => s.includes('export const') && s.includes('perBrand(')).flatMap(([f, s]) => perBrandNames(ts.createSourceFile(f, s, ts.ScriptTarget.Latest, true))));
		// Local names, not worth chasing across files
		for (const name of ['COPY', 'CATALOG', 'en', 'ar']) lazy.delete(name);
		expect(sources.flatMap(([f, s]) => loadTimeReads(f, s, lazy))).toEqual([]);
	});

	it('the check sees a load-time read and leaves the allowed ones', () => {
		const head = "import { BRAND, perBrand } from '../brand/index.ts';\n";
		expect(loadTimeReads('a.ts', `${head}const NAME = BRAND.name.en;`, new Set())).toHaveLength(1);
		expect(loadTimeReads('a.ts', `${head}const C = perBrand(() => ({ t: BRAND.name.en })); const T = C.t;`, new Set())).toHaveLength(1);
		expect(loadTimeReads('a.ts', `${head}const C = perBrand(() => ({ t: BRAND.name.en })); const f = () => BRAND.id; function g(b = BRAND) { return b.id; }`, new Set())).toEqual([]);
	});
});
