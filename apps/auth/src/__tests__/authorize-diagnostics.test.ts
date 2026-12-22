import { beforeAll, expect, it, vi } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../index';
import { setupDatabase } from '../test-setup';
import { PROFILE, registerTestClients } from './helpers/clients';
import { logger } from '../logger';
import { observeAuthorization } from '../errors/authorize';
import { authStorage } from '../storage/auth-storage';

beforeAll(async () => {
	await setupDatabase();
	await registerTestClients();
});

async function authorize(state: string) {
	const params = new URLSearchParams({ client_id: PROFILE.id, response_type: 'code', state, redirect_uri: PROFILE.redirect });
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request(`http://localhost:3301/authorize?${params}`, { headers: { host: 'localhost:3301' }, redirect: 'manual' }),
		env as unknown as Env, ctx
	);
	await waitOnExecutionContext(ctx);
	return response;
}

it('reports an internal authorization failure without copying the request or redirect', async () => {
	const db = (env as unknown as Env).AUTH_DB;
	const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
	await db.prepare('INSERT INTO openauth_atomic (key, value) VALUES (?, ?)').bind('keys:encryption', '{"keys":{}}').run();
	try {
		const response = await authorize('opaque-marker');
		expect(response.status).toBe(302);
		expect(new URL(response.headers.get('location')!).searchParams.get('error')).toBe('server_error');
		expect(log).toHaveBeenCalledWith('Authorization failed', {
			requestId: expect.any(String), route: '/authorize', category: 'server_error', httpStatus: 302, encryptionIndexRead: 'invalid_shape',
		});
		expect(JSON.stringify(log.mock.calls)).not.toContain('opaque-marker');
	} finally {
		await db.prepare('DELETE FROM openauth_atomic WHERE key = ?').bind('keys:encryption').run();
		log.mockRestore();
	}
});

it('records failed reads without changing them and ignores ordinary OAuth errors', async () => {
	const storage = authStorage(env as unknown as Env);
	const readError = new Error('private-marker');
	storage.atomic!.get = async () => { throw readError; };
	const observed = observeAuthorization(storage, 'request');
	const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
	try {
		const redirect = (error: string) => Response.redirect(`https://example.test/?error=${error}&state=opaque-marker`);
		observed.logFailure(redirect('login_required'));
		expect(log).not.toHaveBeenCalled();
		await expect(observed.storage.atomic!.get(['keys:encryption'])).rejects.toBe(readError);
		observed.logFailure(redirect('server_error'));
		expect(log).toHaveBeenCalledWith('Authorization failed', expect.objectContaining({ encryptionIndexRead: 'read_failed' }));
		expect(JSON.stringify(log.mock.calls)).not.toContain('marker');
	} finally {
		log.mockRestore();
	}
});

it('accepts long Unicode state', async () => {
	const response = await authorize('界'.repeat(2048));
	expect(response.headers.get('location')?.startsWith('/password/authorize')).toBe(true);
});
