import { Link, useLocation, useRouteLoaderData, useSearchParams } from "react-router";
import { useAdminTime } from "./admin-time";
import {
  LayoutDashboard,
  Users,
  Mail,
  Shield,
  AppWindow,
  Monitor,
  FileText,
  Flag,
  Palette,
  Trash2,
  KeyRound,
  FileKey,
  NotebookText,
  Send,
} from "lucide-react";
import { AccountSwitcher } from "@al-ummah-now/ui";
import { otherApps } from "../lib/app-links";
import { config } from "../lib/config";
import { langOf } from "../lib/deletion-copy";
import { langSwitchHref, shellCopy, withLang, type NavKey } from "../lib/shell-copy";
import { adminCopy } from "../lib/admin-copy";
import { Brand, EnvBadge, LangButton, LangRow, MenuButton } from "./site-header";
import { ConfirmDialog } from "./confirm-dialog";
import { ThemeRow, ThemeToggle } from "./theme-toggle";
import { releaseNotesCopy } from "../lib/release-notes-copy";
import { cn } from "../lib/utils";
import { useEffect, useState } from "react";

interface NavItem {
  key: NavKey;
  href: string;
  icon: React.ReactNode;
}

/** A row of the drawer for a control that left the bar (larger text): looks like its links. */
const moreRow = "shell-link flex min-h-10 w-full items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium text-start [&_svg]:size-5 [&_svg]:shrink-0";

const navItems: NavItem[] = [
  { key: "dashboard", href: "/", icon: <LayoutDashboard className="h-5 w-5" /> },
  { key: "users", href: "/users", icon: <Users className="h-5 w-5" /> },
  { key: "invites", href: "/invites", icon: <Mail className="h-5 w-5" /> },
  { key: "roles", href: "/roles", icon: <Shield className="h-5 w-5" /> },
  { key: "sessions", href: "/sessions", icon: <Monitor className="h-5 w-5" /> },
  { key: "clients", href: "/clients", icon: <AppWindow className="h-5 w-5" /> },
  { key: "audit", href: "/audit", icon: <FileText className="h-5 w-5" /> },
  { key: "moderation", href: "/moderation", icon: <Flag className="h-5 w-5" /> },
  { key: "themes", href: "/themes", icon: <Palette className="h-5 w-5" /> },
  { key: "deleted", href: "/deleted", icon: <Trash2 className="h-5 w-5" /> },
  { key: "releaseNotes", href: "/release-notes", icon: <NotebookText className="h-5 w-5" /> },
  { key: "security", href: "/security", icon: <KeyRound className="h-5 w-5" /> },
  { key: "signingKeys", href: "/signing-keys", icon: <FileKey className="h-5 w-5" /> },
  { key: "accountEvents", href: "/account-events", icon: <Send className="h-5 w-5" /> },
];

interface AdminLayoutProps {
  children: React.ReactNode;
  user?: { id: string; email: string } | null;
  authServerUrl?: string;
  /** epoch s: staff grace end while this admin has no passkey sign-in (AUTH-PASSKEYS) */
  passkeyGraceUntil?: number;
}

