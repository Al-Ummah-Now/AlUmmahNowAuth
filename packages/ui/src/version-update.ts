/** Kept in sync with the videos apps' version update bar. */
export const BUILD_VERSION_PATH = "/api/build-version";
const scriptPath = "/aun-version-update.js";
const stylePath = "/aun-version-update.css";

const copy = {
  en: {
    ready: "A new version of {app} is ready.",
    auth: "Sign-in", profile: "Profile", admin: "Accounts admin",
    reload: "Reload", whatsNew: "What's new", later: "Later", cancel: "Cancel",
    discard: "Reloading will discard your unsaved changes.",
  },
  ar: {
    ready: "إصدار جديد من {app} جاهز.",
    auth: "تسجيل الدخول", profile: "الملف الشخصي", admin: "إدارة الحسابات",
    reload: "أعِد التحميل", whatsNew: "ما الجديد", later: "لاحقًا", cancel: "ألغِ",
    discard: "ستفقد تغييراتك غير المحفوظة عند إعادة التحميل.",
  },
};

const css = `
[data-aun-version-bar] {
  /* Fawanees primary and on-primary, shared across all hosts. */
  --aun-reload-primary: #f4ae3a; --aun-reload-on-primary: #000;
  --aun-reload-surface: var(--fanous-color-surface-raised, var(--color-card, Canvas));
  --aun-reload-border: var(--fanous-color-outline, var(--color-border, GrayText));
  box-sizing: border-box; margin: 0; position: fixed; z-index: 60;
  inset-block-end: 16px; inset-inline-end: 16px;
  inline-size: min(420px, calc(100% - 32px));
  display: flex; flex-direction: column; gap: 12px; padding: 16px;
  border: 1px solid var(--aun-reload-border); border-radius: 12px;
  background: var(--aun-reload-surface); box-shadow: 0 8px 24px rgb(0 0 0 / 15%);
  color: var(--fanous-color-text-primary, var(--color-foreground, CanvasText));
  font: 500 14px/20px system-ui, sans-serif;
  animation: aun-reload-enter 150ms ease-out both;
}
[data-aun-version-bar] > span { display: flex; align-items: flex-start; gap: 10px; }
[data-aun-version-bar] svg { flex: none; color: var(--aun-reload-primary); }
[data-aun-version-bar] > div { display: flex; flex-wrap: wrap; gap: 6px; }
[data-aun-version-bar] button, [data-aun-version-bar] a, [data-aun-reload-confirm] button {
  box-sizing: border-box; border: 1px solid transparent; border-radius: 6px; padding: 7px 11px;
  font: inherit; font-weight: 600; color: inherit; background: transparent; text-decoration: none; cursor: pointer;
}
[data-aun-version-bar] a { border-color: var(--aun-reload-border); }
[data-aun-version-bar] :focus-visible, [data-aun-reload-confirm] :focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
[data-aun-version-bar] button:first-child, [data-aun-reload-confirm] button[value="reload"] {
  background: #f4ae3a; color: #000;
}
@keyframes aun-reload-enter {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: translateY(0); }
}
@media (prefers-reduced-motion: reduce) { [data-aun-version-bar] { animation: none; } }
@media (max-width: 639px) {
  [data-aun-version-bar] {
    inset-inline: 12px; inline-size: auto;
    inset-block-end: calc(12px + env(safe-area-inset-bottom) + var(--aun-bottom-nav-height, 0px));
  }
}
[data-aun-version-bar][data-obstructed] { visibility: hidden; }
[data-aun-version-bar][hidden] { display: none; }
[data-aun-reload-confirm] {
  max-width: min(26rem, calc(100% - 2rem)); border: 1px solid var(--color-border, GrayText);
  border-radius: .75rem; padding: 1.25rem; background: var(--color-background, Canvas);
  color: var(--color-foreground, CanvasText);
}
[data-aun-reload-confirm]::backdrop { background: #0008; }
[data-aun-reload-confirm] form { display: flex; justify-content: end; flex-wrap: wrap; gap: .5rem; }
`;

