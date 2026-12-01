/**
 * OpenAuth 1.2.3's client kept its discovery/JWKS load in a module-level cache, pending fetch
 * included. In Workers a fetch belongs to the request that started it: when that request ends
 * first, every other request awaiting it throws "This promise was created by a request that has
 * since ended, so it can never settle" (AlUmmahNow#2199, the same safety net as AlUmmahNow#2195).
 * Al-Ummah-Now/openauth#71 stops sharing pending fetches; this stays as a safety net.
 */
const CROSS_REQUEST =
  /request that has since ended|can never settle|on behalf of a different request/i;

export function isCrossRequestError(error: unknown): boolean {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  return CROSS_REQUEST.test(message);
}

type Verifying = { verify: (...args: any[]) => Promise<any> };

/** `client` whose verify drops the shared key cache and verifies once more on exactly that error. */
export function withCrossRequestRetry<C extends Verifying>(
  client: C,
  clearCache: () => void,
): C {
  const verify = client.verify.bind(client);
  return {
    ...client,
    verify: async (...args: unknown[]) => {
      try {
        return await verify(...args);
      } catch (error) {
        if (!isCrossRequestError(error)) throw error;
        clearCache();
        return verify(...args);
      }
    },
  };
}
