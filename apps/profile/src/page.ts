import { clientFormatScript, formatNumber } from '../../../packages/ui/src/format.ts';
import type { Locale, VisibleApp } from "./apps";
import type { DoneProof } from "./delete-progress";
import { dirFor, MESSAGES } from "./i18n";
import { escapeHtml, renderAppCards, renderAppsSection } from "./launcher";
import { NAV_CSS } from '../../../packages/ui/src/nav/aun-nav.generated.ts';
import { NAV_FONTS_CSS } from '../../../packages/ui/src/nav/aun-nav-fonts.generated.ts';
import { compileBuiltin } from '../../../packages/ui/src/auth-theme/builtin.ts';
import { streetHeadTags, streetOn, streetVariantAttr } from '../../../packages/ui/src/fanous-street/index.ts';
import { builtinDefaultTheme } from '../../../packages/ui/src/auth-theme/resolve.ts';
import { iconLinks } from '../../../packages/ui/src/app-icons/serve.ts';
import { FIT_TO_VIEWPORT_ES5 } from '../../../packages/ui/src/nav/menu-fit-es5.ts';
import { APP_NAMES, langHref, PAGE_HEADER_CSS, sameSitePath, PAGE_MODE_SCRIPT, pageHeaderHtml } from '../../../packages/ui/src/nav/page-header.ts';

/** The logo's night sky (the manifest's theme_color), for the browser chrome. */
const PROFILE_THEME_COLOR = '#09273a';

export interface HomePageOptions {
  locale: Locale;
  apps: VisibleApp[];
  user: { id: string; email: string; roles: string[] } | null;
  authServerUrl: string;
  appUrl: string;
  clientId: string;
  analyticsToken?: string;
  /** The Auth theme for this page (from Auth's /themes/resolve); the built-in default when missing. */
  theme?: { id: string; css: string };
  /** APP_ENV: picks the tab icon (QA and stage get a corner dot). */
  environment?: string;
  /** Live page: load the lantern street when the theme switches it on (the admin preview runs no scripts). */
  street?: boolean;
  /** This page's path and query: the language button and Sign in keep them. */
  path?: string;
  /** Account deletion is switched on: show its card. */
  accountDeletion?: boolean;
  /** The request's Cookie header: it can pin the street's variant (visual tests); else each response picks one. */
  cookie?: string | null;
}

/** JSON for embedding inside <script>: escapes "<" so "</script>" in data can't end the block. */
export function scriptJson(value: unknown): string {
  const LS = String.fromCharCode(0x2028);
  const PS = String.fromCharCode(0x2029);
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .split(LS).join("\\u2028")
    .split(PS).join("\\u2029");
}

