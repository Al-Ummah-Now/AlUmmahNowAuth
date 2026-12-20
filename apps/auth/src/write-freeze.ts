import { BRAND, perBrand } from '../../../packages/ui/src/brand/index.ts';
// The migration runner sets this key in the existing APP_CONFIG namespace.
export const WRITE_FREEZE_KEY = 'maintenance:write-freeze';
export const writeFreezeMessage = perBrand(() => ({
  en: `${BRAND.name.en} is undergoing maintenance. You can still browse. Please try again shortly.`,
  ar: `تجري أعمال صيانة ${BRAND.nameWithLam.ar}. يمكنك متابعة التصفح، ويرجى إعادة المحاولة بعد قليل.`,
}));

export interface FreezeConfig {
  get(key: string): Promise<string | null>;
}

export const DEFERRED_TOKEN_REVOKE_PATH = '/token/revoke/defer';
const freezeHeaders = {'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*'};

export async function writeFreezeActive(
  config?: FreezeConfig,
  options: { failClosed?: boolean } = {},
): Promise<boolean> {
  try {
    const value = await config?.get(WRITE_FREEZE_KEY);
    // Unknown values are treated as on so a malformed flag cannot admit a write.
    return value != null && value !== 'off';
  } catch {
    return options.failClosed ?? true;
  }
}

export function maintenanceResponse(request: Request): Response {
  const locale = request.headers.get('X-App-Locale') ?? request.headers.get('Accept-Language') ?? '';
  const message = writeFreezeMessage[locale.toLowerCase().startsWith('ar') ? 'ar' : 'en'];
  return Response.json({
    success: false, error: message, code: 'maintenance', message, messages: writeFreezeMessage,
  }, {status: 503, headers: {...freezeHeaders, 'Retry-After': '120', 'X-Error-Expected': 'maintenance'}});
}

export async function writeFreezeResponse(request: Request, config?: FreezeConfig): Promise<Response | undefined> {
  const url = new URL(request.url);
  const path = url.pathname;
  // Deferred sign-out revocation only verifies tokens and enqueues onto MODERATION_QUEUE under freeze.
  if (request.method === 'POST' && path === DEFERRED_TOKEN_REVOKE_PATH) return undefined;
  const probe = request.method === 'GET' && path === '/public/maintenance';
  const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const mutatingRead = /^\/(?:authorize|logout|callback|platform)(?:\/|$)|\/callback(?:\/|$)/.test(path)
    || (path.startsWith('/test/email/') && url.searchParams.get('consume') === '1');
  if (!probe && safeMethod && !mutatingRead) return undefined;
  const active = await writeFreezeActive(config);
  if (probe) return Response.json({active, messages: writeFreezeMessage}, {headers: freezeHeaders});
  if (active) return maintenanceResponse(request);
  return undefined;
}
