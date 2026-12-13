import type { RecordInput } from './record.ts';

export type Product = 'auth' | 'profile';
export type ChangeKind = 'new' | 'improved' | 'fixed' | 'security';
export type Pull = { number: number; title: string; body?: string | null; paths?: string[] };

export function releaseAreas(paths: string[]): Product[] {
	const profile = paths.some((path) => path.startsWith('apps/profile/'));
	const auth = paths.some((path) => /^apps\/(auth|admin|audit-consumer)\//.test(path));
	const shared = paths.some((path) => !/^apps\/(profile|auth|admin|audit-consumer)\//.test(path));
	return shared || (!auth && !profile) ? ['auth', 'profile'] : [...(auth ? ['auth' as const] : []), ...(profile ? ['profile' as const] : [])];
}

const descriptions = {
	new: { en: 'This release adds new features.', ar: 'يضيف هذا الإصدار مزايا جديدة.' },
	improved: { en: 'This release includes improvements.', ar: 'يتضمّن هذا الإصدار تحسينات.' },
	fixed: { en: 'This release fixes problems.', ar: 'يُصلح هذا الإصدار بعض المشكلات.' },
	security: { en: 'Security fix', ar: 'إصلاح أمني' },
};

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
			const kinds = new Set(changes.map((pr) => changeKind(pr.title)));
			const summaryKind = (['new', 'fixed', 'improved', 'security'] as const).find((kind) => kinds.has(kind));
			const highlights = changes.map(({ title, body }) => {
				const kind = changeKind(title);
				const en = body?.match(/^Release note:[ \t]*([^\r\n]+)/im)?.[1]?.trim();
				const ar = body?.match(/^Release note \(ar\):[ \t]*([^\r\n]+)/im)?.[1]?.trim();
				return kind !== 'security' && en && ar && !/[\p{Script=Latin}0-9·]/u.test(ar)
					? { en, ar, kind } : { ...descriptions[kind], kind };
			});
			return {
				product,
				summary: summaryKind ? descriptions[summaryKind] : {
					en: 'This version was deployed with no listed changes.',
					ar: 'نُشر هذا الإصدار دون تغييرات مدرجة.',
				},
				highlights: [...new Map(highlights.map((item) => [JSON.stringify(item), item])).values()],
				technical: changes.map(({ number, title, paths }) => ({
					pr: number, title: changeKind(title) === 'security' ? descriptions.security.en : title,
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
