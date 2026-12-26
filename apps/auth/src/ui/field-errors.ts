/**
 * A form that cannot be sent says why at the field, in the page's language and style, on OpenAuth's
 * password pages (sign in, sign up, emailed code, reset):
 *
 * - `addPasswordHint`: the rule for a new password, under its box before anything is typed.
 * - `markRefusedEmail`, `markRefusedCode`, `markRefusedPassword`: the server refused what was typed. The message goes under
 *   that box, with the focus there. This is what a browser without JavaScript gets.
 * - `addFieldErrors`: the page's script checks the same rule before sending, so the browser's own
 *   bubble (in the browser's language) never shows. Without JavaScript the browser's check stays.
 *
 * It only looks at what was typed. Nothing here depends on whether an account exists.
 */
import { scriptJson } from '../../../../packages/ui/src/nav/page-header.ts';
import { BLANK_TEXT, EMAIL_RULE, MAX_EMAIL_LENGTH, MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH, UNSEEN_CHARACTER } from '../security/password-input';
import { EMAILED_CODE_LENGTH, FIELD_ERRORS, PASSWORD_HINT } from './copy';

type Lang = 'en' | 'ar';

const VISIBLE_EMAIL = 'input[type="email"][name="email"]';
const CODE = 'input[name="code"]';
const PASSWORD = 'input[name="password"]';
const PASSWORD_HINT_ID = 'aun-password-hint';

/** A whole emailed code, in Arabic numerals 0–9 (٠–٩ are converted first). */
const CODE_RULE = new RegExp(`^[0-9]{${EMAILED_CODE_LENGTH}}$`);
export const isWholeCode = (code: string) => CODE_RULE.test(code);

const isHtml = (response: Response) =>
	!(response.status >= 300 && response.status < 400) && (response.headers.get('Content-Type') ?? '').includes('text/html');

/** Same look as the invite page's field error (invites/page.ts). */
const STYLE = `
[data-aun-field-error] { color:var(--color-error); background:var(--color-background-error); border-radius:calc(var(--border-radius) * 0.25rem); padding:.625rem 1rem; font-size:var(--font-size-sm); line-height:1.4; margin:0; text-align:start; text-wrap:balance; }
[data-component="input"][aria-invalid="true"] { border-color:var(--color-error); box-shadow:0 0 0 1px var(--color-error); }
[data-aun-field-hint] { font-size:var(--font-size-sm); line-height:1.4; margin:-.5rem 0 0; text-align:start; opacity:.85; }
[data-aun-field-error] + [data-aun-field-hint] { display:none; }
/* One field is explained at a time: a later empty box keeps its normal edge (OpenAuth's own colour) until its turn, not :user-invalid's red */
form[novalidate] [data-component="input"]:user-invalid:not([aria-invalid="true"]):not(:focus) { border-color:oklch(from var(--color-background) calc(clamp(0.22, l + (-0.12 * clamp(0, calc((l - 0.714) * 1000), 1) + 0.06), 0.88)) c h); }
`;

/** The page shown again for an address the server refused: the message at the email box instead of above the form. */
export function markRefusedEmail(response: Response, lang: Lang, typed: string): Response {
	const t = FIELD_ERRORS[lang];
	return markField(response, VISIBLE_EMAIL, 'aun-email-error', typed.trim() === '' ? t.emailMissing : t.emailInvalid);
}

/** The code page shown again for a code that is empty or not whole. */
export function markRefusedCode(response: Response, lang: Lang, typed: string): Response {
	const t = FIELD_ERRORS[lang];
	return markField(response, CODE, 'aun-code-error', typed.trim() === '' ? t.codeMissing : t.codeIncomplete);
}

/** The new-password page shown again for a password the rule refuses. Run it after `addPasswordHint`: the message replaces the hint. */
export function markRefusedPassword(response: Response, message: string): Response {
	return markField(response, PASSWORD, 'aun-password-error', message);
}

/** Says the rule under the box for a new password. Its being there also tells the page's script to check the rule: sign-in has no hint. */
export function addPasswordHint(response: Response, lang: Lang): Response {
	if (!isHtml(response)) return response;
	return new HTMLRewriter()
		.on(PASSWORD, {
			element(el) {
				el.setAttribute('aria-describedby', PASSWORD_HINT_ID);
				el.after(`<p id="${PASSWORD_HINT_ID}" data-aun-field-hint>${PASSWORD_HINT[lang]}</p>`, { html: true });
			},
		})
		.transform(response);
}

