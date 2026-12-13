import { releaseEditorial } from './pr-release-note.mjs';
import type { RecordInput } from './record.ts';

export type Product = 'auth' | 'profile';
export type ChangeKind = 'new' | 'improved' | 'fixed' | 'security';
export type Pull = { number: number; title: string; body?: string | null; author?: string; paths?: string[] };

export function releaseAreas(paths: string[]): Product[] {
	const profile = paths.some((path) => path.startsWith('apps/profile/'));
	const auth = paths.some((path) => /^apps\/(auth|admin|audit-consumer)\//.test(path));
	const shared = paths.some((path) => !/^apps\/(profile|auth|admin|audit-consumer)\//.test(path));
	return shared || (!auth && !profile) ? ['auth', 'profile'] : [...(auth ? ['auth' as const] : []), ...(profile ? ['profile' as const] : [])];
}

export function changeKind(title: string): ChangeKind {
	if (/\b(security|vulnerability|CVE-\d+)\b/i.test(title)) return 'security';
	if (/^feat(ure)?\b/i.test(title)) return 'new';
	if (/^fix\b/i.test(title)) return 'fixed';
	return 'improved';
}

export function notesAsset(input: RecordInput, tag: string, publishedAt: string) {
	const url = `https://github.com/${input.repo}`;
	return {
		schema: 1,
		repo: input.repo.split('/').at(-1),
		tag,
		publishedAt,
		previousTag: input.previous,
		compareUrl: input.previous ? `${url}/compare/${input.previous}...${tag}` : null,
		status: 'live',
		rollbackUrl: `${url}/actions/workflows/rollback.yml`,
		products: (['auth', 'profile'] as const).map((product) => {
			const changes = input.prs.filter((pr) => releaseAreas(pr.paths ?? []).includes(product));
			return {
				product,
				...releaseEditorial(changes, changeKind),
				technical: changes.map(({ number, title, paths }) => ({
					pr: number, title: changeKind(title) === 'security' ? 'Security fix' : title,
					url: `${url}/pull/${number}`,
					area: [...new Set((paths ?? []).map((path) => /^apps\/([^/]+)\//.exec(path)?.[1] ?? 'shared'))].join(', ') || 'shared',
				})),
				migrations: product === 'auth' ? input.migrations : [],
				deployed: input.released.filter(({ app }) => (app === 'profile') === (product === 'profile')).map(({ worker, candidate, previous }) => ({
					name: worker, version: candidate, previous,
				})),
			};
		}),
	};
}
