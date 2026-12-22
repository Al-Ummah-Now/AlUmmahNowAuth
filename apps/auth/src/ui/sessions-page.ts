/**
 * "Sessions and devices" (/settings/sessions): where the signed-in person is signed in, with
 * "Sign out" for one device and for all the others.
 *
 * Drawn in openauth's sign-in Layout like the passkey pages, with the request's theme, en/ar
 * (right to left) from `?lang=`. Every sign-out is confirmed in the page (confirm-dialog.ts).
 * A device is named by its browser and system only; its network address is not shown.
 */
import { html, raw } from 'hono/html';
import type { Theme } from '@al-ummah-now/openauth/ui/theme';
import { formatDate, formatList, formatNumber, formatRelative, formatTime } from '../../../../packages/ui/src/format.ts';
import { coarseAgent, type Browser, type Os } from '../passkeys/agent';
import type { Device } from '../revocation/devices';
import { brandedLayout } from './branded-layout';
import { CONFIRM_COPY, confirmAttributes, renderConfirmDialog, type UiLocale } from './confirm-dialog';

export const SESSIONS_PATH = '/settings/sessions';

/** What the page says after a sign-out (`?done=`). */
export const SESSIONS_RESULTS = ['device', 'others', 'gone', 'failed'] as const;
export type SessionsResult = (typeof SESSIONS_RESULTS)[number];

export const sessionsPath = (locale: UiLocale, done?: SessionsResult): string => {
	const query = new URLSearchParams({ ...(done ? { done } : {}), ...(locale === 'ar' ? { lang: 'ar' } : {}) }).toString();
	return query ? `${SESSIONS_PATH}?${query}` : SESSIONS_PATH;
};

const englishMinutes = (n: number) => `${formatNumber(n, 'en')} ${n === 1 ? 'minute' : 'minutes'}`;

/** «دقيقة» agrees with its number. */
function arabicMinutes(n: number): string {
	if (n === 1) return 'دقيقة واحدة';
	if (n === 2) return 'دقيقتين';
	return `${formatNumber(n, 'ar')} ${n % 100 >= 3 && n % 100 <= 10 ? 'دقائق' : 'دقيقة'}`;
}

const COPY = {
	en: {
		title: 'Sessions and devices',
		intro: "These devices are signed in to your account. If you don't recognise one, sign it out.",
		onlyThis: 'You are signed in on this device only.',
		thisDevice: 'This device',
		activeNow: 'Active now',
		lastUsed: (when: string) => `Last used ${when}`,
		signedIn: (when: string) => `Signed in ${when}`,
		signOutNamed: (device: string) => `Sign out ${device}`,
		signOutOthers: 'Sign out all other devices',
		delay: (n: number) => `After you sign a device out, apps open on it can keep working for up to ${englishMinutes(n)}.`,
		delayNow: (n: number) => `Apps already open there can keep working for up to ${englishMinutes(n)}.`,
		back: 'Back to your account',
		browser: 'Web browser',
		unknown: 'Unknown device',
		on: (browser: string, os: string) => `${browser} on ${os}`,
		results: {
			device: 'The device is signed out.',
			others: 'All your other devices are signed out.',
			gone: 'That device was already signed out.',
			failed: "We couldn't finish signing out. Try again in a few minutes.",
		},
	},
	ar: {
		title: 'الجلسات والأجهزة',
		intro: 'هذه هي الأجهزة المسجّل دخولها إلى حسابك. إن لم تتعرّف على أحدها فسجّل خروجه.',
		onlyThis: 'حسابك مسجّل الدخول على هذا الجهاز فقط.',
		thisDevice: 'هذا الجهاز',
		activeNow: 'نشط الآن',
		lastUsed: (when: string) => `آخر استخدام ${when}`,
		signedIn: (when: string) => `تسجيل الدخول في ${when}`,
		signOutNamed: (device: string) => `تسجيل الخروج من ${device}`,
		signOutOthers: 'تسجيل الخروج من كل الأجهزة الأخرى',
		delay: (n: number) => `بعد تسجيل خروج جهاز، قد تواصل التطبيقات المفتوحة عليه العمل مدة تصل إلى ${arabicMinutes(n)}.`,
		delayNow: (n: number) => `قد تواصل التطبيقات المفتوحة هناك العمل مدة تصل إلى ${arabicMinutes(n)}.`,
		back: 'العودة إلى حسابك',
		browser: 'متصفح ويب',
		unknown: 'جهاز غير معروف',
		on: (browser: string, os: string) => `${browser} على ${os}`,
		results: {
			device: 'سُجّل خروج الجهاز.',
			others: 'سُجّل خروج كل أجهزتك الأخرى.',
			gone: 'سبق تسجيل خروج ذلك الجهاز.',
			failed: 'تعذّر إكمال تسجيل الخروج. حاول مجددًا بعد بضع دقائق.',
		},
	},
} as const;

