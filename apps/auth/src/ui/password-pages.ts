/**
 * What Auth adds to OpenAuth's password pages (sign in, sign up, code, reset) after they are rendered:
 *
 * - `keepTypedEmail`: a page shown again after an error keeps the email as it was typed. The provider
 *   only ever sees an address our parser accepts (security/password-input.ts), so it cannot do this.
 * - `addPasswordToggles`: a show/hide button on every password box. The button is made by the page's
 *   script, so without JavaScript there is none.
 * - `addCodeResend`: "Resend code" on the sign-up code page, as on the reset page.
 * - `addResetCodeNote`: what to expect, and what to do when no email comes, on the reset code page.
 */
import { html } from 'hono/html';
import { getTranslations } from '@al-ummah-now/openauth/ui/i18n';
import { withFlowParams } from '@al-ummah-now/openauth/flow';
import { RESEND_FIELD } from '../security/password-input';
import { CODE_RESENT, PASSWORD_COPY, PASSWORD_TOGGLE, RESET_CODE_NOTE } from './copy';

type Lang = 'en' | 'ar';

/** The longest address put back in the box: the most our parser accepts. */
export const MAX_TYPED_EMAIL = 254;

const isHtml = (response: Response) =>
	!(response.status >= 300 && response.status < 400) && (response.headers.get('Content-Type') ?? '').includes('text/html');

/** The email as typed, cut to length; undefined when the form has none, or more than one (no browser sends that). */
export function typedEmail(form: FormData): string | undefined {
	const values = form.getAll('email');
	const [value] = values;
	if (values.length !== 1 || typeof value !== 'string' || value === '') return undefined;
	return value.slice(0, MAX_TYPED_EMAIL).toWellFormed();
}

/**
 * Puts the typed email back in the page's email box. Only the visible box: the reset page's hidden
 * `email` belongs to the provider's own state.
 *
 * setAttribute escapes double quotes only. Later steps edit the page as a string (injectTurnstile
 * looks for `</form>`), so `&`, `<` and `>` are encoded here: typed text never looks like markup.
 */
export function keepTypedEmail(response: Response, email: string | undefined): Response {
	if (email === undefined || !isHtml(response)) return response;
	const value = email.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
	return new HTMLRewriter()
		.on('input[type="email"][name="email"]', {
			element(el) {
				el.setAttribute('value', value);
			},
		})
		.transform(response);
}

/**
 * The input keeps its own direction (dir) apart from the box: a shown password reads in its own
 * direction ("abc!" keeps its "!" at the end on an Arabic page), so the room for the button is
 * set by the page's direction, not the input's.
 */
const TOGGLE_STYLE = `
[data-aun-password] { position:relative; display:block; }
form[data-aun-mode="no-password"] [data-aun-password] { display:none; }
[data-aun-password][data-ready] > input { padding-right:3rem; }
[dir="rtl"] [data-aun-password][data-ready] > input { padding-right:1rem; padding-left:3rem; }
[data-aun-password] > input::-ms-reveal { display:none; }
[data-aun-password] > button { position:absolute; inset-inline-end:0; top:50%; width:44px; height:44px; margin:-22px 0 0; padding:0; border:0; border-radius:.5rem; background:transparent; color:var(--fanous-color-text-secondary, currentColor); cursor:pointer; display:flex; align-items:center; justify-content:center; touch-action:manipulation; }
[data-aun-password] > button:hover { color:var(--fanous-color-text-primary, currentColor); }
[data-aun-password] > button:focus-visible { outline:2px solid currentColor; outline-offset:-5px; }
[data-aun-password] > button > svg { width:20px; height:20px; display:block; }
[data-aun-password]:not([data-shown]) [data-icon="hide"], [data-aun-password][data-shown] [data-icon="show"] { display:none; }
`;

const ICONS =
	`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">` +
	`<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z"/><circle cx="12" cy="12" r="3"/><path data-icon="hide" d="M4 20 20 4"/></svg>`;