const script = `(() => {
  const source = document.currentScript;
  const loaded = source.dataset.version;
  const field = source.dataset.field;
  const app = source.dataset.app;
  source.remove();
  const path = ${JSON.stringify(BUILD_VERSION_PATH)};
  const style = ${JSON.stringify(stylePath)};
  const copy = ${JSON.stringify(copy)};
` + String.raw`
  const checkEvery = 5 * 60_000;
  const snoozeFor = 30 * 60_000;
  let deployed, snooze, expiry, checking, submitting;
  let baseline = new WeakMap();
  const locale = () => document.documentElement.lang === "ar" ? "ar" : "en";
  const formFields = 'form input:not([type=hidden]):not([type=submit]):not([type=button]), form textarea, form select, [contenteditable="true"]';
  const fields = () => Array.from(document.querySelectorAll(formFields));
  const value = (field) => field instanceof HTMLInputElement && /^(checkbox|radio)$/.test(field.type)
    ? field.checked : field.value ?? field.textContent;
  const typed = (field) => !field.disabled && field.getClientRects().length > 0 && (
    field instanceof HTMLInputElement && /^(checkbox|radio)$/.test(field.type)
      ? field.checked !== field.defaultChecked
      : field instanceof HTMLSelectElement ? false : !!String(value(field) ?? "").trim()
  );
  const signInBusy = () => app === "auth" && (submitting ||
    fields().some((field) => typed(field) ||
      (field.getClientRects().length > 0 &&
        (field.matches('[autocomplete="one-time-code"], input[name="code"], input[type="password"]') ||
          field === document.activeElement))));
  function localConfirm(t, reload) {
    if (typeof window.askToConfirm === "function") {
      window.askToConfirm(t.reload, t.discard, t.reload, reload);
      return;
    }
    const request = new CustomEvent("aun:confirm-reload", {
      cancelable: true, detail: { title: t.reload, description: t.discard, cancel: t.cancel, reload }
    });
    if (!window.dispatchEvent(request)) return;
    const dialog = document.createElement("dialog");
    dialog.dataset.aunReloadConfirm = "";
    dialog.setAttribute("aria-labelledby", "aun-reload-confirm-title");
    const title = document.createElement("h2");
    title.id = "aun-reload-confirm-title";
    title.textContent = t.reload;
    const message = document.createElement("p");
    message.textContent = t.discard;
    const form = document.createElement("form");
    form.method = "dialog";
    const cancel = button(t.cancel);
    cancel.type = "submit";
    cancel.value = "cancel";
    cancel.autofocus = true;
    const accept = button(t.reload);
    accept.type = "submit";
    accept.value = "reload";
    form.append(cancel, accept);
    dialog.append(title, message, form);
    dialog.addEventListener("close", () => {
      const confirmed = dialog.returnValue === "reload";
      dialog.remove();
      if (confirmed) reload();
      else bar.querySelector("button")?.focus();
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  function button(text, action) {
    const result = document.createElement("button");
    result.type = "button";
    result.textContent = text;
    if (action) result.addEventListener("click", action);
    return result;
  }
  const bar = document.createElement("aside");
  bar.dataset.aunVersionBar = "";
  bar.setAttribute("role", "status");
  bar.setAttribute("aria-live", "polite");
  bar.hidden = true;
  let shownKey;
  const phone = window.matchMedia("(max-width: 639px)");
  function avoidPrimaryAction() {
    const card = bar.getBoundingClientRect();
    const obstructed = phone.matches && !bar.hidden && !bar.contains(document.activeElement) &&
      Array.from(document.querySelectorAll('.ui-primary, .btn-primary, [data-action="send-code"], [data-action="add"], button[type="submit"]'))
        .some((button) => {
          if (bar.contains(button) || button.disabled || button.closest("dialog") || !button.getClientRects().length) return false;
          const action = button.getBoundingClientRect();
          return action.bottom > card.top && action.top < card.bottom &&
            action.right > card.left && action.left < card.right;
        });
    bar.toggleAttribute("data-obstructed", obstructed);
    bar.inert = obstructed;
  }

  function show() {
    const version = deployed && deployed !== loaded ? deployed : "";
    const visible = !!version && !(snooze?.version === version && Date.now() < snooze.until) && !signInBusy();
    if (bar.hidden === visible) bar.hidden = !visible;
    if (!visible) return;
    const lang = locale();
    const key = lang + ":" + version;
    if (key === shownKey) { avoidPrimaryAction(); return; }
    shownKey = key;
    const t = copy[lang];
    const text = document.createElement("span");
    const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    icon.setAttribute("viewBox", "0 0 24 24");
    icon.setAttribute("width", "20");
    icon.setAttribute("height", "20");
    icon.setAttribute("aria-hidden", "true");
    const arrow = document.createElementNS(icon.namespaceURI, "path");
    arrow.setAttribute("d", "M20 7v5h-5M4 17v-5h5M5.5 8a7 7 0 0 1 11.6-2.3L20 9M4 15l2.9 3.3A7 7 0 0 0 18.5 16");
    arrow.setAttribute("fill", "none");
    arrow.setAttribute("stroke", "currentColor");
    arrow.setAttribute("stroke-width", "2");
    arrow.setAttribute("stroke-linecap", "round");
    arrow.setAttribute("stroke-linejoin", "round");
    icon.append(arrow);
    text.append(icon, t.ready.replace("{app}", t[app]));
    const actions = document.createElement("div");
    actions.append(button(t.reload, () => {
      if (signInBusy()) { show(); return; }
      const reload = () => window.location.reload();
      const event = new Event("aun:reload-request", { cancelable: true });
      if (!window.dispatchEvent(event) || document.querySelector('[data-unsaved-changes="true"]') ||
          fields().some((field) => baseline.has(field) && baseline.get(field) !== value(field))) localConfirm(t, reload);
      else reload();
    }));
    if (app === "admin" && document.querySelector('[data-shell="page"]')) {
      const link = document.createElement("a");
      const href = new URL("/release-notes", location.origin);
      if (lang === "ar") href.searchParams.set("lang", "ar");
      if (/^v\d/.test(version)) {
        href.searchParams.set("release", version);
        href.hash = version;
      }
      link.href = href.pathname + href.search + href.hash;
      link.textContent = t.whatsNew;
      actions.append(link);
    }
    actions.append(button(t.later, () => {
      snooze = { version, until: Date.now() + snoozeFor };
      window.clearTimeout(expiry);
      expiry = window.setTimeout(show, snoozeFor);
      show();
    }));
    bar.replaceChildren(text, actions);
    avoidPrimaryAction();
  }
  async function check() {
    if (document.hidden || checking) return;
    checking = true;
    try {
      const response = await fetch(path, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (!response.ok) return;
      const build = await response.json();
      if (typeof build[field] === "string") { deployed = build[field]; show(); }
    } catch {
      // Retry on the next visible tick or focus.
    } finally {
      checking = false;
    }
  }
  function mount() {
    const stylesheet = document.createElement("link");
    stylesheet.rel = "stylesheet";
    stylesheet.href = style;
    document.head.append(stylesheet);
    document.body.prepend(bar);
    new ResizeObserver(avoidPrimaryAction).observe(bar);
    window.addEventListener("resize", avoidPrimaryAction);
    window.addEventListener("scroll", avoidPrimaryAction, { passive: true, capture: true });
    baseline = new WeakMap(fields().map((field) => [field, value(field)]));
    new MutationObserver((records) => {
      for (const record of records) for (const added of record.addedNodes) {
        if (!(added instanceof Element)) continue;
        for (const field of [added, ...added.querySelectorAll(formFields)]) {
          if (field.matches(formFields) && !baseline.has(field)) baseline.set(field, value(field));
        }
      }
      show();
    }).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ["lang", "hidden", "data-current-step", "data-state"] });
    show();
  }
  window.setInterval(check, checkEvery);
  window.addEventListener("focus", check);
  document.addEventListener("visibilitychange", check);
  window.addEventListener("error", (event) => {
    if (event.target instanceof HTMLScriptElement || event.target instanceof HTMLLinkElement ||
        event.target instanceof HTMLImageElement ||
        /ChunkLoadError|dynamically imported module|loading chunk/i.test(event.message ?? "")) void check();
  }, true);
  window.addEventListener("unhandledrejection", (event) => {
    if (/ChunkLoadError|dynamically imported module|loading chunk/i.test(String(event.reason))) void check();
  });
  for (const event of ["input", "change", "focusin", "focusout"]) document.addEventListener(event, () => queueMicrotask(show));
  document.addEventListener("submit", (event) => {
    if (app === "auth" && event.target !== bar) { submitting = true; show(); }
  }, true);
  window.addEventListener("pageshow", () => { submitting = false; show(); });
  if (document.readyState === "complete") mount();
  else window.addEventListener("load", mount, { once: true });
})();`;

