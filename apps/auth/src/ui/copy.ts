import { formatNumber } from '../../../../packages/ui/src/format.ts';
import { MIN_PASSWORD_LENGTH } from '../security/password-input';

/** Copy Auth overrides in OpenAuth's password pages (every locale). */

/** The email-code field's label: points the user to their inbox. */
export const CODE_INPUT_LABEL = {
	en: 'Code (check your inbox)',
	ar: 'الرمز (تحقّق من بريدك الوارد)',
} as const;

/**
 * Everything Auth sets in OpenAuth's password pages, per language (PasswordUI `copy`, which wins
 * over OpenAuth's own translation). The code page's footer is `code_return` + `login` lowercased:
 * "Back to sign in" / «العودة إلى تسجيل الدخول», as on the sign-in link page (sign-in-link/routes.ts).
 * English uses typographic apostrophes, like Auth's own pages.
 */
export const PASSWORD_COPY = {
	en: {
		input_code: CODE_INPUT_LABEL.en,
		register_prompt: 'Don’t have an account?',
		login: 'Sign in',
	},
	ar: {
		input_code: CODE_INPUT_LABEL.ar,
		login: 'تسجيل الدخول',
	},
} as const satisfies Record<'en' | 'ar', Record<string, string>>;

/**
 * The code was not sent for a reason on our side (revoked email key, provider outage; #226):
 * the address is fine, so the page must not ask the user to check it.
 */
export const SEND_CODE_UNAVAILABLE = {
	en: 'We couldn’t send the code right now. The problem is on our side, not with your address. Please try again in a few minutes.',
	ar: 'تعذّر علينا إرسال الرمز الآن. المشكلة من جهتنا وليست في عنوان بريدك. يُرجى المحاولة مرة أخرى بعد بضع دقائق.',
} as const;

/** How many digits an emailed code has (OpenAuth's password provider). */
export const EMAILED_CODE_LENGTH = 6;

/**
 * The reset code page, above the code: the same for every address, so it promises no more than is
 * known, and says what to do when nothing comes. `address` is markup (the address, isolated).
 */
export const RESET_CODE_NOTE = {
	en: {
		sent: (address: string) => `If there is an account for ${address}, a code is on its way.`,
		resent: (address: string) => `If there is an account for ${address}, a new code is on its way. Use the newest one.`,
		help: 'Nothing after a few minutes? Check the address and your spam folder, or resend the code.',
	},
	ar: {
		sent: (address: string) => `إذا كان هناك حساب بالبريد ${address}، فالرمز في طريقه إليك.`,
		resent: (address: string) => `إذا كان هناك حساب بالبريد ${address}، فهناك رمز جديد في طريقه إليك. استخدم أحدث رمز.`,
		help: 'لم يصلك شيء بعد بضع دقائق؟ تحقّق من العنوان ومن مجلد الرسائل غير المرغوب فيها، أو أعد إرسال الرمز.',
	},
} as const;

/** The sign-in page after Forgot password (security/password-reset.ts). */
export const RESET_RESULT = {
	en: {
		saved: 'Your new password is saved. Sign in with it.',
		notSaved: 'Your new password was not saved. Go through “Forgot password?” again.',
	},
	ar: {
		saved: 'حُفظت كلمة مرورك الجديدة. سجّل الدخول بها.',
		notSaved: 'لم تُحفظ كلمة مرورك الجديدة. ابدأ من جديد من «نسيت كلمة المرور؟».',
	},
} as const;

/** The sign-up code page after "Resend code". */
export const CODE_RESENT = {
	en: 'We sent you a new code. Use the newest one.',
	ar: 'أرسلنا إليك رمزًا جديدًا. استخدم أحدث رمز.',
} as const;

/** Under the box for a new password, before anything is typed (the Arabic plural fits 3 to 10). */
export const PASSWORD_HINT = {
	en: `At least ${formatNumber(MIN_PASSWORD_LENGTH, 'en')} characters`,
	ar: `${formatNumber(MIN_PASSWORD_LENGTH, 'ar')} أحرف على الأقل`,
} as const;

/**
 * What a sign-in form says at a field it cannot send (ui/field-errors.ts): the page's own words in
 * the page's language, not the browser's bubble. The invite and sign-in link pages use the same ones.
 */
export const FIELD_ERRORS = {
	en: {
		emailMissing: 'Enter your email address.',
		emailInvalid: 'Enter a valid, complete email address.',
		password: 'Enter your password.',
		repeat: 'Enter the password again.',
		passwordShort: `This password is too short. Use at least ${formatNumber(MIN_PASSWORD_LENGTH, 'en')} characters.`,
		passwordBlank: 'A password can’t be only spaces. Add other characters.',
		passwordLong: 'This password is too long. Use a shorter one.',
		codeMissing: 'Enter the code from your email.',
		codeIncomplete: `The code has ${formatNumber(EMAILED_CODE_LENGTH, 'en')} digits. Enter all of them.`,
	},
	ar: {
		emailMissing: 'أدخل بريدك الإلكتروني.',
		emailInvalid: 'أدخل بريدًا إلكترونيًا صحيحًا وكاملًا.',
		password: 'أدخل كلمة المرور.',
		repeat: 'أدخل كلمة المرور مرة أخرى.',
		passwordShort: `كلمة المرور قصيرة جدًا. استخدم ${formatNumber(MIN_PASSWORD_LENGTH, 'ar')} أحرف على الأقل.`,
		passwordBlank: 'لا يمكن أن تكون كلمة المرور مسافات فقط. أضف أحرفًا أخرى.',
		passwordLong: 'كلمة المرور طويلة جدًا. استخدم كلمة مرور أقصر.',
		codeMissing: 'أدخل الرمز الذي وصلك بالبريد.',
		codeIncomplete: `الرمز مكوّن من ${formatNumber(EMAILED_CODE_LENGTH, 'ar')} أرقام. أدخلها كلها.`,
	},
} as const;

/** The show/hide button's name on each password box: what pressing it does. */
export const PASSWORD_TOGGLE = {
	en: {
		password: { show: 'Show password', hide: 'Hide password' },
		repeat: { show: 'Show repeated password', hide: 'Hide repeated password' },
	},
	ar: {
		password: { show: 'إظهار كلمة المرور', hide: 'إخفاء كلمة المرور' },
		repeat: { show: 'إظهار تأكيد كلمة المرور', hide: 'إخفاء تأكيد كلمة المرور' },
	},
} as const;

/** Sign-up: no more codes for this address today (security/sign-up-codes.ts). */
export const TOO_MANY_CODES_TODAY = {
	en: 'Too many codes were sent to this email today. Try again tomorrow, or from another network.',
	ar: 'أُرسلت رموز كثيرة إلى هذا البريد اليوم. حاول مرة أخرى غدًا، أو من شبكة أخرى.',
} as const;

export function sendCodeRateLimitMessage(locale: keyof typeof PASSWORD_COPY, retryAfterSeconds: number): string {
	const minutes = Math.max(1, Math.ceil(retryAfterSeconds / 60));
	if (locale === 'en') {
		return `Too many codes requested. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`;
	}

	const count = formatNumber(minutes, locale);
	let wait = `${count} دقيقة`;
	if (minutes === 1) wait = 'دقيقة واحدة';
	else if (minutes === 2) wait = 'دقيقتين';
	else if (minutes <= 10) wait = `${count} دقائق`;
	return `طُلبت رموز كثيرة جدًا. يُرجى الانتظار ${wait} ثم المحاولة مرة أخرى.`;
}
