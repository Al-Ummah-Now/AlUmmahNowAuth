import { beforeAll, expect, it, vi } from 'vitest';
import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import worker from '../index';
import { setupDatabase } from '../test-setup';
import { PROFILE, registerTestClients } from './helpers/clients';
import { logger } from '../logger';
import { describeError, observeAuthorization } from '../errors/authorize';
import { clearKeyCache } from '@al-ummah-now/openauth/keys';
import { authStorage } from '../storage/auth-storage';

beforeAll(async () => {
	await setupDatabase();
	await registerTestClients();
});

async function authorize(state: string, environment = env as unknown as Env) {
	const params = new URLSearchParams({ client_id: PROFILE.id, response_type: 'code', state, redirect_uri: PROFILE.redirect });
	const ctx = createExecutionContext();
	const response = await worker.fetch(
		new Request(`http://localhost:3301/authorize?${params}`, { headers: { host: 'localhost:3301' }, redirect: 'manual' }),
		environment, ctx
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
			errorName: 'TypeError', errorMessage: expect.stringContaining('is not a function'),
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

/** The environment with every read of the encryption key index answered by `read`. */
function withKeyReads(read: () => Promise<never>): Env {
	const real = env as unknown as Env;
	const AUTH_DB = new Proxy(real.AUTH_DB, {
		get(db, name) {
			const value = Reflect.get(db, name);
			if (name !== 'prepare') return typeof value === 'function' ? value.bind(db) : value;
			return (sql: string) => {
				const statement = db.prepare(sql);
				if (!/^\s*SELECT/i.test(sql) || !sql.includes('openauth_atomic')) return statement;
				return new Proxy(statement, {
					get(target, key) {
						if (key !== 'bind') return Reflect.get(target, key).bind(target);
						return (...args: unknown[]) => args.includes('keys:encryption')
							? { first: read, all: read, raw: read, run: read }
							: target.bind(...args);
					},
				});
			};
		},
	});
	return { ...real, AUTH_DB };
}

it('signs in on the next request after the encryption key failed to load', async () => {
	clearKeyCache();
	const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
	try {
		const failed = await authorize('first', withKeyReads(() => Promise.reject(new Error('D1_ERROR: storage unavailable for someone@example.com'))));
		expect(new URL(failed.headers.get('location')!).searchParams.get('error')).toBe('server_error');
		expect(log).toHaveBeenCalledWith('Authorization failed', expect.objectContaining({
			encryptionIndexRead: 'read_failed', errorName: 'Error', errorMessage: 'D1_ERROR: storage unavailable for [email]',
		}));
		const next = await authorize('second');
		expect(next.headers.get('location')).toMatch(/^\/password\/authorize/);
	} finally {
		log.mockRestore();
	}
});

it('signs in while another request is stuck loading the encryption key', async () => {
	clearKeyCache();
	let started!: () => void;
	const loading = new Promise<void>((resolve) => { started = resolve; });
	void authorize('stuck', withKeyReads(() => { started(); return new Promise<never>(() => {}); }));
	await loading;
	const next = await authorize('next');
	expect(next.headers.get('location')).toMatch(/^\/password\/authorize/);
});

it('describes an error without any value from it', () => {
	const message = (text: string) => describeError(new Error(text)).errorMessage;
	expect(message('This promise was created by a request that has since ended')).toBe('This promise was created by a request that has since ended');
	expect(message("Cannot read properties of undefined (reading 'public')")).toBe('Cannot read properties of undefined (reading [value])');
	expect(message(`Unexpected token 'x', "{"keys":[{"privateKey":"secret-part"... is not valid JSON`)).not.toContain('secret-part');
	const pem = (edge: string) => `-----${edge} PRIVATE KEY-----`;
	expect(message(`bad key ${pem('BEGIN')}\nabc def\n${pem('END')} here`)).toBe('bad key [key] here');
	expect(message('token eyJhbGciOi.eyJzdWIi.c2ln1234 at https://example.test/?code=abc')).not.toMatch(/eyJ|c2ln|abc/);
	expect(message('id 0b7d1c52-6a0e-4a5f-9a39-0a1b2c3d4e5f missing')).toBe('id [value] missing');
	expect(message('x '.repeat(500)).length).toBeLessThanOrEqual(200);
	expect(describeError(undefined)).toEqual({ errorName: 'undefined', errorMessage: '' });
});

it('accepts long Unicode state', async () => {
	const response = await authorize('界'.repeat(2048));
	expect(response.headers.get('location')?.startsWith('/password/authorize')).toBe(true);
});