const STYLES = `
        * { margin: 0; padding: 0; box-sizing: border-box; }

        body {
            font-family: var(--auth-profile-text-font, 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif);
            background: var(--auth-profile-page-background, linear-gradient(135deg, var(--fanous-color-background) 0%, var(--fanous-color-surface-raised) 100%));
            color: var(--fanous-color-text-primary);
            min-height: 100vh;
            display: flex;
            flex-direction: column;
        }
        html[lang="ar"] body { font-family: var(--auth-profile-text-font-ar, 'Segoe UI', Tahoma, 'Noto Kufi Arabic', 'Noto Sans Arabic', Arial, sans-serif); }
        /* A theme's heading font (unset: the text font) */
        .hero h1, .profile-card h2, .apps-section h2, .welcome-message h3 { font-family: var(--auth-profile-heading-font, inherit); }
        html[lang="ar"] :is(.hero h1, .profile-card h2, .apps-section h2, .welcome-message h3) { font-family: var(--auth-profile-heading-font-ar, inherit); }

        :focus-visible { outline: 2px solid var(--fanous-color-primary); outline-offset: 2px; }

        /* The header (AlUmmahNow docs/design/NAV.md "Header"): the shared .aun-* classes (NAV_CSS) and
           markup (packages/ui/src/nav/page-header.ts); its band, edge and control font are the
           contract's for <html data-theme> ("Theme"), as in every app */
        /* The shared nav's menus pick light or dark with light-dark(): the device's mode until the
           sun/moon button saves a choice (PAGE_MODE_SCRIPT puts .light / .dark on <html>) */
        :root { color-scheme: light dark; }
        .visually-hidden { position: absolute !important; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
        .accounts-list:empty { display: none; }
        html[lang="ar"] .profile-field label { text-transform: none; letter-spacing: 0; }
        .app-card-text { display: flex; flex-direction: column; min-width: 0; }
        .app-card-name { font-weight: 600; font-size: 15px; }
        .app-card-desc { font-size: 13px; color: var(--fanous-color-text-secondary); margin-top: 2px; }


        /* Your apps */
        .passkey-list { list-style: none; padding: 0; margin: 1rem 0 0; display: flex; flex-direction: column; gap: .75rem; }
        .passkey-item { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .5rem; padding: .75rem 1rem; border: 1px solid var(--fanous-color-border, rgba(127,127,127,.35)); border-radius: 10px; }
        .passkey-item .passkey-name { font-weight: 600; overflow-wrap: anywhere; text-align: start; }
        .passkey-item > div:first-child { flex: 1 1 12rem; min-width: 0; text-align: start; }
        .passkey-item .passkey-meta { color: var(--fanous-color-text-secondary); font-size: .875rem; }
        .passkey-actions { display: flex; gap: .5rem; flex-wrap: wrap; }
        .passkey-actions .btn, .passkey-toast .btn { padding: .4rem .8rem; font-size: .875rem; }
        .passkey-rename { display: flex; gap: .5rem; flex-wrap: wrap; width: 100%; }
        .passkey-rename input { flex: 1; min-width: 10rem; padding: .4rem .6rem; border-radius: 8px; border: 1px solid var(--fanous-color-border, rgba(127,127,127,.5)); background: transparent; color: inherit; }
        .passkey-status { min-height: 1.25rem; font-size: .9rem; color: var(--fanous-color-text-secondary); }
        /* Nothing listed / no message yet: no blank space above the card's footer (the status stays a live region) */
        .passkey-list:empty { display: none; }
        .passkey-status:empty { position: absolute; width: 1px; height: 1px; min-height: 0; overflow: hidden; clip-path: inset(50%); }
        .passkey-status[data-tone="error"] { color: var(--fanous-color-danger, #c0392b); }
        .passkey-toast { display: flex; align-items: center; gap: .75rem; flex-wrap: wrap; margin-top: .5rem; }
        .passkey-toast[hidden] { display: none; }
        /* Connected apps and agents: name, then where it comes from and when, then what it can do */
        .connection-item .connection-scopes-label { margin: .5rem 0 0; font-size: .875rem; color: var(--fanous-color-text-secondary); text-align: start; }
        .connection-item .connection-scopes { margin: .25rem 0 0; padding-inline-start: 1.25rem; font-size: .875rem; text-align: start; }
        .connection-item .connection-scopes li { margin: .125rem 0; }
        /* A details line ("Registered app · Allowed 28 Nov 2026 · Last used 3 Dec 2026"): each fact wraps as a whole, and its
           separator sits in the gap before it. The row is pulled back by one gap and clipped, so the separator of a fact
           that starts a line falls outside the box: a separator never ends or starts a line. */
        .aun-meta { overflow: hidden; }
        .aun-meta-row { display: flex; flex-wrap: wrap; margin-inline-start: -1.1em; }
        .aun-meta-part { position: relative; padding-inline-start: 1.1em; min-width: 0; overflow-wrap: anywhere; }
        .aun-meta-part::before { content: "·"; position: absolute; inset-inline-start: .4em; }
        /* After Revoke: an Account Hub notice (the welcome card's success tint), not bare text */
        .connection-notice { display: flex; align-items: flex-start; gap: .6rem; margin: 0 0 1rem; padding: .75rem 1rem; border-radius: 10px; border: 1px solid var(--fanous-color-success-border, rgba(5, 150, 105, .45)); background: linear-gradient(135deg, rgba(5, 150, 105, .15) 0%, rgba(16, 185, 129, .08) 100%), var(--fanous-color-surface); color: var(--fanous-color-text); text-align: start; font-size: .95rem; }
        .connection-notice[hidden] { display: none; }
        .connection-notice svg { flex: none; width: 1.25rem; height: 1.25rem; margin-top: .1rem; color: var(--fanous-color-success-text, #0f5a2c); }
        .connection-notice p { margin: 0; flex: 1; min-width: 0; }
        .connection-notice button { flex: none; margin: -.25rem -.4rem -.25rem 0; padding: .25rem .4rem; border: 0; background: none; color: inherit; font: inherit; line-height: 1; cursor: pointer; border-radius: 6px; }
        .connection-notice button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
        .apps-section { max-width: 600px; margin: 0 auto 2rem; }
        .apps-section h2 { font-size: 1.25rem; color: var(--auth-profile-heading-text, var(--fanous-color-text-primary)); }
        .apps-section-sub { color: var(--fanous-color-text-secondary); font-size: 0.95rem; margin: 0.25rem 0 1rem; }
        .apps-cards-subheading {
            font-size: 0.8rem; color: var(--fanous-color-text-secondary); text-transform: uppercase; letter-spacing: 0.06em;
            margin: 1.25rem 0 0.5rem; font-weight: 600;
        }
        html[lang="ar"] .apps-cards-subheading { text-transform: none; letter-spacing: 0; }
        .apps-cards { list-style: none; display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
        .app-card {
            display: flex; align-items: center; gap: 12px; padding: 14px;
            background: var(--auth-profile-card-background, linear-gradient(135deg, var(--fanous-color-surface-raised) 0%, var(--fanous-color-surface) 100%));
            border: 1px solid var(--auth-profile-card-border, color-mix(in srgb, var(--fanous-color-text-secondary) 20%, transparent)); border-radius: var(--auth-profile-card-radius, 12px);
            color: var(--fanous-color-text-primary); text-decoration: none; height: 100%;
            transition: border-color 0.2s ease, transform 0.2s ease;
        }
        .app-card:hover { border-color: var(--fanous-color-primary); transform: translateY(-1px); }
        .app-card-text { flex: 1; }
        .app-card-arrow { color: #64748b; flex-shrink: 0; }
        [dir="rtl"] .app-card-arrow { transform: scaleX(-1); }


        .btn {
            padding: 10px 20px; border-radius: 8px; text-decoration: none; font-weight: 600; transition: all 0.3s ease;
            cursor: pointer; border: none; font-size: .875rem; display: inline-flex; align-items: center; gap: 8px; font-family: inherit;
        }
        /* display: inline-flex above would otherwise show a button the page hid (e.g. Add a passkey) */
        .btn[hidden] { display: none; }
        .profile-card[hidden] { display: none; }
        /* A card's buttons sit in its footer, end-aligned */
        .card-actions { margin-top: 1.5rem; display: flex; justify-content: flex-end; gap: .5rem; flex-wrap: wrap; }
        /* A theme's button border is an inset ring, so the button keeps its size */
        .btn-primary { background: var(--auth-profile-button-background, var(--fanous-color-primary)); color: var(--auth-profile-button-text, var(--fanous-color-on-primary)); box-shadow: inset 0 0 0 1px var(--auth-profile-button-border, transparent); }
        .btn-primary:hover { background: var(--auth-profile-button-hover, var(--fanous-color-primary-hover)); color: var(--auth-profile-button-hover-text, var(--fanous-color-on-primary-hover, var(--fanous-color-on-primary))); }
        /* Secondary: the theme's secondary button (a visible outline on the card in light and dark) */
        .btn-secondary {
            background: var(--fanous-c-button-secondary-bg, transparent); color: var(--fanous-c-button-secondary-text, var(--fanous-color-text-primary));
            border: 1px solid var(--fanous-c-button-secondary-border, var(--fanous-color-outline));
        }
        .btn-secondary:hover { background: var(--fanous-c-button-secondary-hover, var(--fanous-color-surface-raised)); }
        /* Solid high-contrast disabled secondary button (>= 7:1 in both light and dark; never opacity-dimmed) */
        .btn-secondary:disabled {
            opacity: 1; cursor: not-allowed;
            background: light-dark(#e2e8f0, #1e293b);
            color: light-dark(#334155, #cbd5e1);
            border-color: light-dark(#94a3b8, #475569);
        }

        .container { width: 100%; max-width: 1200px; margin: 0 auto; padding: 3rem 2rem; flex: 1; }
        .hero { text-align: center; margin-bottom: 3rem; }
        .hero h1 {
            font-size: 3rem; font-weight: 800; margin-bottom: 1rem;
            background: var(--auth-profile-title-background, linear-gradient(135deg, var(--fanous-color-primary) 0%, #06b6d4 100%));
            -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text;
        }
        .hero p { font-size: 1.25rem; color: var(--fanous-color-text-secondary); max-width: 600px; margin: 0 auto; line-height: 1.6; }
        .profile-card {
            background: var(--auth-profile-card-background, linear-gradient(135deg, var(--fanous-color-surface-raised) 0%, var(--fanous-color-surface) 100%)); padding: 2rem; border-radius: var(--auth-profile-card-radius, 12px);
            border: 1px solid var(--auth-profile-card-border, color-mix(in srgb, var(--fanous-color-text-secondary) 20%, transparent)); box-shadow: var(--auth-profile-card-shadow, 0 4px 20px rgba(0, 0, 0, 0.4)); max-width: 600px; margin: 0 auto;
        }
        .profile-card h2 { color: var(--auth-profile-heading-text, var(--fanous-color-text-primary)); margin-bottom: 1.5rem; font-size: 1.5rem; }
        /* Signed-in page: one vertical rhythm between every block (welcome, apps, profile, passkeys) */
        #loggedInView > * { margin-block: 0; margin-inline: auto; }
        #loggedInView > * + * { margin-block-start: var(--auth-profile-stack-gap, 2rem); }
        .profile-field { margin-bottom: 1rem; padding: 1rem; background: var(--fanous-color-background); border: 1px solid var(--fanous-color-divider, transparent); border-radius: 8px; }
        .profile-field[hidden] { display: none; }
        .profile-field label {
            display: block; color: var(--fanous-color-text-secondary); font-size: 0.875rem; margin-bottom: 0.5rem; text-transform: uppercase; letter-spacing: 0.05em;
        }
        .profile-field .value { color: var(--fanous-color-text-primary); font-size: 1.125rem; font-weight: 500; overflow-wrap: anywhere; text-align: start; }
        .badge { display: inline-block; padding: 4px 12px; border-radius: 6px; font-size: 0.875rem; font-weight: 600; margin-inline-end: 8px; }
        .badge-admin { background: #b91c1c; color: #fff; }
        .badge-user { background: #047857; color: #fff; }
        .welcome-message {
            background: var(--auth-profile-welcome-background, linear-gradient(135deg, rgba(5, 150, 105, 0.15) 0%, rgba(16, 185, 129, 0.08) 100%));
            border: 1px solid var(--auth-profile-welcome-border, #059669); padding: 1.5rem; border-radius: 12px; margin: 0 auto 2rem; text-align: center; max-width: 600px;
        }
        .welcome-message h3 { color: var(--auth-profile-welcome-text, var(--fanous-color-success-text, #0f5a2c)); margin-bottom: 0.5rem; font-size: 1.5rem; }
        .error-message {
            background: rgba(220, 38, 38, 0.1); border: 1px solid #dc2626; padding: 1rem; border-radius: 8px; margin-bottom: 1rem; color: var(--fanous-color-error-text);
        }
        /* The lantern street shows behind the page: a flat page colour, and tinted notices get a solid surface under their tint */
        html.fanous-street body { background: var(--auth-profile-page-background, var(--fanous-color-background)); }
        html.fanous-street .welcome-message { background: var(--auth-profile-welcome-background, linear-gradient(135deg, rgba(5, 150, 105, 0.15) 0%, rgba(16, 185, 129, 0.08) 100%)), var(--fanous-color-surface); }
        html.fanous-street .error-message { background: linear-gradient(rgba(220, 38, 38, 0.1), rgba(220, 38, 38, 0.1)), var(--fanous-color-surface); }
        .footer {
            background: linear-gradient(135deg, var(--fanous-color-background) 0%, var(--fanous-color-surface-raised) 100%); padding: 2rem;
            border-top: 1px solid color-mix(in srgb, var(--fanous-color-text-secondary) 20%, transparent); text-align: center; color: var(--fanous-color-text-secondary);
        }

        @media (max-width: 640px) {
            .container { padding: 1.5rem 1rem; }
            .hero h1 { font-size: 2rem; }
            .apps-cards { grid-template-columns: 1fr; }
            .profile-card { padding: 1.25rem; }
        }

        /* Confirmation dialog (never a browser prompt) */
        .confirm-dialog {
            padding: 0; border: 1px solid color-mix(in srgb, var(--fanous-color-text-secondary) 20%, transparent); border-radius: 12px;
            max-inline-size: min(28rem, calc(100vw - 2rem)); inline-size: 100%; margin: auto;
            background: var(--fanous-color-surface-raised); color: var(--fanous-color-text-primary); box-shadow: 0 20px 50px rgba(0, 0, 0, 0.5);
        }
        .confirm-dialog::backdrop { background: rgba(0, 0, 0, 0.6); }
        .confirm-dialog form { padding: 1.5rem; }
        .confirm-dialog h2 { font-size: 1.125rem; margin-block-end: 0.5rem; text-align: start; }
        .confirm-dialog p { color: var(--fanous-color-text-secondary); font-size: 0.9rem; line-height: 1.5; margin-block-end: 1.5rem; text-align: start; overflow-wrap: anywhere; }
        .confirm-actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 0.5rem; }
        .confirm-actions .btn { padding: 0.6rem 1.1rem; font-size: 0.9rem; }
        .btn-danger { background: #dc2626; color: #fff; border: 1px solid #b91c1c; }
        .btn-danger:hover { background: #b91c1c; }
        .btn-danger:disabled { background: #64748b; border-color: #475569; color: #ffffff; opacity: 1; cursor: not-allowed; }
        .btn-danger[data-busy="true"]:disabled { background: #991b1b; border-color: #7f1d1d; color: #ffffff; opacity: 1; cursor: wait; }
        .delete-list { margin: 0 0 1.25rem; padding-inline-start: 1.25rem; display: flex; flex-direction: column; gap: 0.65rem; color: var(--fanous-color-text-secondary); line-height: 1.55; text-align: start; }
        .delete-note { color: var(--fanous-color-text-secondary); font-size: 0.95rem; line-height: 1.55; margin-bottom: 1.25rem; text-align: start; }
        .delete-confirm-label { display: block; font-size: 0.9rem; font-weight: 600; margin-bottom: 0.45rem; text-align: start; color: var(--fanous-color-text-primary); }
        .delete-confirm-input { width: 100%; padding: 0.6rem 0.75rem; border-radius: 8px; border: 1px solid var(--fanous-color-outline, rgba(127,127,127,.5)); background: var(--fanous-color-background); color: var(--fanous-color-text-primary); font-family: inherit; font-size: 0.95rem; margin-bottom: 0.75rem; }
        /* Solid high-contrast disabled input (>= 10:1 in both light and dark; never opacity-dimmed) */
        .delete-confirm-input:disabled {
            opacity: 1; cursor: not-allowed;
            background: light-dark(#f1f5f9, #0f172a);
            color: light-dark(#0f172a, #e2e8f0);
            border-color: light-dark(#64748b, #64748b);
        }
        .delete-status { margin-top: 0; margin-bottom: 1rem; font-size: 0.9rem; line-height: 1.45; min-height: 1.25rem; text-align: start; color: var(--fanous-color-text-primary); }
        .delete-status:empty { display: none; }
        .delete-status[data-tone="error"] { color: var(--fanous-color-error-text, #dc2626); }
        .delete-stack { display: flex; flex-direction: column; gap: 1rem; max-width: 600px; margin: 0 auto; }
        .container:has(.delete-stack) { padding-top: 1.25rem; padding-bottom: 1.5rem; }
        .delete-stack > .profile-card, .delete-stack > .welcome-message { margin: 0; width: 100%; }
        .delete-stack .hero { margin-bottom: 0.25rem; }
        /* Solid heading ink on the deletion page, so light mode has full contrast on cream surfaces */
        .delete-stack .hero h1 { text-wrap: balance; font-size: clamp(1.6rem, 2.8vw, 2.2rem); margin-bottom: 0.45rem; background: none; -webkit-background-clip: border-box; -webkit-text-fill-color: currentColor; background-clip: border-box; color: var(--auth-profile-heading-text, var(--fanous-color-text-primary)); }
        .delete-stack .hero p { font-size: 0.98rem; line-height: 1.48; }
        .delete-stack .error-message { margin-bottom: 0; padding: 0.75rem 1rem; font-size: 0.92rem; }
        .delete-stack .profile-card { padding: 1.25rem 1.5rem; }
        .delete-stack .profile-card h2 { margin-bottom: 0.75rem; font-size: 1.25rem; }
        .delete-stack .delete-list { gap: 0.4rem; margin-bottom: 0.85rem; font-size: 0.9rem; line-height: 1.45; }
        .delete-stack .profile-field { padding: 0.6rem 0.85rem; margin-bottom: 0.65rem; }
        .delete-stack .card-actions { margin-top: 0.85rem; }
        .delete-stack .card-actions .btn { transition: none; }
        .confirm-dialog:has(.delete-confirm-input) .btn { transition: none; }
        @media (max-width: 640px) {
            .container:has(.delete-stack) { padding: 1rem 0.9rem; }
            .delete-stack { gap: 0.85rem; }
            .delete-stack .hero h1 { font-size: 1.65rem; margin-bottom: 0.4rem; }
            .delete-stack .hero p { font-size: 0.95rem; line-height: 1.45; }
            .delete-stack .profile-card { padding: 1rem; }
            .delete-stack .card-actions .btn { flex: 1 1 auto; text-align: center; justify-content: center; }
            .delete-stack .delete-note { font-size: 0.9rem; margin-bottom: 0.75rem; }
        }
        /* Larger text on a phone (under 20rem: 320px at 150% and 200%): the page is never wider than the screen. The room
           comes from the paddings; headings stop growing at a size their longest word fits */
        @media not all and (min-width: 20rem) {
            .container, .container:has(.delete-stack) { padding: 1rem .5rem; overflow-wrap: break-word; }
            .footer { padding: 1rem .5rem; overflow-wrap: break-word; }
            .profile-card, .delete-stack .profile-card, .welcome-message { padding: .75rem; }
            .profile-field, .delete-stack .profile-field, .passkey-item { padding: .5rem; }
            .hero h1, .delete-stack .hero h1 { font-size: min(2rem, 12vw); }
            .profile-card h2, .delete-stack .profile-card h2, .welcome-message h3 { font-size: min(1.5rem, 11vw); }
            .passkey-rename input { min-width: 0; }
            .btn { max-width: 100%; }
            .confirm-dialog { max-inline-size: calc(100vw - 1rem); }
            .confirm-dialog form { padding: .75rem; overflow-wrap: break-word; }
            .confirm-dialog h2 { font-size: min(1.125rem, 10vw); }
            .confirm-actions .btn { padding-inline: .5rem; text-align: center; }
        }
`;

