import { expect, it } from 'vitest';
import { applyLogLevel } from '../../../../packages/ui/src/log-level';

it('suppresses dependency access logs even at the Auth debug level', () => {
	applyLogLevel('debug');
	const normal = console.log;
	try {
		applyLogLevel('debug', true);
		expect(console.log).not.toBe(normal);
	} finally {
		applyLogLevel('debug');
	}
	expect(console.log).toBe(normal);
});