type App = "auth" | "profile" | "admin";
type Version = { id?: string; tag?: string };

export function withVersionUpdate<H extends { fetch?: (...args: never[]) => Response | Promise<Response> }>(app: App, handler: H): H {
  const fetch = handler.fetch;
  if (!fetch) return handler;
  return { ...handler, async fetch(...args: never[]) {
    const request = args[0] as Request;
    const metadata = (args[1] as { CF_VERSION_METADATA?: Version } | undefined)?.CF_VERSION_METADATA;
    const { pathname } = new URL(request.url);
    const tag = metadata?.tag;
    const field = tag && /^v\d/.test(tag) ? "version" : "commit";
    const build = tag || metadata?.id;
    if (request.method === "GET") {
      if (pathname === BUILD_VERSION_PATH) return Response.json({ [field]: build ?? null }, { headers: { "Cache-Control": "no-store" } });
      if (pathname === scriptPath) return new Response(script, { headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" } });
      if (pathname === stylePath) return new Response(css, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-cache" } });
    }
    const response = await fetch.apply(handler, args);
    if (!build || !/^[\w.-]+$/.test(build) || request.method !== "GET" ||
        !/^text\/html\b/i.test(response.headers.get("Content-Type") ?? "") ||
        typeof HTMLRewriter === "undefined" || pathname.includes("/preview")) return response;
    return new HTMLRewriter().on("head", {
      element(element) {
        element.prepend(`<script defer src="${scriptPath}" data-app="${app}" data-field="${field}" data-version="${build}"></script>`, { html: true });
      },
    }).transform(response);
  } };
}