const ICON_SIGNIN = '<svg class="aun-menu-icon aun-flip" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/></svg>';
const ICON_SESSIONS = '<svg class="aun-menu-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg>';
const ICON_SIGNOUT = '<svg class="aun-menu-icon aun-flip" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>';

/** A year in the page's digits: Eastern Arabic (Hindi) numerals ٠–٩ in Arabic (owner rule 2026-11-15). */
export function yearText(year: number, locale: Locale): string {
  return formatNumber(year, locale, { useGrouping: false });
}

export function renderHomePage(o: HomePageOptions): string {
  const theme = o.theme ?? { id: builtinDefaultTheme(), css: compileBuiltin(builtinDefaultTheme(), o.authServerUrl)!.tokensCss };
  const t = MESSAGES[o.locale];
  const e = escapeHtml;
  const other: Locale = o.locale === "ar" ? "en" : "ar";
  const isLoggedIn = o.user !== null;
  // The page's own path and query, without the one-shot ?error= message
  // (never protocol-relative: a request path like //evil.example stays on this site)
  const here = new URL(sameSitePath(o.path ?? "/"), "https://profile.invalid");
  here.searchParams.delete("error");
  const accountSwitcher = `<div class="account-switcher" id="accountSwitcher" style="display: none; position: relative;">
                    <button type="button" class="account-trigger aun-acct-btn" id="accountTrigger" aria-haspopup="menu" aria-expanded="false" aria-controls="accountDropdown" onclick="toggleAccountDropdown()">
                        <span class="aun-avatar" id="activeAvatar" aria-hidden="true">?</span>
                        <span class="aun-acct-name" id="activeEmail" dir="auto">${e(t.loading)}</span>
                        <span class="visually-hidden">${e(t.accountMenu)}</span>
                        <!-- the shared caret: the same chevron (lucide chevron-down) as every other app's account pill -->
                        <svg class="aun-caret" id="chevronIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                            <path d="m6 9 6 6 6-6"/>
                        </svg>
                    </button>
                    <div class="account-dropdown aun-menu" id="accountDropdown" role="menu" hidden>
                        <div class="aun-menu-who" id="accountWho"></div>
                        <div class="aun-menu-sep" role="separator"></div>
                        <span class="dropdown-header aun-menu-label" id="accountsLabel">${e(t.moreAccounts)}</span>
                        <div class="accounts-list" id="accountsList" role="group" aria-labelledby="accountsLabel"></div>
                        <button type="button" class="dropdown-action aun-menu-item" role="menuitem" id="addAccountBtn" onclick="handleAddAccount()">${ICON_SIGNIN}<span class="aun-menu-text">${e(t.addAccount)}</span></button>
                        <div class="aun-menu-sep" role="separator"></div>
                        <button type="button" class="dropdown-action aun-menu-item" role="menuitem" onclick="handleManageSessions()">${ICON_SESSIONS}<span class="aun-menu-text">${e(t.manageSessions)}</span></button>
                        ${renderAppsSection(o.apps, t)}
                        <div class="aun-menu-sep" role="separator"></div>
                        <button type="button" class="dropdown-action aun-menu-item" role="menuitem" id="signOutOne" onclick="requestSignOutAccount(currentUser.id)">${ICON_SIGNOUT}<span class="aun-menu-text">${e(t.signOut)}</span></button>
                        <button type="button" class="dropdown-action danger aun-menu-item aun-menu-item--danger" role="menuitem" id="signOutAllBtn" onclick="requestSignOutAll()">${ICON_SIGNOUT}<span class="aun-menu-text">${e(t.signOutAll)}</span></button>
                    </div>
                </div>`;
  // The shared header (AlUmmahNow docs/design/NAV.md "Header"): brand, QA/stage badge, language,
  // light/dark, then the account menu, or Sign in when signed out (no links to other sites)
  const header = pageHeaderHtml({
    lang: o.locale,
    brandHref: o.locale === "ar" ? "/?lang=ar" : "/",
    app: APP_NAMES.account[o.locale],
    environment: o.environment,
    langHref: langHref(here, other),
    account: isLoggedIn ? accountSwitcher : undefined,
    signInHref: `/login?return=${encodeURIComponent(here.pathname + here.search)}`,
  });

  const street = !!o.street && streetOn(theme.css);

  return `<!DOCTYPE html>
<html lang="${o.locale}" dir="${dirFor(o.locale)}" data-theme="${e(theme.id)}"${street ? streetVariantAttr(o.cookie) : ''}>
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${e(t.pageTitle)}</title>
    ${iconLinks(o.environment, { manifest: true, themeColor: PROFILE_THEME_COLOR })}
    <style>${theme.css}${NAV_FONTS_CSS}${NAV_CSS}${STYLES}${PAGE_HEADER_CSS}</style>
    ${street ? streetHeadTags() : ''}
    <script>${PAGE_MODE_SCRIPT}</script>
</head>
<body>
    ${header}

    <main class="container">
        <div id="errorContainer"></div>

        <div id="loggedOutView" style="display: none;">
            <div class="hero">
                <h1>${e(t.heroTitle)}</h1>
                <p>${e(t.heroBody)}</p>
            </div>
            <div style="text-align: center;">
                <button type="button" onclick="handleLogin()" class="btn btn-primary" style="font-size: 1.1rem; padding: 1rem 2rem;">
                    🔐 ${e(t.signIn)}
                </button>
            </div>
        </div>

        <div id="loggedInView" style="display: none;">
            <div class="welcome-message">
                <h3>${e(t.welcomeTitle)}</h3>
                <p>${e(t.welcomeBody)}</p>
            </div>

            ${isLoggedIn ? renderAppCards(o.apps, t) : ""}

            <div class="profile-card">
                <h2>${e(t.profileHeading)}</h2>
                <div class="profile-field" id="userNameField" hidden><label>${e(t.name)}</label><div class="value" id="userName" dir="auto"></div></div>
                <div class="profile-field"><label>${e(t.email)}</label><div class="value" id="userEmail" dir="ltr">-</div></div>
                <div class="profile-field"><label>${e(t.role)}</label><div class="value" id="userRole">-</div></div>
                <div class="card-actions">
                    <button type="button" onclick="handleLogout()" class="btn btn-secondary">${e(t.signOut)}</button>
                </div>
            </div>

            <section class="profile-card passkeys-card" id="passkeys" aria-labelledby="passkeysHeading">
                <h2 id="passkeysHeading">${e(t.passkeysHeading)}</h2>
                <p class="apps-section-sub">${e(t.passkeysIntro)}</p>
                <p class="apps-section-sub" id="passkeysStaffNote" hidden>${e(t.passkeysStaffNote)}</p>
                <ul class="passkey-list" id="passkeyList" aria-live="polite"></ul>
                <p class="apps-section-sub" id="passkeysEmpty" hidden>${e(t.passkeysEmpty)}</p>
                <p class="passkey-status" id="passkeyStatus" role="status"></p>
                <div class="passkey-toast" id="passkeyToast" role="status" hidden>
                    <span id="passkeyToastText">${e(t.passkeyRemoved)}</span>
                    <button type="button" class="btn btn-secondary" id="passkeyUndo">${e(t.passkeyUndo)}</button>
                </div>
                <div class="card-actions">
                    <a class="btn btn-primary" id="passkeyAdd" href="/passkeys/add${o.locale === "ar" ? "?lang=ar" : ""}">${e(t.passkeyAdd)}</a>
                </div>
            </section>

            <section class="profile-card connections-card" id="connections" aria-labelledby="connectionsHeading" hidden>
                <h2 id="connectionsHeading">${e(t.connectionsHeading)}</h2>
                <p class="apps-section-sub">${e(t.connectionsIntro)}</p>
                <div class="connection-notice" id="connectionNotice" role="status" hidden>
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="m7.5 12.3 3 3 6-6.3"/></svg>
                    <p id="connectionNoticeText"></p>
                    <button type="button" id="connectionNoticeClose" aria-label="${e(t.connectionNoticeClose)}"><span aria-hidden="true">×</span></button>
                </div>
                <ul class="passkey-list connection-list" id="connectionList" aria-live="polite"></ul>
                <p class="apps-section-sub" id="connectionsEmpty" hidden>${e(t.connectionsEmpty)}</p>
                <p class="passkey-status" id="connectionStatus" role="status"></p>
            </section>

            ${o.accountDeletion ? `<section class="profile-card delete-account-card" id="delete-account" aria-labelledby="deleteAccountHeading">
                <h2 id="deleteAccountHeading">${e(t.deleteAccountHeading)}</h2>
                <p class="apps-section-sub">${e(t.deleteAccountCardIntro)}</p>
                <div class="card-actions">
                    <a class="btn btn-danger" id="deleteAccountLink" data-testid="profile-delete-account" href="/delete-account${o.locale === "ar" ? "?lang=ar" : ""}">${e(t.deleteAccountOpenPage)}</a>
                </div>
            </section>` : ""}
        </div>
    </main>

    <footer class="footer">
        <p>${e(t.footer.replace("{year}", formatNumber(new Date().getUTCFullYear(), o.locale, { useGrouping: false })))}</p>
    </footer>

    <dialog class="confirm-dialog" id="confirmDialog" role="alertdialog" aria-labelledby="confirmTitle" aria-describedby="confirmMessage">
        <form method="dialog">
            <h2 id="confirmTitle"></h2>
            <p id="confirmMessage"></p>
            <div class="confirm-actions">
                <button type="submit" value="cancel" class="btn btn-secondary" id="confirmCancel" autofocus>${e(t.confirmCancel)}</button>
                <button type="submit" value="confirm" class="btn btn-danger" id="confirmAction" data-testid="confirm-action"></button>
            </div>
        </form>
    </dialog>

    <script>
        var currentUser = ${scriptJson(o.user)};
        var isLoggedIn = ${isLoggedIn};
        var authServerUrl = ${scriptJson(o.authServerUrl)};
        var appUrl = ${scriptJson(o.appUrl)};
        var clientId = ${scriptJson(o.clientId)};
        var T = ${scriptJson(t)};
        var SIGNOUT_ICON = ${scriptJson(ICON_SIGNOUT)};
        var PAGE_LANG = ${scriptJson(o.locale)};
        ${clientFormatScript(o.locale)}


        var accounts = [];
        var dropdownOpen = false;
        var MAX_ACCOUNTS = 3;

        function esc(s) {
            return String(s).replace(/[&<>"']/g, function (c) {
                return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
            });
        }
        function formatRelativeTime(dateString) {
            var diffMins = Math.floor((Date.now() - new Date(dateString).getTime()) / 60000);
            if (diffMins < 1) return T.justNow;
            if (diffMins < 60) return T.minutesAgo.replace('{n}', aunNum(diffMins));
            if (diffMins < 1440) return T.hoursAgo.replace('{n}', aunNum(Math.floor(diffMins / 60)));
            return T.daysAgo.replace('{n}', aunNum(Math.floor(diffMins / 1440)));
        }
        // Every sign-in goes through this app's /login (it keeps the return path).
        // No prompt = auth decides (silent for its active account, else the form);
        // 'none' = silent only (after switching accounts); 'login' = add an account.
        function loginUrl(prompt) {
            var url = '/login?return=' + encodeURIComponent(window.location.pathname + window.location.search);
            return prompt ? url + '&prompt=' + prompt : url;
        }

        // The menu never leaves the screen (AlUmmahNow docs/design/NAV.md): fit it once shown
        ${FIT_TO_VIEWPORT_ES5}
        function setAccountDropdown(open) {
            dropdownOpen = open;
            document.getElementById('accountDropdown').hidden = !open;
            if (open) fitToViewport(document.getElementById('accountDropdown'));
            document.getElementById('accountTrigger').setAttribute('aria-expanded', open ? 'true' : 'false');
        }
        function menuItems() {
            return Array.prototype.slice.call(document.querySelectorAll('#accountDropdown a, #accountDropdown button:not([disabled])'))
                .filter(function (el) { return el.offsetParent !== null; });
        }
        // Keyboard (AlUmmahNow docs/design/NAV.md): ArrowDown on the button opens at the first item;
        // ArrowUp/ArrowDown move, Home/End jump, Escape closes and returns focus to the button.
        // Signed out, the header has Sign in instead of the account menu
        if (document.getElementById('accountTrigger')) document.getElementById('accountTrigger').addEventListener('keydown', function (e) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAccountDropdown(true); var l = menuItems(); if (l[0]) l[0].focus(); }
        });
        if (document.getElementById('accountDropdown')) document.getElementById('accountDropdown').addEventListener('keydown', function (e) {
            var list = menuItems();
            var i = list.indexOf(document.activeElement);
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                var next = (i + (e.key === 'ArrowDown' ? 1 : -1) + list.length) % list.length;
                if (list[next]) list[next].focus();
            } else if (e.key === 'Home' || e.key === 'End') {
                e.preventDefault();
                var target = list[e.key === 'Home' ? 0 : list.length - 1];
                if (target) target.focus();
            }
        });
        function toggleAccountDropdown() { setAccountDropdown(!dropdownOpen); }
        document.addEventListener('click', function (e) {
            var switcher = document.getElementById('accountSwitcher');
            if (switcher && !switcher.contains(e.target) && dropdownOpen) setAccountDropdown(false);
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && dropdownOpen) { setAccountDropdown(false); document.getElementById('accountTrigger').focus(); }
        });

        // The list is every account signed in to this browser, from the auth
        // server; this app's own user is only a placeholder until it loads.
        async function loadAccounts() {
            if (isLoggedIn && currentUser && accounts.length === 0) {
                accounts = [{ userId: currentUser.id, email: currentUser.email, isActive: true, lastUsed: new Date().toISOString() }];
                renderAccountSwitcher();
            }
            try {
                var response = await fetch(authServerUrl + '/session/accounts', { credentials: 'include' });
                if (response.ok) {
                    var data = await response.json();
                    if (data.accounts && data.accounts.length > 0) {
                        accounts = data.accounts;
                        renderAccountSwitcher();
                    }
                }
            } catch (error) {
                console.error('Failed to load multi-account data from auth server:', error);
            }
        }

        function initialOf(text) { return (Array.from(String(text || '?').trim())[0] || '?').toUpperCase(); }
        // An email that keeps its domain when it does not fit (AlUmmahNow docs/design/NAV.md): the
        // local part shrinks with an ellipsis, "@domain" stays whole, the full address is the tooltip
        function emailHtml(email, cls) {
            var at = email.lastIndexOf('@');
            if (at <= 0) return '<span class="' + cls + '" dir="ltr" title="' + esc(email) + '">' + esc(email) + '</span>';
            return '<span class="' + cls + ' aun-email" dir="ltr" title="' + esc(email) + '"><span class="aun-email-local">' + esc(email.slice(0, at)) + '</span><span class="aun-email-domain">' + esc(email.slice(at)) + '</span></span>';
        }
        // The account's name (auth's /session list carries it), else the email
        function nameOf(account) { return (account && account.name && String(account.name).trim()) || (account && account.email) || ''; }

        function renderAccountSwitcher() {
            var switcher = document.getElementById('accountSwitcher');
            if (!isLoggedIn || !currentUser) { switcher.style.display = 'none'; return; }
            switcher.style.display = 'inline-block';
            // The current account: auth's active one, else this app's own user
            var activeAccount = accounts.find(function (a) { return a.isActive; }) || accounts.find(function (a) { return a.userId === currentUser.id; });
            var displayAccount = activeAccount || { email: currentUser.email };
            var name = nameOf(displayAccount);
            document.getElementById('activeAvatar').textContent = initialOf(name);
            document.getElementById('activeEmail').textContent = name;
            // Your profile: the account's name (never its id); no row when it has none (the email shows below)
            var hasName = !!(displayAccount.email && name && name !== displayAccount.email);
            document.getElementById('userNameField').hidden = !hasName;
            document.getElementById('userName').textContent = hasName ? name : '';
            document.getElementById('accountWho').innerHTML =
                '<span class="aun-avatar aun-avatar--lg" aria-hidden="true">' + esc(initialOf(name)) + '</span>' +
                '<span class="aun-menu-who-text"><span class="aun-menu-who-name" dir="auto">' + esc(name) + '</span>' +
                (displayAccount.email && displayAccount.email !== name ? emailHtml(displayAccount.email, 'aun-menu-who-sub') : '') + '</span>';

            // More accounts (the Google pattern): the current account is the top of the menu; the
            // other accounts are listed here, each with a sign-out icon button
            var others = accounts.filter(function (a) { return a !== activeAccount; });
            var several = accounts.length > 1;
            document.getElementById('accountsLabel').hidden = others.length === 0;
            document.getElementById('accountsList').innerHTML = others.map(function (account) {
                var id = esc(account.userId);
                var label = nameOf(account);
                var lines = (account.email && account.email !== label ? emailHtml(account.email, 'aun-acct-email') : '') +
                    (account.isActive ? '<span class="aun-acct-current status">' + esc(T.active) + '</span>' : '');
                return '<div class="account-item aun-acct-row' + (account.isActive ? ' active' : '') + '" data-user-id="' + id + '" data-testid="account-item">' +
                    '<button type="button" class="aun-menu-item" role="menuitem" aria-label="' + esc(T.switchTo.replace('{name}', label)) + '" onclick="handleSwitchAccount(this.parentNode.dataset.userId)">' +
                    '<span class="aun-avatar" aria-hidden="true">' + esc(initialOf(label)) + '</span>' +
                    '<span class="aun-acct-text account-details"><span class="aun-acct-label email" dir="auto">' + esc(label) + '</span>' + lines + '</span>' +
                    '</button>' +
                    '<button type="button" class="sign-out-btn aun-acct-signout" data-user-id="' + id + '" onclick="event.stopPropagation(); requestSignOutAccount(this.dataset.userId)" aria-label="' + esc(T.signOutOf.replace('{name}', label)) + '" title="' + esc(T.signOutOf.replace('{name}', label)) + '">' + SIGNOUT_ICON + '</button>' +
                    '</div>';
            }).join('');
            document.getElementById('addAccountBtn').style.display = accounts.length < MAX_ACCOUNTS ? 'flex' : 'none';
            document.getElementById('signOutAllBtn').style.display = several ? 'flex' : 'none';
        }

        async function handleSwitchAccount(userId) {
            try {
                var response = await fetch(authServerUrl + '/session/switch', {
                    method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'include',
                    body: JSON.stringify({ userId: userId }),
                });
                if (response.ok) {
                    // Silent re-auth: the auth server's active account just changed.
                    window.location.href = loginUrl('none');
                } else {
                    console.error('Failed to switch account:', await response.text());
                }
            } catch (error) {
                console.error('Failed to switch account:', error);
            }
        }

        // In-page confirmation: Cancel, Esc and a click on the backdrop do nothing
        var confirmPending = null;
        function askToConfirm(title, message, action, onConfirm) {
            var dlg = document.getElementById('confirmDialog');
            if (!dlg || typeof dlg.showModal !== 'function' || dlg.open) return;
            document.getElementById('confirmTitle').textContent = title;
            document.getElementById('confirmMessage').textContent = message;
            document.getElementById('confirmAction').textContent = action;
            confirmPending = onConfirm;
            dlg.returnValue = '';
            setAccountDropdown(false);
            dlg.showModal();
            document.getElementById('confirmCancel').focus();
        }
        (function () {
            var dlg = document.getElementById('confirmDialog');
            dlg.addEventListener('click', function (e) { if (e.target === dlg) dlg.close('cancel'); });
            dlg.addEventListener('close', function () {
                var run = confirmPending;
                confirmPending = null;
                if (run && dlg.returnValue === 'confirm') run();
                else document.getElementById('accountTrigger').focus();
            });
        })();
        // ---------- Passkeys (AUTH-PASSKEYS) ----------
        var passkeyUndoTimer = null;
        var passkeyUndoId = null;
        function pkApi(path, method, body) {
            var q = PAGE_LANG === 'ar' ? '?lang=ar' : '';
            return fetch('/api/passkeys' + path + q, { method: method || 'GET', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })
                .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.__status = r.status; return j; }); });
        }
        // "28 Nov 2026" / «٢٨ نوفمبر ٢٠٢٦»: the month by name in both languages, as the rest of the site shows dates
        function pkDate(ms) { return aunDate(ms, { day: 'numeric', month: 'short', year: 'numeric' }); }
        // A details line of whole facts with separators that never end or start a line (.aun-meta). ltrFirst: the first
        // fact is a domain, kept left to right in Arabic.
        function metaLine(parts, ltrFirst) {
            var meta = document.createElement('div'); meta.className = 'passkey-meta aun-meta';
            var row = document.createElement('div'); row.className = 'aun-meta-row';
            parts.forEach(function (text, i) {
                // The part follows the page's direction (its separator sits on the page's start side); the text inside keeps its own
                var part = document.createElement('span'); part.className = 'aun-meta-part';
                var inner = document.createElement('bdi'); inner.textContent = text;
                if (i === 0 && ltrFirst) inner.setAttribute('dir', 'ltr');
                part.appendChild(inner); row.appendChild(part);
            });
            meta.appendChild(row);
            return meta;
        }
        var passkeyMax = 10; // until the list arrives with the server's limit
        function pkSay(msg, tone) { var el = document.getElementById('passkeyStatus'); el.textContent = msg || ''; if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone'); }
        function renderPasskeys(data) {
            var list = document.getElementById('passkeyList');
            var items = (data && data.passkeys) || [];
            document.getElementById('passkeysEmpty').hidden = items.length > 0;
            document.getElementById('passkeysStaffNote').hidden = !(data && data.staff);
            if (data && data.max) passkeyMax = data.max;
            document.getElementById('passkeyAdd').hidden = !!data && (items.length >= (data.max || 10) || data.canAdd === false);
            // Nothing to list and adding isn't offered (a staff member's first passkey needs an emailed code
            // Auth can't send): the whole card is hidden, no "add one" text for a feature that isn't there
            document.getElementById('passkeys').hidden = !!data && data.canAdd === false && items.length === 0;
            list.innerHTML = '';
            items.forEach(function (p) {
                var li = document.createElement('li');
                li.className = 'passkey-item';
                li.setAttribute('data-passkey-id', p.id);
                var info = document.createElement('div');
                var name = document.createElement('div'); name.className = 'passkey-name';
                // Starts at the page's start edge; <bdi> keeps a name in another script in its own order
                var nameText = document.createElement('bdi'); nameText.textContent = p.name; name.appendChild(nameText);
                var meta = metaLine([p.synced ? T.passkeySynced : T.passkeyDevice, T.passkeyCreated.replace('{date}', pkDate(p.createdAt)), p.lastUsedAt ? T.passkeyLastUsed.replace('{date}', pkDate(p.lastUsedAt)) : T.passkeyNeverUsed], false);
                info.appendChild(name); info.appendChild(meta);
                var actions = document.createElement('div'); actions.className = 'passkey-actions';
                var rename = document.createElement('button'); rename.type = 'button'; rename.className = 'btn btn-secondary'; rename.textContent = T.passkeyRename;
                rename.setAttribute('aria-label', T.passkeyRename + ': ' + p.name);
                rename.addEventListener('click', function () { startRename(li, p); });
                var remove = document.createElement('button'); remove.type = 'button'; remove.className = 'btn btn-danger'; remove.textContent = T.passkeyRemove;
                remove.setAttribute('aria-label', T.passkeyRemove + ': ' + p.name);
                remove.addEventListener('click', function () {
                    askToConfirm(T.passkeyRemoveTitle, T.passkeyRemoveMessage.replace('{name}', function () { return p.name; }), T.passkeyRemove, function () { removePasskey(p); });
                });
                actions.appendChild(rename); actions.appendChild(remove);
                li.appendChild(info); li.appendChild(actions);
                list.appendChild(li);
            });
        }
        function loadPasskeys(retried) {
            if (!isLoggedIn) return;
            // The list is a read: one quiet retry on a server or network hiccup before showing the error
            var failed = function (status) {
                if (!retried && (status === 0 || status >= 500)) { setTimeout(function () { loadPasskeys(true); }, 800); return; }
                pkSay(T.passkeyError, 'error');
            };
            pkApi('').then(function (j) { if (j.__status === 200) renderPasskeys(j); else failed(j.__status); }, function () { failed(0); });
        }
        function startRename(li, p) {
            var form = document.createElement('form'); form.className = 'passkey-rename';
            var input = document.createElement('input'); input.value = p.name; input.maxLength = 64; input.setAttribute('aria-label', T.passkeyRenameLabel); input.setAttribute('dir', 'auto');
            var save = document.createElement('button'); save.type = 'submit'; save.className = 'btn btn-primary'; save.textContent = T.passkeySave;
            var cancel = document.createElement('button'); cancel.type = 'button'; cancel.className = 'btn btn-secondary'; cancel.textContent = T.passkeyCancel;
            cancel.addEventListener('click', function () { loadPasskeys(); });
            form.addEventListener('submit', function (ev) {
                ev.preventDefault();
                pkApi('/' + encodeURIComponent(p.id), 'PATCH', { name: input.value }).then(function (j) { if (j.__status === 200) { pkSay(''); loadPasskeys(); } else pkSay(T.passkeyError, 'error'); });
            });
            form.appendChild(input); form.appendChild(save); form.appendChild(cancel);
            li.innerHTML = ''; li.appendChild(form); input.focus(); input.select();
        }
        function removePasskey(p) {
            pkApi('/' + encodeURIComponent(p.id), 'DELETE').then(function (j) {
                if (j.__status === 200) {
                    loadPasskeys();
                    passkeyUndoId = p.id;
                    var toast = document.getElementById('passkeyToast'); toast.hidden = false;
                    document.getElementById('passkeyUndo').focus();
                    clearTimeout(passkeyUndoTimer);
                    passkeyUndoTimer = setTimeout(function () { toast.hidden = true; passkeyUndoId = null; }, 30000);
                } else if (j.error === 'last_staff_passkey') pkSay(T.passkeyLastStaff, 'error');
                else pkSay(T.passkeyError, 'error');
            });
        }
        document.getElementById('passkeyUndo').addEventListener('click', function () {
            if (!passkeyUndoId) return;
            var id = passkeyUndoId; passkeyUndoId = null; clearTimeout(passkeyUndoTimer);
            document.getElementById('passkeyToast').hidden = true;
            pkApi('/' + encodeURIComponent(id) + '/restore', 'POST').then(function (j) { if (j.__status !== 200) pkSay(j.error === 'limit' ? T.passkeyLimit.replace('{n}', aunNum(passkeyMax)) : T.passkeyError, 'error'); loadPasskeys(); });
        });
        loadPasskeys();

        // ---------- Connected apps and agents (AUN-AGENTS §8.3) ----------
        function cnApi(path, method) {
            var q = PAGE_LANG === 'ar' ? '?lang=ar' : '';
            return fetch('/api/connections' + path + q, { method: method || 'GET', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } })
                .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j.__status = r.status; return j; }); });
        }
        function cnSay(msg, tone) { var el = document.getElementById('connectionStatus'); el.textContent = msg || ''; if (tone) el.setAttribute('data-tone', tone); else el.removeAttribute('data-tone'); }
        // "Claude no longer has access to your account.": the app's name in its own direction, in the card's notice
        function cnNotice(appName) {
            var box = document.getElementById('connectionNotice'), text = document.getElementById('connectionNoticeText');
            text.textContent = '';
            var at = T.connectionRevoked.indexOf('{name}');
            var who = document.createElement('bdi'); var strong = document.createElement('strong'); strong.textContent = appName; who.appendChild(strong);
            text.appendChild(document.createTextNode(T.connectionRevoked.slice(0, at))); text.appendChild(who); text.appendChild(document.createTextNode(T.connectionRevoked.slice(at + 6)));
            box.hidden = !appName;
        }
        document.getElementById('connectionNoticeClose').addEventListener('click', function () { document.getElementById('connectionNotice').hidden = true; });
        function renderConnections(data) {
            var card = document.getElementById('connections');
            var list = document.getElementById('connectionList');
            var items = (data && data.apps) || [];
            card.hidden = false;
            document.getElementById('connectionsEmpty').hidden = items.length > 0;
            list.innerHTML = '';
            items.forEach(function (a) {
                var li = document.createElement('li');
                li.className = 'passkey-item connection-item';
                li.setAttribute('data-client-id', a.clientId);
                var info = document.createElement('div');
                var name = document.createElement('div'); name.className = 'passkey-name';
                var nameText = document.createElement('bdi'); nameText.textContent = a.name; name.appendChild(nameText);
                var meta = metaLine([a.domain || T.connectionRegistered, T.connectionAllowed.replace('{date}', pkDate(a.grantedAt)), a.lastUsedAt ? T.connectionLastUsed.replace('{date}', pkDate(a.lastUsedAt)) : T.connectionNeverUsed], !!a.domain);
                info.appendChild(name); info.appendChild(meta);
                if (a.scopes && a.scopes.length) {
                    var can = document.createElement('p'); can.className = 'connection-scopes-label'; can.textContent = T.connectionCan;
                    var ul = document.createElement('ul'); ul.className = 'connection-scopes';
                    a.scopes.forEach(function (s) { var sli = document.createElement('li'); sli.textContent = s.label; ul.appendChild(sli); });
                    info.appendChild(can); info.appendChild(ul);
                }
                var actions = document.createElement('div'); actions.className = 'passkey-actions';
                var revoke = document.createElement('button'); revoke.type = 'button'; revoke.className = 'btn btn-danger'; revoke.textContent = T.connectionRevoke;
                revoke.setAttribute('aria-label', T.connectionRevoke + ': ' + a.name);
                revoke.addEventListener('click', function () {
                    askToConfirm(T.connectionRevokeTitle, T.connectionRevokeMessage.replace('{name}', function () { return a.name; }), T.connectionRevoke, function () { revokeConnection(a); });
                });
                actions.appendChild(revoke);
                li.appendChild(info); li.appendChild(actions);
                list.appendChild(li);
            });
        }
        function loadConnections(retried) {
            if (!isLoggedIn) return;
            var failed = function (status) {
                if (!retried && (status === 0 || status >= 500)) { setTimeout(function () { loadConnections(true); }, 800); return; }
                // Off (404): no section at all; anything else shows the card with the error
                if (status === 404) { document.getElementById('connections').hidden = true; return; }
                document.getElementById('connections').hidden = false;
                cnSay(T.connectionError, 'error');
            };
            cnApi('').then(function (j) { if (j.__status === 200 && j.off) failed(404); else if (j.__status === 200) renderConnections(j); else failed(j.__status); }, function () { failed(0); });
        }
        function revokeConnection(a) {
            cnApi('/' + encodeURIComponent(a.clientId), 'DELETE').then(function (j) {
                if (j.__status === 204 || j.__status === 404) { cnSay(''); cnNotice(a.name); loadConnections(); }
                else cnSay(T.connectionError, 'error');
            }, function () { cnSay(T.connectionError, 'error'); });
        }
        loadConnections();

        function requestSignOutAll() {
            askToConfirm(T.signOutAllTitle, T.signOutAllMessage, T.signOutAllAction, handleSignOutAll);
        }
        function requestSignOutAccount(userId) {
            var account = accounts.find(function (a) { return a.userId === userId; });
            var email = account ? account.email : '';
            askToConfirm(T.signOutAccountTitle, T.signOutAccountMessage.replace('{email}', function () { return email; }), T.signOutAccount, function () {
                handleSignOutAccount(userId);
            });
        }

        async function handleSignOutAccount(userId) {
            var others = accounts.filter(function (a) { return a.userId !== userId; });
            // The last account: single sign-out everywhere
            if (others.length === 0) { window.location.href = '/logout'; return; }
            try {
                var removed = accounts.find(function (a) { return a.userId === userId; });
                var response = await fetch(authServerUrl + '/session/accounts/' + encodeURIComponent(userId), { method: 'DELETE', credentials: 'include' });
                if (!response.ok) { console.error('Failed to sign out:', response.status); return; }
                if ((currentUser && userId === currentUser.id) || (removed && removed.isActive)) {
                    // This app was using that account: sign in silently as auth's new active account
                    window.location.href = loginUrl('none');
                } else {
                    await loadAccounts();
                }
            } catch (error) {
                console.error('Failed to sign out:', error);
            }
        }

        function handleAddAccount() { window.location.href = loginUrl('login'); }
        function handleManageSessions() { window.location.href = authServerUrl + '/settings/sessions' + (PAGE_LANG === 'ar' ? '?lang=ar' : ''); }
        async function handleSignOutAll() {
            try {
                await fetch(authServerUrl + '/session/all', { method: 'DELETE', credentials: 'include' });
                window.location.href = '/logout';
            } catch (error) {
                console.error('Failed to sign out all:', error);
            }
        }

        function renderUserUI(user) {
            document.getElementById('loggedInView').style.display = 'block';
            document.getElementById('loggedOutView').style.display = 'none';
            document.getElementById('userEmail').textContent = user.email;

            var roleDiv = document.getElementById('userRole');
            roleDiv.innerHTML = '';
            var roles = user.roles || [];
            roles.forEach(function (role) {
                var badge = document.createElement('span');
                var lower = role.toLowerCase();
                badge.className = lower === 'admin' || lower === 'super admin' ? 'badge badge-admin' : 'badge badge-user';
                badge.textContent = T.roleNames[lower] || role;
                roleDiv.appendChild(badge);
            });
            if (roles.length === 0) roleDiv.textContent = T.noRoles;
            loadAccounts();
        }

        async function updateUI() {
            if (isLoggedIn && currentUser) {
                renderUserUI(currentUser);
                try {
                    var response = await fetch('/api/me', { credentials: 'include' });
                    if (response.ok) renderUserUI(await response.json());
                } catch (err) {
                    console.error('Failed to fetch fresh user data:', err);
                }
            } else {
                document.getElementById('loggedInView').style.display = 'none';
                document.getElementById('loggedOutView').style.display = 'block';
            }
        }

        function handleLogin() { window.location.href = loginUrl(''); }
        function handleLogout() { window.location.href = '/logout'; }

        function checkForErrors() {
            var error = new URLSearchParams(window.location.search).get('error');
            if (error) {
                var box = document.createElement('div');
                box.className = 'error-message';
                var strong = document.createElement('strong');
                strong.textContent = T.authError + ' ';
                box.appendChild(strong);
                box.appendChild(document.createTextNode(error));
                document.getElementById('errorContainer').appendChild(box);
                window.history.replaceState({}, document.title, window.location.pathname);
            }
        }

        window.addEventListener('DOMContentLoaded', function () {
            updateUI();
            checkForErrors();
        });
    </script>
    ${o.analyticsToken ? `<script defer src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='${e(JSON.stringify({ token: o.analyticsToken }))}'></script>` : ""}
</body>
</html>`;
}