/** Pressing the button must not take focus (or the phone's keyboard) from the box; changing the type moves the caret, so it is put back. */
function toggleScript(lang: Lang): string {
	return `(function(){
var T=${JSON.stringify(PASSWORD_TOGGLE[lang])},all=[];
document.querySelectorAll('[data-aun-password]').forEach(function(box){
var i=box.querySelector('input');if(!i)return;
var t=i.name==='repeat'?T.repeat:T.password,b=document.createElement('button');
b.type='button';b.innerHTML=${JSON.stringify(ICONS)};
function set(on){
var had=document.activeElement===i,s=i.selectionStart,e=i.selectionEnd,d=i.selectionDirection;
i.type=on?'text':'password';
if(on)i.setAttribute('dir','auto');else i.removeAttribute('dir');
box.toggleAttribute('data-shown',on);b.setAttribute('aria-label',on?t.hide:t.show);
if(had){i.focus();i.setSelectionRange(s,e,d||'none');}}
b.addEventListener('mousedown',function(e){e.preventDefault();});
b.addEventListener('click',function(){set(i.type==='password');});
i.spellcheck=false;i.setAttribute('autocapitalize','none');i.setAttribute('autocorrect','off');
set(false);box.appendChild(b);box.setAttribute('data-ready','');
all.push(function(){if(i.type!=='password')set(false);});});
// Sent as a password field, so browsers and password managers save it as one
document.addEventListener('submit',function(){all.forEach(function(hide){hide();});},true);
})();`;
}

/** Wraps every password box and adds the show/hide script. Run it after the steps that edit the page as a string. */
export function addPasswordToggles(response: Response, lang: Lang): Response {
	if (!isHtml(response)) return response;
	let found = false;
	return new HTMLRewriter()
		.on('input[type="password"]', {
			element(el) {
				found = true;
				// Wrapped here, not by the script: moving a focused box would take its focus away
				el.before('<span data-aun-password>', { html: true });
				el.after('</span>', { html: true });
			},
		})
		.on('body', {
			element(el) {
				el.onEndTag((end) => {
					if (found) end.before(`<style>${TOGGLE_STYLE}</style><script>${toggleScript(lang)}</script>`, { html: true });
				});
			},
		})
		.transform(response);
}

/**
 * The sign-up code page with "Back to sign in" and "Resend code". The provider sends a new code on
 * action=register while it waits for one, to the address of this sign-up; the form names no address.
 */
export function addCodeResend(response: Response, opts: { lang: Lang; url: string; sent: boolean }): Response {
	if (!isHtml(response)) return response;
	const t = getTranslations(opts.lang);
	const form = html`<form method="post" data-aun-resend><input type="hidden" name="action" value="register"/><div data-component="form-footer"><span>${t.code_return} <a data-component="link" href="${withFlowParams('authorize', opts.url)}">${PASSWORD_COPY[opts.lang].login.toLowerCase()}</a></span><button data-component="link">${t.code_resend}</button></div></form>`;
	const rewriter = new HTMLRewriter().on('form[data-component="form"]', {
		element(el) {
			el.after(String(form), { html: true });
		},
	});
	if (opts.sent) {
		rewriter
			.on('form[data-component="form"] [data-component="form-alert"]', {
				element(el) {
					el.setAttribute('data-color', 'success');
					el.setAttribute('role', 'status');
				},
			})
			.on('form[data-component="form"] [data-component="form-alert"] [data-slot="message"]', {
				element(el) {
					el.setInnerContent(CODE_RESENT[opts.lang]);
				},
			});
	}
	return rewriter.transform(response);
}

const NOTE_STYLE = '[data-aun-code-note] { font-size:var(--font-size-sm); line-height:1.5; text-align:start; overflow-wrap:anywhere; } [data-aun-code-note] p { margin:0; } [data-aun-code-note] p + p { margin-top:.5rem; opacity:.85; }';

/** The reset code page says where a code goes and what to do when none comes: the same words for every address. */
export function addResetCodeNote(response: Response, opts: { lang: Lang; email: string; resent: boolean }): Response {
	if (!isHtml(response)) return response;
	const t = RESET_CODE_NOTE[opts.lang];
	const address = String(html`<bdi dir="ltr"><strong>${opts.email}</strong></bdi>`);
	const text = (opts.resent ? t.resent : t.sent)(address);
	return new HTMLRewriter()
		.on('form[data-component="form"]', {
			element(el) {
				el.prepend(`<style>${NOTE_STYLE}</style><div data-aun-code-note><p>${text}</p><p>${t.help}</p></div>`, { html: true });
			},
		})
		.on('form:not([data-component]) input[name="email"]', {
			element(el) {
				el.after(`<input type="hidden" name="${RESEND_FIELD}" value="1"/>`, { html: true });
			},
		})
		.transform(response);
}