const BROWSERS: Record<Exclude<Browser, 'Other'>, string> = {
	Edge: 'إيدج',
	Opera: 'أوبرا',
	'Samsung Internet': 'متصفح سامسونج',
	Firefox: 'فايرفوكس',
	Chrome: 'كروم',
	Safari: 'سفاري',
};

const SYSTEMS: Record<Exclude<Os, 'Other'>, { en: string; ar: string; icon: IconName }> = {
	iOS: { en: 'iPhone', ar: 'آيفون', icon: 'phone' },
	iPadOS: { en: 'iPad', ar: 'آيباد', icon: 'tablet' },
	Android: { en: 'Android', ar: 'أندرويد', icon: 'phone' },
	Windows: { en: 'Windows', ar: 'ويندوز', icon: 'computer' },
	macOS: { en: 'Mac', ar: 'ماك', icon: 'computer' },
	ChromeOS: { en: 'ChromeOS', ar: 'كروم أو إس', icon: 'computer' },
	Linux: { en: 'Linux', ar: 'لينكس', icon: 'computer' },
};

type IconName = 'phone' | 'tablet' | 'computer' | 'tv' | 'terminal' | 'browser';

/** What a sign-in without a known browser runs on, from the registered app's name ("Viewer (TV)"). */
const APP_KINDS: { match: RegExp; en: string; ar: string; icon: IconName }[] = [
	{ match: /\bTV\b/i, en: 'TV', ar: 'تلفاز', icon: 'tv' },
	{ match: /\bcommand line\b|\bCLI\b/i, en: 'Command line', ar: 'سطر الأوامر', icon: 'terminal' },
	{ match: /\b(iOS|Android|mobile)\b/i, en: 'Phone or tablet', ar: 'هاتف أو جهاز لوحي', icon: 'phone' },
	{ match: /\b(desktop|macOS|Windows)\b/i, en: 'Computer', ar: 'حاسوب', icon: 'computer' },
];

/** lucide shapes, as on the family's other pages. */
const ICONS: Record<IconName, string> = {
	phone: '<rect width="14" height="20" x="5" y="2" rx="2"/><path d="M12 18h.01"/>',
	tablet: '<rect width="16" height="20" x="4" y="2" rx="2"/><path d="M12 18h.01"/>',
	computer: '<path d="M18 5a2 2 0 0 1 2 2v8.5a2 2 0 0 0 .2.9l1.1 2.2a1 1 0 0 1-.9 1.4H3.6a1 1 0 0 1-.9-1.4l1.1-2.2a2 2 0 0 0 .2-.9V7a2 2 0 0 1 2-2z"/><path d="M20 16H4"/>',
	tv: '<rect width="20" height="15" x="2" y="7" rx="2"/><path d="m17 2-5 5-5-5"/>',
	terminal: '<path d="m4 17 6-6-6-6"/><path d="M12 19h8"/>',
	browser: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
};

const icon = (name: IconName) =>
	raw(`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`);

/** "Chrome on Windows"; without a known browser, the kind of device its app runs on, else the app. */
export function deviceName(device: Pick<Device, 'userAgent' | 'apps' | 'sid'>, locale: UiLocale): { name: string; icon: IconName } {
	const t = COPY[locale];
	const agent = coarseAgent(device.userAgent);
	const browser = agent.browser === 'Other' ? null : locale === 'ar' ? BROWSERS[agent.browser] : agent.browser;
	const system = agent.os === 'Other' ? null : SYSTEMS[agent.os];
	if (system) return { name: browser ? t.on(browser, system[locale]) : system[locale], icon: system.icon };
	if (browser) return { name: browser, icon: 'browser' };
	const kind = APP_KINDS.find((k) => device.apps.some((a) => k.match.test(a.name)));
	if (kind) return { name: kind[locale], icon: kind.icon };
	// Only a browser sign-in has a session id
	if (device.sid) return { name: t.browser, icon: 'browser' };
	// On the Arabic page an app without an Arabic name is not named (client-validation.ts)
	const apps = [...new Set(device.apps.flatMap((a) => (locale === 'ar' ? (a.nameAr ?? []) : a.name)))];
	return { name: apps.length ? formatList(apps, locale) : t.unknown, icon: 'computer' };
}