export interface DeleteAccountPageOptions {
  locale: Locale;
  user: { id: string; email: string; roles: string[] } | null;
  authServerUrl: string;
  theme?: { id: string; css: string };
  environment?: string;
  street?: boolean;
  path?: string;
  /** The account is gone (proven by the database, never by the query). */
  done?: DoneProof | null;
  reauth?: boolean;
  /** An unfinished deletion of this browser's account (from the database, never from the query). */
  stage?: "started" | "content_erased" | null;
  /** Signed in as someone else than the account whose deletion asked for this sign-in. */
  wrongAccount?: boolean;
  /** Whether a deletion is under way could not be read: say so and offer nothing to press. */
  unavailable?: boolean;
}

/** How long the page waits for one step: longer than the edge lets a request run. */
export const REQUEST_TIMEOUT_MS = 130_000;

/** Passes one confirmation runs before the person is asked again. */
export const MAX_PASSES_PER_CONFIRMATION = 50;

/** The page's address in a language: where a sign-in returns to, and with a sign-in asked for. */
const deletePagePath = (locale: Locale) => (locale === "ar" ? "/delete-account?lang=ar" : "/delete-account");
const deleteReauthPath = (locale: Locale) => (locale === "ar" ? "/delete-account?reauth=1&lang=ar" : "/delete-account?reauth=1");
const withPurgeDays = (text: string, locale: Locale) => text.replace("{days}", formatNumber(30, locale, { useGrouping: false }));

