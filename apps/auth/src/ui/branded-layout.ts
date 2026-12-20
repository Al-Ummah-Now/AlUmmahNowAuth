import { Layout } from '@al-ummah-now/openauth/ui/base';
import { compileBuiltin } from '../../../../packages/ui/src/auth-theme/builtin.ts';
import { openauthThemeFor } from '../../../../packages/ui/src/auth-theme/compile.ts';
import { LOGO_SRC } from '../../../../packages/ui/src/nav/page-header.ts';
import { builtinDefaultTheme } from '../../../../packages/ui/src/auth-theme/resolve.ts';

type LayoutOptions = Parameters<typeof Layout>[0];
export type PageTheme = NonNullable<LayoutOptions['theme']>;

/** Supply the brand fields for themes that omit optional imagery or a title. */
export function brandedPageTheme(theme?: PageTheme): PageTheme {
	const fallback = openauthThemeFor(compileBuiltin(builtinDefaultTheme(), '')!);
	if (!theme) return brandedPageTheme(fallback);
	return {
		...theme,
		title: theme.title || fallback.title,
		// A brand with no logo in its theme: the mark its Worker serves (themes/favicon.ts)
		logo: theme.logo || fallback.logo || { light: LOGO_SRC, dark: LOGO_SRC },
		favicon: theme.favicon || fallback.favicon || '/favicon.ico',
	};
}

/** Hand-rendered Auth pages always supply a theme to the fork's Layout. */
export function brandedLayout({ theme, ...props }: LayoutOptions): ReturnType<typeof Layout> {
	return Layout({ ...props, theme: brandedPageTheme(theme) });
}