const STYLE = `
:root [data-component="center"]:has([data-page="sessions"]) { width:min(34rem, calc(100vw - 32px)); }
[data-page="sessions"] { display:flex; flex-direction:column; gap:1rem; }
[data-page="sessions"] p { margin:0; text-wrap:balance; }
[data-page="sessions"] [data-component="title"] { margin:0; font-size:1.25rem; font-weight:600; line-height:1.4; }
[data-page="sessions"] [data-component="description"] { line-height:1.6; }
[data-page="sessions"] [data-slot="status"] { display:flex; flex-direction:column; gap:.25rem; padding:.75rem 1rem; border-radius:8px; border:1px solid currentColor; font-size:var(--font-size-sm); line-height:1.5; color:var(--fanous-color-success-text); }
[data-page="sessions"] [data-slot="status"][data-tone="error"] { color:var(--fanous-color-error-text); }
[data-page="sessions"] [data-slot="status"] span { color:var(--fanous-color-text-primary); }
[data-page="sessions"] ul { list-style:none; margin:0; padding:0; border-block-end:1px solid var(--fanous-color-divider); }
[data-page="sessions"] li { display:grid; grid-template-columns:2.5rem minmax(0,1fr) auto; align-items:center; column-gap:.875rem; row-gap:.625rem; padding-block:.875rem; border-block-start:1px solid var(--fanous-color-divider); }
[data-page="sessions"] [data-slot="icon"] { width:2.5rem; height:2.5rem; border-radius:999px; display:flex; align-items:center; justify-content:center; color:var(--fanous-color-text-secondary); border:1px solid var(--fanous-color-outline); }
[data-page="sessions"] li[data-current] [data-slot="icon"] { color:var(--fanous-color-on-primary); background:var(--fanous-color-primary); border-color:var(--fanous-color-primary); }
[data-page="sessions"] [data-slot="icon"] svg { width:1.25rem; height:1.25rem; }
[data-page="sessions"] h2 { margin:0; font-size:var(--font-size-md); font-weight:600; line-height:1.5; overflow-wrap:anywhere; }
[data-page="sessions"] [data-slot="meta"] { font-size:var(--font-size-sm); line-height:1.6; color:var(--fanous-color-text-secondary); }
[data-page="sessions"] [data-slot="here"] { font-size:var(--font-size-sm); font-weight:600; line-height:1.6; color:var(--fanous-color-link); }
[data-page="sessions"] form { margin:0; }
[data-page="sessions"] [data-component="button"] { min-height:2.75rem; height:auto; padding:.625rem 1rem; line-height:1.3; text-align:center; white-space:normal; cursor:pointer; }
[data-page="sessions"] li [data-component="button"] { width:auto; font-size:var(--font-size-sm); }
[data-page="sessions"] [data-slot="others"] [data-component="button"] { width:100%; }
[data-page="sessions"] [data-component="button"]:focus-visible, [data-page="sessions"] [data-component="link"]:focus-visible, .aun-confirm .aun-confirm__actions button:focus-visible { outline:2px solid var(--fanous-color-focus-ring); outline-offset:3px; }
[data-page="sessions"] [data-slot="hint"] { font-size:var(--font-size-sm); line-height:1.6; color:var(--fanous-color-text-secondary); }
[data-page="sessions"] [data-component="link"] { align-self:flex-start; padding-block:.25rem; }
@media (max-width:480px) {
	[data-page="sessions"] li { grid-template-columns:2.5rem minmax(0,1fr); align-items:start; }
	[data-page="sessions"] li form { grid-column:2; justify-self:start; }
}
dialog.aun-confirm { font-family:var(--font-family); color:var(--fanous-c-dialog-text); background:var(--fanous-c-dialog-bg); border-color:var(--fanous-c-dialog-border); margin:auto; }
.aun-confirm .aun-confirm__message { color:var(--fanous-c-dialog-muted); }
.aun-confirm .aun-confirm__actions button { min-height:2.75rem; }
.aun-confirm .aun-confirm__cancel { color:var(--fanous-c-button-secondary-text); background:var(--fanous-c-button-secondary-bg); border-color:var(--fanous-c-button-secondary-border); }
.aun-confirm .aun-confirm__danger { color:var(--fanous-c-button-destructive-text); background:var(--fanous-c-button-destructive-bg); border-color:var(--fanous-c-button-destructive-border); }
`;

