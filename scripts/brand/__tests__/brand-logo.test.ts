import { describe, expect, it } from 'vitest';
import { ALUMMAHNOW_BRAND } from '../../../packages/ui/src/brand/default/brand.ts';
import { brandIconOverrides } from '../../../packages/ui/src/nav/brand-logo.ts';
import { faviconSvgPath } from '../../../packages/ui/src/app-icons/serve.ts';
import type { StoredPackage } from '../../../packages/ui/src/auth-theme/types.ts';

describe('brandIconOverrides', () => {
	it('returns empty overrides for default Al Ummah Now brand', () => {
		expect(brandIconOverrides(ALUMMAHNOW_BRAND)).toEqual({});
		expect(faviconSvgPath('qa', ALUMMAHNOW_BRAND)).toBe('/favicon-qa.svg');
	});

	it('resolves header logo and favicon from default theme imagery for white-label brands', () => {
		const brand = {
			...ALUMMAHNOW_BRAND,
			id: 'hamzalabs',
			theme: { ...ALUMMAHNOW_BRAND.theme, defaultThemeId: 'hamza-labs' },
		};
		const pkg = {
			theme: {
				imagery: {
					icon192: 'assets/icon-192.png',
					favicon: 'assets/favicon.ico',
					logo: { light: 'assets/icon-192.png', dark: 'assets/icon-192.png' },
				},
			},
			assets: {
				'assets/icon-192.png': { hash: 'h_icon', type: 'image/png', size: 3 },
				'assets/favicon.ico': { hash: 'h_fav', type: 'image/x-icon', size: 3 },
			},
		} as unknown as StoredPackage;
		const blobs = {
			h_icon: { type: 'image/png', base64: 'aWNvbg==' },
			h_fav: { type: 'image/x-icon', base64: 'ZmF2' },
		};

		const overrides = brandIconOverrides(
			brand,
			(id) => (id === 'hamza-labs' ? pkg : undefined),
			(h) => blobs[h as keyof typeof blobs],
		);

		expect(overrides['/brand/logo-64.webp']).toEqual({ type: 'image/png', body: 'aWNvbg==' });
		expect(overrides['/icon-192.png']).toEqual({ type: 'image/png', body: 'aWNvbg==' });
		expect(overrides['/apple-touch-icon.png']).toEqual({ type: 'image/png', body: 'aWNvbg==' });
		expect(overrides['/favicon.ico']).toEqual({ type: 'image/x-icon', body: 'ZmF2' });
		expect(faviconSvgPath('qa', brand)).toBeNull();
	});
});
