import { BRAND, perBrand } from '../../../packages/ui/src/brand/index.ts';

/**
 * Staff-only native admin clients (BRAND.clients.adminNative): a refresh at one of
 * them is refused once the user holds no staff role, so losing the role signs every
 * native admin install out at its next refresh.
 */
export const ADMIN_NATIVE_CLIENT_IDS: ReadonlySet<string> = perBrand(() => new Set(BRAND.clients.adminNative), 'set');
