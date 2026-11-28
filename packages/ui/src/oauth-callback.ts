function parameter(params: URLSearchParams, key: string, pattern: RegExp): string | null {
  const values = params.getAll(key);
  const [value] = values;
  return values.length === 1 && pattern.test(value) ? value : null;
}

/** Callback values are single, bounded opaque identifiers before state matching and token exchange. */
export function readOAuthCallback(params: URLSearchParams): { state: string | null; code: string | null; error: string | null } {
  return {
    state: parameter(params, 'state', /^[A-Za-z0-9_-]{1,128}$/),
    code: parameter(params, 'code', /^[A-Za-z0-9._~-]{1,512}$/),
    error: parameter(params, 'error', /^[a-z0-9_]{1,64}$/i) ?? (params.has('error') ? 'invalid_request' : null),
  };
}