export interface SessionsPage {
	devices: Device[];
	locale: UiLocale;
	theme?: Theme;
	/** The account page this one belongs to. */
	accountUrl: string;
	/** How long an access token already issued lives on; unknown → not said. */
	accessTtlSeconds?: number;
	/** The visitor's time zone, when known. */
	timeZone?: string;
	done?: SessionsResult;
	status?: number;
	now?: number;
}

export async function renderSessionsPage(p: SessionsPage): Promise<Response> {
	const { locale } = p;
	const t = COPY[locale];
	const confirm = CONFIRM_COPY[locale];
	const now = p.now ?? Date.now();
	const action = sessionsPath(locale);
	const others = p.devices.filter((d) => !d.current).length;
	const signedOutNow = p.done === 'device' || p.done === 'others';
	const delay = p.accessTtlSeconds ? (signedOutNow ? t.delayNow : t.delay)(Math.ceil(p.accessTtlSeconds / 60)) : null;
	const timeZone = p.timeZone ?? 'UTC';
	const when = (ms: number) =>
		formatDate(ms, locale, { dateStyle: locale === 'ar' ? 'long' : 'medium', timeZone }) + (locale === 'ar' ? '، ' : ', ') + formatTime(ms, locale, { timeZone }) + (p.timeZone ? '' : locale === 'ar' ? ' بالتوقيت العالمي' : ' UTC');

	const row = (d: Device) => {
		const { name, icon: shape } = deviceName(d, locale);
		const attributes = confirmAttributes({ title: confirm.signOutDeviceTitle.replace('{device}', () => name), message: confirm.signOutDeviceMessage, action: confirm.signOut });
		return html`<li data-testid="device" ${d.current ? raw('data-current') : ''}>
			<span data-slot="icon">${icon(shape)}</span>
			<div>
				<h2><bdi>${name}</bdi></h2>
				${d.current ? html`<p data-slot="here">${t.thisDevice}</p>` : ''}
				<p data-slot="meta">${d.current ? t.activeNow : t.lastUsed(formatRelative(Math.min(d.lastUsedAt, now), locale, now, (date) => when(date.getTime())))}</p>
				${d.signedInAt ? html`<p data-slot="meta">${t.signedIn(when(d.signedInAt))}</p>` : ''}
			</div>
			${d.current
				? ''
				: html`<form method="post" action="${action}" ${raw(attributes)}>
						<input type="hidden" name="action" value="device" />
						<input type="hidden" name="device" value="${d.id}" />
						<button type="submit" data-component="button" data-color="ghost" aria-label="${t.signOutNamed(name)}">${confirm.signOut}</button>
					</form>`}
		</li>`;
	};

	const body = html`<style>${raw(STYLE)}</style>
		<div data-component="form" data-page="sessions" data-testid="sessions-page">
			<h1 data-component="title">${t.title}</h1>
			${p.done
				? html`<div data-slot="status" data-testid="sessions-status" ${raw(p.done === 'failed' ? 'data-tone="error" role="alert"' : 'role="status"')}>
						<strong>${t.results[p.done]}</strong>${signedOutNow && delay ? html`<span>${delay}</span>` : ''}
					</div>`
				: ''}
			<p data-component="description">${others ? t.intro : t.onlyThis}</p>
			<ul role="list">${p.devices.map(row)}</ul>
			${others
				? html`<form data-slot="others" method="post" action="${action}" ${raw(
						confirmAttributes({ title: confirm.signOutAllOtherTitle, message: confirm.signOutAllOtherMessage, action: confirm.signOutAllOtherAction })
					)}>
						<input type="hidden" name="action" value="others" />
						<button type="submit" data-component="button">${t.signOutOthers}</button>
					</form>`
				: ''}
			${others && delay && !signedOutNow ? html`<p data-slot="hint">${delay}</p>` : ''}
			<a data-component="link" href="${p.accountUrl}">${t.back}</a>
		</div>
		${raw(renderConfirmDialog(locale))}`;
	const page = brandedLayout({ theme: p.theme, locale, children: body });
	const doc = (await page.toString())
		.replace(/<title>[^<]*<\/title>/, `<title>${t.title}</title>`)
		// The brand's name above the card is not this page's heading
		.replace(/<h1 (data-component="site-title"[^>]*)>([\s\S]*?)<\/h1>/, '<p $1>$2</p>');
	return new Response(`<!DOCTYPE html>${doc}`, {
		status: p.status ?? 200,
		headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Language': locale, 'Cache-Control': 'no-store', 'Content-Location': action },
	});
}