function markField(response: Response, field: string, id: string, message: string): Response {
	if (!isHtml(response)) return response;
	return new HTMLRewriter()
		.on('form[data-component="form"] [data-component="form-alert"]', {
			element(el) {
				el.remove();
			},
		})
		.on('input[autofocus]', {
			element(el) {
				el.removeAttribute('autofocus');
			},
		})
		.on(field, {
			element(el) {
				el.setAttribute('autofocus', '');
				el.setAttribute('aria-invalid', 'true');
				el.setAttribute('aria-describedby', id);
				el.after(`<p id="${id}" data-aun-field-error role="alert">${message}</p>`, { html: true });
			},
		})
		.transform(response);
}

/**
 * One message at a time, at the first field that needs it, as browsers do; it goes away when that
 * field changes. An error the server put in the page is cleared the same way.
 */
function script(lang: Lang): string {
	const cfg = { t: FIELD_ERRORS[lang], rule: EMAIL_RULE.source, flags: EMAIL_RULE.flags, max: MAX_EMAIL_LENGTH, code: CODE_RULE.source, blank: BLANK_TEXT.source, unseen: UNSEEN_CHARACTER.source, minPassword: MIN_PASSWORD_LENGTH, maxPassword: MAX_PASSWORD_LENGTH };
	return `(function(){
var C=${scriptJson(cfg)},R=new RegExp(C.rule,C.flags),D=new RegExp(C.code),B=new RegExp(C.blank,'u'),U=new RegExp(C.unseen,'u');
document.querySelectorAll('form[data-component="form"]').forEach(function(f){
var all=[].slice.call(f.querySelectorAll('input[type=email][name=email],input[name=password],input[name=repeat],input[name=code]'));
if(!all.length)return;
f.noValidate=true;
function problem(i){
if(i.name==='email'){var v=i.value.trim();return !v?(i.required?C.t.emailMissing:''):v.length<=C.max&&R.test(v)?'':C.t.emailInvalid;}
if(i.name==='code'){var c=i.value.trim().replace(/[\\u0660-\\u0669\\u06F0-\\u06F9]/g,function(d){return String(d.charCodeAt(0)&15);});return !c?C.t.codeMissing:D.test(c)?'':C.t.codeIncomplete;}
if(i.name==='password'&&i.value&&hintOf(i)){
if(i.value.length>C.maxPassword)return C.t.passwordLong;
if(B.test(i.value))return C.t.passwordBlank;
// A browser that cannot count characters leaves it to the server
if(self.Intl&&Intl.Segmenter&&Array.from(new Intl.Segmenter('en',{granularity:'grapheme'}).segment(i.value)).filter(function(s){return !U.test(s.segment);}).length<C.minPassword)return C.t.passwordShort;}
return i.required&&!i.value?C.t[i.name]:'';}
function hintOf(i){return document.getElementById('aun-'+i.name+'-hint');}
function idOf(i){return 'aun-'+i.name+'-error';}
function clear(i){var p=document.getElementById(idOf(i));if(p)p.remove();i.removeAttribute('aria-invalid');var h=hintOf(i);if(h)i.setAttribute('aria-describedby',h.id);else i.removeAttribute('aria-describedby');}
function show(i,text){
var p=document.createElement('p');p.id=idOf(i);p.setAttribute('data-aun-field-error','');p.setAttribute('role','alert');p.textContent=text;
(i.parentNode===f?i:i.parentNode).after(p);
i.setAttribute('aria-invalid','true');i.setAttribute('aria-describedby',p.id);i.focus();}
all.forEach(function(i){i.addEventListener('input',function(){clear(i);});});
f.addEventListener('submit',function(e){
all.forEach(clear);
for(var n=0;n<all.length;n++){var text=problem(all[n]);if(text){e.preventDefault();e.stopImmediatePropagation();show(all[n],text);return;}}
});});
})();`;
}

/** Adds the script and the look of the messages, and the address's direction, to a page with an email, password or code box. Run it after the steps that edit the page as a string. */
export function addFieldErrors(response: Response, lang: Lang): Response {
	if (!isHtml(response)) return response;
	let found = false;
	return new HTMLRewriter()
		.on(VISIBLE_EMAIL, {
			element(el) {
				found = true;
				// An address reads left to right on an Arabic page too ("bad@", not "@bad"); it stays at the page's side
				el.setAttribute('dir', 'ltr');
			},
		})
		.on(`${PASSWORD}, ${CODE}`, {
			element() {
				found = true;
			},
		})
		.on('body', {
			element(el) {
				el.onEndTag((end) => {
					if (found) end.before(`<style>${STYLE}</style><script>${script(lang)}</script>`, { html: true });
				});
			},
		})
		.transform(response);
}