/** The deletion dialog's script: the source that goes into the page's <script> (its own tests run it). */
export function deleteAccountScript({ locale, userId, startedBefore }: { locale: Locale; userId: string; startedBefore: boolean }): string {
  const t = MESSAGES[locale];
  const withDays = (text: string) => withPurgeDays(text, locale);
  const returnPath = deletePagePath(locale);
  const reauthPageHref = deleteReauthPath(locale);
  return `        (function () {
            ${clientFormatScript(locale)}
            var EXPECTED_USER_ID = ${scriptJson(userId)};
            var STARTED_BEFORE = ${startedBefore ? "true" : "false"};
            var REQUEST_TIMEOUT_MS = ${REQUEST_TIMEOUT_MS};
            var STILL_HERE_MS = 8000;
            var MAX_PASSES = ${MAX_PASSES_PER_CONFIRMATION};
            /* Either word in either language: a keyboard may have only one of them */
            var CONFIRM_WORDS = ${scriptJson([MESSAGES.en.deleteAccountConfirmWord.toLowerCase(), MESSAGES.ar.deleteAccountConfirmWord])};
            var DELETING_LABEL = ${scriptJson(t.deleteAccountDeleting)};
            var DELETING_PASS = ${scriptJson(t.deleteAccountDeletingPass)};
            var CONFIRM_LABEL = ${scriptJson(t.deleteAccountConfirmAction)};
            var T = ${scriptJson({
              keepOpen: t.deleteAccountKeepOpen,
              restarted: t.deleteAccountRestarted,
              mismatch: t.deleteAccountMismatch,
              lastSuperAdmin: t.deleteAccountLastSuperAdmin,
              nothing: t.deleteAccountErrorNothing,
              started: t.deleteAccountErrorStarted,
              unknown: t.deleteAccountErrorUnknown,
              erased: t.deleteAccountContentErasedError,
              paused: t.deleteAccountPaused,
              pausedLater: t.deleteAccountPausedLater,
              busyNothing: t.deleteAccountBusyNothing,
              more: t.deleteAccountMore,
              leftChannel: t.deleteAccountLeftChannel,
              leftOther: t.deleteAccountLeftOther,
              anyway: t.deleteAccountAnyway,
              doneTitle: t.deleteAccountDoneTitle,
              done: withDays(`${t.deleteAccountDoneBody} ${t.deleteAccountDonePurge}`),
              doneAccount: withDays(`${t.deleteAccountDoneBodyAccount} ${t.deleteAccountDonePurge}`),
              doneChannel: withDays(`${t.deleteAccountDoneBodyChannel} ${t.deleteAccountDonePurge}`),
              doneOther: withDays(`${t.deleteAccountDoneBodyOther} ${t.deleteAccountDonePurge}`),
              doneButton: t.deleteAccountDoneButton,
            })};
            var REAUTH_URL = ${scriptJson(reauthPageHref)};
            var DONE_RETURN = ${scriptJson(returnPath)};

            var openBtn = document.getElementById('deleteAccountBtn');
            var dlg = document.getElementById('deleteAccountDialog');
            var form = document.getElementById('deleteAccountForm');
            var input = document.getElementById('deleteConfirmInput');
            var submitBtn = document.getElementById('deleteDialogSubmit');
            var cancelBtn = document.getElementById('deleteDialogCancel');
            var dialogStatus = document.getElementById('deleteDialogStatus');
            var busy = false;
            var finished = false;
            var waiting = false;
            var confirmLabel = CONFIRM_LABEL;
            var acceptLeftover = null;
            var passCount = 0;
            var sent = STARTED_BEFORE;

            function setStatus(msg, tone) {
                dialogStatus.textContent = msg || '';
                if (msg && tone) dialogStatus.setAttribute('data-tone', tone);
                else dialogStatus.removeAttribute('data-tone');
            }

            /* Case, spaces around it, Arabic marks, tatweel and direction marks do not matter */
            function typed() {
                return CONFIRM_WORDS.indexOf(input.value.replace(/[\\u0640\\u064B-\\u065F\\u0670\\u061C\\u200B-\\u200F\\u202A-\\u202E\\u2066-\\u2069]/g, '').trim().toLowerCase()) !== -1;
            }

            function syncSubmit() {
                submitBtn.disabled = busy || waiting || !typed();
            }

            function setBusy(on, label) {
                busy = on;
                input.disabled = on;
                cancelBtn.disabled = on;
                if (on) {
                    submitBtn.setAttribute('data-busy', 'true');
                    submitBtn.disabled = true;
                    submitBtn.textContent = label || DELETING_LABEL;
                } else {
                    submitBtn.removeAttribute('data-busy');
                    submitBtn.textContent = confirmLabel;
                    syncSubmit();
                }
            }

            function stopWith(msg) {
                setBusy(false);
                setStatus(msg, 'error');
            }

            /* It is done and this page says so, until the person leaves (Done, Esc) */
            function showDone(data) {
                busy = false;
                finished = true;
                document.getElementById('deleteDialogTitle').textContent = T.doneTitle;
                ['deleteDialogBody', 'deleteConfirmLabel', 'deleteConfirmInput', 'deleteDialogSubmit'].forEach(function (id) {
                    document.getElementById(id).style.display = 'none';
                });
                setStatus(!data.erased ? T.doneAccount : data.leftover === 'channel' ? T.doneChannel : data.leftover === 'other' ? T.doneOther : T.done);
                cancelBtn.textContent = T.doneButton;
                cancelBtn.disabled = false;
                cancelBtn.focus();
            }

            /* On the way to another page: Cancel works in case that takes long */
            function moveOn(go) {
                waiting = true;
                setBusy(false);
                go();
            }

            function leave() {
                window.location.href = '/logout?return=' + encodeURIComponent(DONE_RETURN);
            }

            /* Closed after something may have been removed: the page behind must say so */
            function closeDialog() {
                if (finished) return leave();
                dlg.close('cancel');
                if (sent && !STARTED_BEFORE) window.location.reload();
                else openBtn.focus();
            }

            openBtn.addEventListener('click', function () {
                if (finished) return leave();
                if (typeof dlg.showModal !== 'function' || dlg.open) return;
                input.value = '';
                confirmLabel = CONFIRM_LABEL;
                acceptLeftover = null;
                setStatus('');
                setBusy(false);
                dlg.showModal();
                cancelBtn.focus();
            });

            cancelBtn.addEventListener('click', function () {
                if (!busy) closeDialog();
            });

            /* Esc: not while a request is out */
            dlg.addEventListener('cancel', function (ev) {
                ev.preventDefault();
                if (!busy) closeDialog();
            });

            /* A second Esc closes a dialog whatever its cancel event answers */
            dlg.addEventListener('close', function () {
                if (busy) dlg.showModal();
                else if (finished) leave();
            });

            dlg.addEventListener('click', function (ev) {
                if (ev.target === dlg && !busy) closeDialog();
            });

            input.addEventListener('input', syncSubmit);

            function pause(seconds, msg) {
                waiting = true;
                stopWith(msg);
                setTimeout(function () {
                    waiting = false;
                    syncSubmit();
                }, seconds * 1000);
            }

            function runPass() {
                passCount += 1;
                setBusy(true, passCount > 1 ? DELETING_PASS.replace('{n}', aunNum(passCount)) : DELETING_LABEL);

                /* A request that never answers must not keep the person here */
                var gaveUp = false;
                var timer = setTimeout(function () {
                    gaveUp = true;
                    sent = true;
                    stopWith(T.unknown);
                }, REQUEST_TIMEOUT_MS);

                fetch('/api/account', {
                    method: 'DELETE',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(acceptLeftover ? { confirm: 'DELETE', userId: EXPECTED_USER_ID, acceptLeftover: acceptLeftover } : { confirm: 'DELETE', userId: EXPECTED_USER_ID }),
                }).then(function (res) {
                    return res.json().then(function (data) {
                        clearTimeout(timer);
                        if (!gaveUp) handle(res, data || {});
                    });
                }).catch(function () {
                    clearTimeout(timer);
                    if (gaveUp) return;
                    /* No answer, or not one of ours: it may have worked */
                    sent = true;
                    stopWith(T.unknown);
                });
            }

            function handle(res, data) {
                if (res.ok && data.deleted === true) {
                    if (data.confirmed !== false) {
                        leave();
                        /* Still here: nobody stays behind a dialog that does not move on */
                        setTimeout(function () { showDone(data); }, STILL_HERE_MS);
                    } else {
                        showDone(data);
                    }
                    return;
                }
                if (res.ok && data.complete === false) {
                    sent = true;
                    if (data.leftover) {
                        acceptLeftover = data.leftover;
                        confirmLabel = T.anyway;
                        stopWith(data.leftover === 'channel' ? T.leftChannel : T.leftOther);
                        return;
                    }
                    setStatus(data.restarted ? T.restarted : T.keepOpen);
                    if (passCount >= MAX_PASSES) stopWith(T.more);
                    else runPass();
                    return;
                }
                if (data.started) sent = true;
                if (data.error === 'account_mismatch') {
                    waiting = true;
                    stopWith(T.mismatch);
                    setTimeout(function () { window.location.reload(); }, 1500);
                    return;
                }
                if (data.error === 'last_super_admin' && !data.started) {
                    stopWith(T.lastSuperAdmin);
                    return;
                }
                /* The page says how far it got, also for someone signed out meanwhile */
                if (data.error === 'content_erased_reauth_required' || data.error === 'insufficient_user_authentication' || data.error === 'not_authenticated') {
                    moveOn(function () { window.location.href = REAUTH_URL; });
                    return;
                }
                if (data.error === 'feature_off') {
                    moveOn(function () { window.location.reload(); });
                    return;
                }
                if (data.retryAfter) {
                    pause(data.retryAfter, !data.started ? T.busyNothing : data.retryAfter > 600 ? T.pausedLater : T.paused);
                    return;
                }
                if (data.contentErased) stopWith(T.erased);
                else if (typeof data.error !== 'string') throw new Error('unknown answer');
                else stopWith(data.started ? T.started : T.nothing);
            }

            form.addEventListener('submit', function (ev) {
                ev.preventDefault();
                if (busy || waiting || finished || !typed()) return;
                passCount = 0;
                setStatus(T.keepOpen);
                runPass();
            });
        })();`;
}

