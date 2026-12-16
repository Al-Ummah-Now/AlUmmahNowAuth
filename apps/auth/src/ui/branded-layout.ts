import { Layout } from '@al-ummah-now/openauth/ui/base';
import { compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { openauthThemeFor } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { BUILTIN_DEFAULT_THEME } from '../../../../packages/ui/src/auth-theme/resolve.ts';

type LayoutOptions = Parameters<typeof Layout>[0];
export type PageTheme = NonNullable<LayoutOptions['theme']>;

/** Supply the brand fields for themes that omit optional imagery or a title. */
export function brandedPageTheme(theme?: PageTheme): PageTheme {
	const fallback = openauthThemeFor(compileBuiltin(BUILTIN_DEFAULT_THEME, '')!);
	if (!theme) return { ...fallback, favicon: fallback.favicon || '/favicon.ico' };
	return {
		...theme,
		title: theme.title || fallback.title,
		logo: theme.logo || fallback.logo,
		favicon: theme.favicon || fallback.favicon || '/favicon.ico',
	};
}

/** Hand-rendered Auth pages always supply a theme to the fork's Layout. */
export function brandedLayout({ theme, ...props }: LayoutOptions): ReturnType<typeof Layout> {
	return Layout({ ...props, theme: brandedPageTheme(theme) });
}
