/** Every row of openauth_atomic and every KV record that still has the address in it, in its key or its value. */
export async function tracesOf(env: { AUTH_DB: D1Database; AUTH_STORAGE: KVNamespace }, address: string): Promise<string[]> {
	const traces: string[] = [];
	const look = (where: string, text: string) => {
		if ([text, decodeURIComponent(text.replace(/%(?![0-9a-f]{2})/gi, '%25'))].some((t) => t.toLowerCase().includes(address.toLowerCase()))) traces.push(where);
	};
	const { results } = await env.AUTH_DB.prepare('SELECT key, value FROM openauth_atomic').all<{ key: string; value: string }>();
	for (const row of results) look(`D1 ${row.key}`, `${row.key}\n${row.value}`);
	let cursor: string | undefined;
	do {
		const page = await env.AUTH_STORAGE.list({ cursor });
		for (const { name } of page.keys) look(`KV ${name}`, `${name}\n${await env.AUTH_STORAGE.get(name)}`);
		cursor = page.list_complete ? undefined : page.cursor;
	} while (cursor);
	return traces;
}
