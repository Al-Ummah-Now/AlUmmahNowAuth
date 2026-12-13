import { expect, it } from 'vitest';
import { releaseAreas } from '../release-notes.ts';

it('assigns shared code to both products and keeps product-specific changes separate', () => {
	expect(releaseAreas(['apps/profile/src/index.ts'])).toEqual(['profile']);
	expect(releaseAreas(['apps/auth/src/index.ts', 'apps/admin/workers/app.ts'])).toEqual(['auth']);
	expect(releaseAreas(['packages/ui/src/index.ts'])).toEqual(['auth', 'profile']);
});

import { rolledWorkers } from '../mark-rollback.ts';

it('marks the release that lost traffic, including individual worker rollbacks', () => {
	const worker = { worker: 'auth', current: 'v2', target: 'v1' };
	expect(rolledWorkers('| `auth` | `v2` | `v1` |', [worker])).toEqual([worker]);
	expect(rolledWorkers('| `auth` | `v1` | `v2` |', [worker])).toEqual([]);
});

import { BUILD_VERSION_PATH, withVersionUpdate } from '../../../packages/ui/src/version-update.ts';

it('serves a tiny no-store response with the production release tag or QA commit', async () => {
	const handler = withVersionUpdate('auth', { fetch: (_request: Request, _env: { CF_VERSION_METADATA: { tag: string } }) => new Response('page') });
	const request = new Request(`https://auth.example${BUILD_VERSION_PATH}`);
	for (const [field, tag] of [['version', 'v2026.12.12'], ['commit', 'a'.repeat(40)]]) {
		const response = await handler.fetch(request, { CF_VERSION_METADATA: { tag } });
		expect(response.headers.get('Cache-Control')).toBe('no-store');
		expect(await response.json()).toEqual({ [field]: tag });
	}
});