/**
 * Public web account deletion page (/delete-account, AlUmmahNowAuth#532). Signed out it names the apps, says what
 * is deleted and asks to sign in (Google Play's Data safety link); signed in, an accessible <dialog> confirms and
 * the script repeats DELETE /api/account, one bounded step at a time, until the account is gone.
 */
export function renderDeleteAccountPage(o: DeleteAccountPageOptions): string {
  const theme = o.theme ?? { id: builtinDefaultTheme(), css: compileBuiltin(builtinDefaultTheme(), o.authServerUrl)!.tokensCss };
  const t = MESSAGES[o.locale];
  const e = escapeHtml;
  const other: Locale = o.locale === "ar" ? "en" : "ar";
  const here = new URL(sameSitePath(o.path ?? "/delete-account"), "https://profile.invalid");
  here.searchParams.delete("error");
  const returnPath = deletePagePath(o.locale);
  const signInForDeleteHref = `/login?return=${encodeURIComponent(returnPath)}&prompt=login`;
  const profileHref = o.locale === "ar" ? "/?lang=ar" : "/";
  const withDays = (text: string) => withPurgeDays(text, o.locale);
  const doneText = (p: DoneProof) =>
    !p.erased
      ? t.deleteAccountDoneBodyAccount
      : p.leftover === "channel"
        ? t.deleteAccountDoneBodyChannel
        : p.leftover === "other"
          ? t.deleteAccountDoneBodyOther
          : t.deleteAccountDoneBody;
  const done = o.user ? null : (o.done ?? null);
  const stage = done ? null : (o.stage ?? null);
  // The button can only finish for someone signed in, recently enough
  const mustSignIn = !o.user || Boolean(o.reauth) || Boolean(o.wrongAccount);
  const noticeText = o.unavailable
    ? t.deleteAccountUnavailable
    : o.wrongAccount
    ? t.deleteAccountWrongAccount
    : stage === "content_erased"
      ? mustSignIn
        ? t.deleteAccountContentErasedReauth
        : t.deleteAccountContentErasedNotice
      : stage === "started"
        ? mustSignIn
          ? t.deleteAccountInProgressReauth
          : t.deleteAccountInProgressNotice
        : o.reauth
          ? t.deleteAccountReauthNotice
          : null;

  const header = pageHeaderHtml({
    lang: o.locale,
    brandHref: profileHref,
    app: APP_NAMES.account[o.locale],
    environment: o.environment,
    langHref: langHref(here, other),
    signInHref: o.user ? undefined : signInForDeleteHref,
  });

  const dialogBody = o.user ? t.deleteAccountDialogBody.replace("{email}", () => o.user!.email) : "";
  const confirmLabel = t.deleteAccountConfirmLabel.replace("{word}", t.deleteAccountConfirmWord);
  const signInLabel = stage || o.wrongAccount ? t.deleteAccountContinueButton : t.deleteAccountSignInButton;
  const whatItems = [
    t.deleteAccountWhatAuth,
    t.deleteAccountWhatVideos,
    t.deleteAccountWhatChannels,
    t.deleteAccountWhatAnon,
    t.deleteAccountWhatFiles,
    withDays(t.deleteAccountWhatRetention),
  ];

  return `<!DOCTYPE html>
<html lang="${o.locale}" dir="${dirFor(o.locale)}" data-theme="${e(theme.id)}">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>${e(t.deleteAccountPageTitle)}</title>
    ${iconLinks(o.environment, { manifest: true, themeColor: PROFILE_THEME_COLOR })}
    <style>${theme.css}${NAV_CSS}${STYLES}${PAGE_HEADER_CSS}</style>
    ${o.street && streetOn(theme.css) ? streetHeadTags() : ''}
    <script>${PAGE_MODE_SCRIPT}</script>
</head>
<body>
    ${header}

    <main class="container" data-testid="delete-account-page">
        <div class="delete-stack">
            <div class="hero" style="margin-bottom: 0.5rem;">
                <h1>${e(done ? t.deleteAccountDoneTitle : t.deleteAccountHeroTitle)}</h1>
                ${done ? "" : `<p>${e(t.deleteAccountHeroBody)}</p>`}
            </div>

            ${done ? `
            <section class="profile-card" role="status" data-testid="delete-account-done">
                <p class="delete-note">${e(doneText(done))}</p>
                <p class="delete-note" style="margin-bottom: 0;">${e(withDays(t.deleteAccountDonePurge))}</p>
            </section>` : `
            ${noticeText ? `
            <div class="error-message" role="status" data-testid="${o.unavailable ? "delete-account-unavailable" : o.wrongAccount ? "delete-account-wrong-account" : o.reauth ? "delete-account-reauth" : "delete-account-progress-notice"}">
                ${e(noticeText)}
            </div>` : ""}
            ${o.unavailable ? "" : `<section class="profile-card" data-testid="delete-account-actions">
                ${o.user ? `
                <div class="profile-field">
                    <label>${e(t.deleteAccountSignedInAs)}</label>
                    <div class="value" data-testid="delete-account-email"><bdi dir="ltr">${e(o.user.email)}</bdi></div>
                </div>
                <div class="card-actions">
                    <a class="btn btn-secondary" href="${e(profileHref)}">${e(t.deleteAccountBackToProfile)}</a>
                    ${mustSignIn
                      ? `<a class="btn btn-primary" href="${e(signInForDeleteHref)}" data-testid="delete-account-reauth-signin">${e(signInLabel)}</a>`
                      : `<button type="button" class="btn btn-danger" id="deleteAccountBtn" data-testid="delete-account-open-dialog">${e(stage ? t.deleteAccountFinishButton : t.deleteAccountStartButton)}</button>`}
                </div>` : `
                ${noticeText ? "" : `<p class="delete-note">${e(t.deleteAccountSignedOutNote)}</p>`}
                <div class="card-actions"${noticeText ? ' style="margin-top: 0;"' : ""}>
                    <a class="btn btn-primary" href="${e(signInForDeleteHref)}" data-testid="delete-account-signin">${e(signInLabel)}</a>
                </div>`}
            </section>`}
            <section class="profile-card" aria-labelledby="deleteWhatHeading">
                <h2 id="deleteWhatHeading">${e(t.deleteAccountWhatHeading)}</h2>
                <ul class="delete-list" style="margin-bottom: 0;">
                    ${whatItems.map((item) => `<li>${e(item)}</li>`).join("\n                    ")}
                </ul>
            </section>`}
        </div>
    </main>

    <footer class="footer">
        <p>${e(t.footer.replace("{year}", formatNumber(new Date().getUTCFullYear(), o.locale, { useGrouping: false })))}</p>
    </footer>

    ${o.user && !mustSignIn && !o.unavailable ? `
    <dialog class="confirm-dialog" id="deleteAccountDialog" role="alertdialog" aria-labelledby="deleteDialogTitle" aria-describedby="deleteDialogBody" data-testid="delete-account-dialog">
        <form method="dialog" id="deleteAccountForm">
            <h2 id="deleteDialogTitle">${e(t.deleteAccountDialogTitle)}</h2>
            <p id="deleteDialogBody">${e(dialogBody)}</p>
            <label class="delete-confirm-label" id="deleteConfirmLabel" for="deleteConfirmInput">${e(confirmLabel)}</label>
            <input class="delete-confirm-input" id="deleteConfirmInput" data-testid="delete-account-confirm-input" type="text" autocomplete="off" spellcheck="false" />
            <p class="delete-status" id="deleteDialogStatus" role="alert"></p>
            <div class="confirm-actions">
                <button type="button" class="btn btn-secondary" id="deleteDialogCancel">${e(t.confirmCancel)}</button>
                <button type="submit" class="btn btn-danger" id="deleteDialogSubmit" data-testid="delete-account-confirm-submit" disabled>${e(t.deleteAccountConfirmAction)}</button>
            </div>
        </form>
    </dialog>
    <script>
${deleteAccountScript({ locale: o.locale, userId: o.user.id, startedBefore: stage !== null })}
    </script>` : ""}
</body>
</html>`;
}