export function AdminLayout({ children, user, authServerUrl, passkeyGraceUntil }: AdminLayoutProps) {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const lang = langOf(searchParams);
  const t = shellCopy(lang);
  const sec = adminCopy(lang).security;
  const stamp = useAdminTime(lang);
  const menu = adminCopy(lang).accountMenu;
  const root = useRouteLoaderData<{ environment?: string; accountEvents?: boolean }>("root");
  const environment = root?.environment;
  // Off by default (#507): no link while the Auth server sends no account events
  const items = navItems.filter((item) => item.key !== "accountEvents" || root?.accountEvents);
  // Use lazy initializer to load from localStorage - avoids effect-based setState
  const [collapsed, setCollapsed] = useState(() => {
    if (typeof window !== "undefined") {
      const stored = localStorage.getItem("sidebar-collapsed");
      return stored === "true";
    }
    return false;
  });
  const [mobileOpen, setMobileOpen] = useState(false);
  const [unreadReleases, setUnreadReleases] = useState(false);
  const [reload, setReload] = useState<{ title: string; description: string; cancel: string; reload: () => void } | null>(null);
  useEffect(() => {
    const listener = (event: Event) => {
      event.preventDefault();
      setReload((event as CustomEvent<NonNullable<typeof reload>>).detail);
    };
    window.addEventListener("aun:confirm-reload", listener);
    return () => window.removeEventListener("aun:confirm-reload", listener);
  }, []);
  const releasePage = location.pathname === "/release-notes";
  const adminId = user?.id;
  useEffect(() => {
    if (!adminId || releasePage) return;
    const controller = new AbortController();
    const poll = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/release-notes/unread", { signal: controller.signal });
        if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return;
        const { unread } = await response.json() as { unread: boolean };
        if (!controller.signal.aborted) setUnreadReleases(unread);
      } catch {
        // The badge refreshes on the next visible poll.
      }
    };
    void poll();
    const timer = window.setInterval(poll, 5 * 60_000);
    window.addEventListener("focus", poll);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", poll);
    };
  }, [adminId, releasePage]);

  // Persist collapsed state to localStorage
  const toggleCollapsed = () => {
    const newValue = !collapsed;
    setCollapsed(newValue);
    localStorage.setItem("sidebar-collapsed", String(newValue));
  };

  // Close mobile menu when navigating - called on link clicks
  const closeMobileMenu = () => setMobileOpen(false);

  const isActive = (href: string) => {
    if (href === "/") {
      return location.pathname === "/";
    }
    return location.pathname.startsWith(href);
  };

  return (
    <div data-shell="page" className="min-h-screen bg-[var(--color-background)]">
      {reload && <ConfirmDialog open title={reload.title} description={reload.description}
        confirmLabel={reload.title} cancelLabel={reload.cancel} danger={false}
        lang={lang} dir={lang === "ar" ? "rtl" : "ltr"}
        onConfirm={reload.reload} onCancel={() => setReload(null)} />}
      {/* The shared header (AlUmmahNow docs/design/NAV.md "Header"): drawer toggle, brand, QA/stage
          badge, then language, light/dark and the account menu (no links to other sites: they are
          in the account menu's apps). Dark in every
          theme and mode; its band, edge and control font are the contract's for <html data-theme> */}
      <header data-shell="header" data-testid="aun-header" className="aun-header aun-header-more shell-header" style={{ zIndex: 50 }}>
        {/* The drawer toggle (the videos site's: lucide menu in every state). Phones and tablets:
            open the drawer. Desktop: collapse the rail */}
        <span className="contents lg:hidden">
          <MenuButton
            label={mobileOpen ? t.closeMenu : t.openMenu}
            onClick={() => setMobileOpen(!mobileOpen)}
            expanded={mobileOpen}
            controls="admin-rail"
          />
        </span>
        <span className="hidden lg:contents">
          <MenuButton label={collapsed ? t.expand : t.collapse} onClick={toggleCollapsed} pressed={collapsed} />
        </span>
        <Brand lang={lang} href={withLang("/", lang)} app={t.app} />
        <EnvBadge environment={environment} lang={lang} />
        <div className="aun-header-tools">
          <LangButton lang={lang} href={langSwitchHref(location.pathname, location.search, lang)} />
          <ThemeToggle lang={lang} />
          {user && authServerUrl && (
            <AccountSwitcher
              authServerUrl={authServerUrl}
              currentUser={user}
              apps={otherApps(authServerUrl, lang)}
              clientId={config.oauth.clientId}
              labels={menu}
            />
          )}
        </div>
      </header>

      {/* Mobile overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-30 bg-black/50 lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Side rail (the drawer on phones) */}
      <aside
        id="admin-rail"
        data-shell="sidebar"
        className={cn(
          // below the header: 56px on phones, 64px from 640px (NAV.md "Header")
          "shell-rail fixed start-0 top-14 sm:top-16 bottom-0 z-40 transition-all duration-300",
          // Desktop: show based on collapsed state
          "hidden lg:block",
          collapsed ? "lg:w-16" : "lg:w-56",
          // Mobile: slide in/out; with larger text 14rem can be wider than the phone
          mobileOpen && "block w-56 max-w-full"
        )}
      >
        <div className="flex flex-col h-full">
          {/* Larger text on a phone (NAV.md "Larger text"): the controls that left the bar lead the drawer */}
          <div className="aun-more-menu shrink-0 border-b border-[var(--color-border)] p-3 space-y-1" data-testid="header-more">
            <ThemeRow lang={lang} className={moreRow} />
            <LangRow lang={lang} href={langSwitchHref(location.pathname, location.search, lang)} className={moreRow} />
          </div>
          {/* Navigation Items */}
          <nav aria-label={t.navLabel} className="flex-1 p-3 space-y-1 overflow-y-auto">
            {items.map((item) => (
              <Link
                key={item.href}
                to={withLang(item.href, lang)}
                onClick={closeMobileMenu}
                aria-current={isActive(item.href) ? "page" : undefined}
                className="shell-link flex items-center gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors"
                title={item.key === "releaseNotes" ? releaseNotesCopy(lang).help : collapsed ? t.nav[item.key] : undefined}
                aria-label={collapsed ? t.nav[item.key] : undefined}
              >
                {item.icon}
                {(!collapsed || mobileOpen) && <span>{t.nav[item.key]}</span>}
                {item.key === "releaseNotes" && unreadReleases && !releasePage && (
                  <span className="rounded-full bg-primary px-2 py-0.5 text-xs text-primary-foreground">
                    {collapsed && !mobileOpen ? <span className="sr-only">{releaseNotesCopy(lang).whatsNew}</span> : releaseNotesCopy(lang).whatsNew}
                  </span>
                )}
              </Link>
            ))}
          </nav>

        </div>
      </aside>

      {/* Main Content */}
      <main
        className={cn(
          // the header is sticky above it (NAV.md "Header")
          "transition-all duration-300",
          // Desktop: adjust padding based on collapsed state
          collapsed ? "lg:ps-16" : "lg:ps-56",
          // Mobile: no side padding
          "ps-0"
        )}
      >
        {/* Every page is written in both languages: its content follows ?lang= (the shell sets lang/dir on <html>) */}
        <div className="p-4 md:p-6">
          {passkeyGraceUntil ? (
            <div role="status" data-testid="passkey-grace-banner" className="mb-4 rounded-lg border border-[var(--color-border)] bg-[var(--color-muted)] p-3 text-sm text-[var(--color-foreground)]">
              {sec.graceBanner(stamp(passkeyGraceUntil * 1000, true))}{" "}
              <Link className="font-semibold underline" to={withLang("/passkey-needed?mode=grace", lang)}>{sec.addPasskey}</Link>
            </div>
          ) : null}
          {children}
        </div>
      </main>
    </div>
  );
}
