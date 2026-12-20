/**
 * Consent screen copy (wiki AUN-AGENTS §7.2, en + ar). Arabic uses «مرئي / مرئيات»; numbers go
 * through packages/ui/src/format.ts (`fill`), never typed into the copy.
 */
import { BRAND, perBrand } from '../../../../packages/ui/src/brand/index.ts';
import { fill } from '../../../../packages/ui/src/format.ts';

export type Lang = 'en' | 'ar';

export const CONSENT_COPY = perBrand(() => ({
	en: {
		title: 'Allow {clientName} to use your account?',
		intro: `{clientName} is asking to act for you on ${BRAND.name.en}.`,
		domainLabel: 'App domain',
		redirectLabel: 'Sends you back to',
		signedInAs: 'Signed in as',
		wants: 'It will be able to:',
		unknownWarning: `"{clientName}" is not ${BRAND.nameWithArticle.en} app. Verify its domain ({domain}) before granting access.`,
		loopbackWarning: 'This app redirects to your local computer ({host}). Approve only if you started this sign-in.',
		reviewNote: 'Uploads still go through the same review as uploads in Studio. You can disconnect this app at any time in your account settings.',
		allow: 'Allow',
		deny: 'Cancel',
		expired: 'This request has expired. Go back to the app and try again.',
	},
	ar: {
		title: 'هل تسمح لـ«{clientName}» باستخدام حسابك؟',
		intro: `يطلب «{clientName}» التصرف نيابةً عنك على ${BRAND.name.ar}.`,
		domainLabel: 'نطاق التطبيق',
		redirectLabel: 'يعيدك إلى',
		signedInAs: 'مسجّل الدخول باسم',
		wants: 'سيتمكن من:',
		unknownWarning: `«{clientName}» ليس تطبيقًا من ${BRAND.name.ar}. تحقّق من نطاقه ({domain}) قبل منح الصلاحية.`,
		loopbackWarning: 'يعيد هذا التطبيق التوجيه إلى جهازك المحلي ({host}). لا توافق إلا إذا بدأت تسجيل الدخول بنفسك.',
		reviewNote: 'تخضع عمليات الرفع للمراجعة نفسها المطبّقة على الرفع من الاستوديو. يمكنك فصل هذا التطبيق في أي وقت من إعدادات حسابك.',
		allow: 'السماح',
		deny: 'إلغاء',
		expired: 'انتهت صلاحية هذا الطلب. عُد إلى التطبيق وحاول مرة أخرى.',
	},
} as const satisfies Record<Lang, Record<string, string>>));

/** What each scope lets an agent do, in plain words (the consent list). */
export const SCOPE_COPY: Record<string, Record<Lang, string>> = {
	openid: { en: 'Know who you are', ar: 'معرفة هويتك' },
	profile: { en: 'See your name', ar: 'عرض اسمك' },
	email: { en: 'See your email address', ar: 'عرض بريدك الإلكتروني' },
	offline_access: { en: 'Stay connected until you disconnect it', ar: 'البقاء متصلًا حتى تفصله' },
	'videos:read': { en: 'See your videos, Shorts, schedules and upload status', ar: 'عرض مرئياتك ومقاطعك القصيرة وجداول النشر وحالة الرفع' },
	'videos:write': { en: 'Upload videos and edit their details', ar: 'رفع المرئيات وتعديل بياناتها' },
	'videos:publish': { en: 'Publish and schedule videos', ar: 'نشر المرئيات وجدولتها' },
	'videos:delete': { en: 'Move videos to Trash and restore them', ar: 'نقل المرئيات إلى سلة المهملات واستعادتها' },
	'captions:write': { en: 'Add and edit captions and translations', ar: 'إضافة الترجمات النصية والترجمات وتعديلها' },
	'playlists:write': { en: 'Manage your playlists', ar: 'إدارة قوائم التشغيل' },
	'live:write': { en: 'Manage live streams', ar: 'إدارة البث المباشر' },
	'comments:moderate': { en: 'Moderate comments and live chat', ar: 'إدارة التعليقات والدردشة المباشرة' },
	'analytics:read': { en: 'See channel analytics', ar: 'عرض إحصاءات القناة' },
	'channels:read': { en: 'See your channels and their teams', ar: 'عرض قنواتك وفرقها' },
	'channels:write': { en: 'Edit your channels, team and invites', ar: 'تعديل قنواتك وفريقها ودعواتها' },
	'social:write': { en: 'Manage posts and social connections', ar: 'إدارة المنشورات وروابط التواصل' },
	'sites:write': { en: 'Edit your site pages', ar: 'تعديل صفحات موقعك' },
	'import:write': { en: 'Import your videos from YouTube', ar: 'استيراد مرئياتك من يوتيوب' },
};

export function consentText(lang: Lang, key: keyof (typeof CONSENT_COPY)['en'], values: Record<string, unknown> = {}): string {
	return fill(CONSENT_COPY[lang][key], values, lang);
}

export function scopeLabel(scope: string, lang: Lang): string {
	return SCOPE_COPY[scope]?.[lang] ?? scope;
}
