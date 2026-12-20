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

export async function writeFreezeActive(config?: FreezeConfig): Promise<boolean> {
  try {
    const value = await config?.get(WRITE_FREEZE_KEY);
    // Unknown values are treated as on so a malformed flag cannot admit a write.
    return value != null && value !== 'off';
  } catch {
    return true;
  }
}

export async function writeFreezeResponse(request: Request, config?: FreezeConfig): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  const probe = request.method === 'GET' && path === '/public/maintenance';
  const safeMethod = ['GET', 'HEAD', 'OPTIONS'].includes(request.method);
  const mutatingRead = /^\/(?:logout|callback)(?:\/|$)/.test(path);
  if (!probe && safeMethod && !mutatingRead) return undefined;
  const headers = {'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*'};
  const active = await writeFreezeActive(config);
  if (probe) return Response.json({active, messages: writeFreezeMessage}, {headers});
  if (active) {
    const locale = request.headers.get('X-App-Locale') ?? request.headers.get('Accept-Language') ?? '';
    const message = writeFreezeMessage[locale.toLowerCase().startsWith('ar') ? 'ar' : 'en'];
    return Response.json({
      success: false, error: message, code: 'maintenance', message, messages: writeFreezeMessage,
    }, {status: 503, headers: {...headers, 'Retry-After': '120'}});
  }
  return undefined;
}
