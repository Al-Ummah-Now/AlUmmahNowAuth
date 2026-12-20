/**
 * The client registry as the issuer sees it for a request from a metadata-document (CIMD) client:
 * Auth's D1, plus that one client, built from its validated document (cimd.ts). It is a public
 * client (no secret, so PKCE S256 is required), may use the code and refresh grants and only its
 * document's redirect_uris. Nothing is written to oauth_clients.
 */
import { currentTenantId } from '../../../../packages/tenancy/src/index.ts';
import type { MetadataClient } from './cimd';

/** The oauth_clients row of a metadata client, in the shape openauth's adapter reads. */
export function metadataClientRow(client: MetadataClient) {
	return {
		id: client.clientId,
		tenant_id: currentTenantId(),
		name: client.name,
		client_secret_hash: null,
		grant_types: JSON.stringify(['authorization_code', 'refresh_token']),
		scopes: JSON.stringify([]),
		redirect_uris: JSON.stringify(client.redirectUris),
		// "native": QA's bootstrap-secrets never gives it a secret; cimd marks it for the consent screen
		metadata: JSON.stringify({ type: 'native', cimd: true, domain: client.domain, ...(client.logoUri ? { logo_uri: client.logoUri } : {}) }),
		enabled: 1,
		created_at: 0,
		updated_at: 0,
	};
}

/**
 * `db`, where any `... FROM oauth_clients ...` statement whose first bound value is this client's
 * id reads its row. Every other statement is untouched.
 */
export function withMetadataClient<T extends D1Database>(db: T, client: MetadataClient): T {
	const row = metadataClientRow(client);
	const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
		new Proxy(statement, {
			get(target, property) {
				if (property === 'bind') {
					return (...values: unknown[]) => {
						const bound = target.bind(...values);
						if (values[0] !== client.clientId) return bound;
						return new Proxy(bound, {
							get(inner, prop) {
								if (prop === 'first') return async () => ({ ...row });
								if (prop === 'all') return async () => ({ results: [{ ...row }], success: true, meta: {} });
								const value = Reflect.get(inner, prop);
								return typeof value === 'function' ? value.bind(inner) : value;
							},
						});
					};
				}
				const value = Reflect.get(target, property);
				return typeof value === 'function' ? value.bind(target) : value;
			},
		});

	return new Proxy(db, {
		get(target, property) {
			if (property === 'prepare') {
				return (query: string) => {
					const statement = target.prepare(query);
					return /from\s+oauth_clients/i.test(query) && !/^\s*(insert|update|delete)/i.test(query) ? wrap(statement) : statement;
				};
			}
			const value = Reflect.get(target, property);
			return typeof value === 'function' ? value.bind(target) : value;
		},
	});
}
