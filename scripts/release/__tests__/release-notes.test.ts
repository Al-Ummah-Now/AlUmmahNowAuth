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
