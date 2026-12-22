/**
 * The profile worker's sign-in routing: no landing page, sign-in straight
 * through auth (silent when the browser is signed in), return path kept,
 * tokens refreshed, and silent re-auth when they lapse.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeKV, NOW_MS, NOW_S, fakeD1, jwt } from "./test-helpers";
import { registerTestTenant } from "../../../packages/tenancy/src/index.ts";
import { TEST_TENANT } from "../../../packages/tenancy/src/testing.ts";
import { LOGIN_COOKIE, PKCE_COOKIE } from "./sign-in";
import { validatePKCE } from "@al-ummah-now/openauth/pkce";
import { getSession, sessionId } from "./session-store";
import { STREET_CSS_PATH, STREET_JS_PATH, STREET_START_JS } from "../../../packages/ui/src/fanous-street/index.ts";

const client = { exchange: vi.fn(), verify: vi.fn(), refresh: vi.fn() };
const clearClientCache = vi.fn();
vi.mock("@al-ummah-now/openauth/client", () => ({ createClient: () => client, clearClientCache }));

const { default: worker } = await import("./index");

const APP = "https://profile.auth.qa.alummahnow.net";
const AUTH = "https://auth.qa.alummahnow.net";
const USER = { id: "u1", email: "a@example.com", roles: ["Member"] };

let kv: FakeKV;
let db: Awaited<ReturnType<typeof fakeD1>>;
const env = () => ({ AUTH_STORAGE: kv.asKV(), AUTH_DB: db, AUTH_SERVER_URL: AUTH, APP_URL: APP, APP_ENV: "qa" });
const stored = (token: string) => getSession({ db, kv: kv.asKV() }, token, NOW_MS);

async function get(path: string, cookie = "") {
  const req = new Request(new URL(path, APP), { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" });
  return worker.fetch(req, env() as never, {} as ExecutionContext);
}

/** Set-Cookie values (Node's Headers has getSetCookie; the Workers types lack it). */
function setCookies(res: Response): string[] {
  return (res.headers as unknown as { getSetCookie(): string[] }).getSetCookie();
}

function cookiePair(res: Response, name: string): string | null {
  const c = setCookies(res).find((v) => v.startsWith(`${name}=`));
  return c ? c.split(";")[0] : null;
}

async function seedSession(access: string, refresh = "r0", token = "sid-1") {
  await db
    .prepare(
      `INSERT INTO app_sessions (id, app, user_json, access_token, refresh_token, expires_at, created_at, updated_at)
       VALUES (?1, 'profile', ?2, ?3, ?4, ?5, ?6, ?6)`,
    )
    .bind(await sessionId(token), JSON.stringify(USER), access, refresh, NOW_MS + 86400_000, NOW_MS)
    .run();
  return `profile_session=${token}`;
}

describe("profile sign-in routing", () => {
  beforeEach(async () => {
    // Only the clock: the D1 stand-in yields with real timers
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_MS);
    kv = new FakeKV();
    db = await fakeD1();
    client.exchange.mockReset();
    client.verify.mockReset();
    client.refresh.mockReset();
  });

  it("serves the lantern street's files without a session (same origin as the page)", async () => {
    const js = await get(STREET_JS_PATH);
    expect(js.status).toBe(200);
    expect(js.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(await js.text()).toBe(STREET_START_JS);
    expect((await get(STREET_CSS_PATH)).headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  });

  it("no session -> 302 into /login (no landing page), keeping the path", async () => {
    const res = await get("/?lang=ar");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?return=%2F%3Flang%3Dar");
  });

  it("/login -> auth /authorize with NO prompt, state bound to the return path", async () => {
    const res = await get("/login?return=%2F%3Flang%3Dar");
    expect(res.status).toBe(302);
    const url = new URL(res.headers.get("location")!);
    expect(url.origin + url.pathname).toBe(`${AUTH}/authorize`);
    expect(url.searchParams.get("prompt")).toBeNull();
    expect(url.searchParams.get("redirect_uri")).toBe(`${APP}/callback`);
    const state = url.searchParams.get("state")!;
    expect(cookiePair(res, LOGIN_COOKIE)).toBe(`${LOGIN_COOKIE}=${state}.${encodeURIComponent("/?lang=ar")}`);
    // The sign-in pages follow the Arabic the profile link asked for
    expect(url.searchParams.get("lang")).toBe("ar");
  });

  it("/login sends a PKCE S256 challenge; the callback exchanges with its verifier", async () => {
    const login = await get("/login");
    const url = new URL(login.headers.get("location")!);
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    const challenge = url.searchParams.get("code_challenge")!;
    const state = url.searchParams.get("state")!;
    const pkce = cookiePair(login, PKCE_COOKIE)!;
    const verifier = pkce.split("=")[1].split(".")[1];
    expect(pkce.startsWith(`${PKCE_COOKIE}=${state}.`)).toBe(true);
    expect(await validatePKCE(verifier, challenge, "S256")).toBe(true);

    client.exchange.mockResolvedValue({ err: false, tokens: { access: jwt(NOW_S + 900), refresh: "r0" } });
    client.verify.mockResolvedValue({ subject: { type: "user", properties: USER } });
    const res = await get(`/callback?code=c1&state=${state}`, `${cookiePair(login, LOGIN_COOKIE)}; ${pkce}`);
    expect(res.status).toBe(302);
    expect(client.exchange).toHaveBeenCalledWith("c1", `${APP}/callback`, verifier);
    expect(setCookies(res).some((c) => c.startsWith(`${PKCE_COOKIE}=;`))).toBe(true);
  });

  it("a PKCE cookie for another state is never used", async () => {
    const login = await get("/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    client.exchange.mockResolvedValue({ err: false, tokens: { access: jwt(NOW_S + 900), refresh: "r0" } });
    client.verify.mockResolvedValue({ subject: { type: "user", properties: USER } });
    await get(`/callback?code=c1&state=${state}`, `${cookiePair(login, LOGIN_COOKIE)}; ${PKCE_COOKIE}=other.v1`);
    expect(client.exchange).toHaveBeenCalledWith("c1", `${APP}/callback`, undefined);
  });

  it("/login without an Arabic return path sends no lang (sign-in defaults to English)", async () => {
    for (const ret of ["/", "/?lang=fr", "/?lang=constructor"]) {
      const url = new URL((await get(`/login?return=${encodeURIComponent(ret)}`)).headers.get("location")!);
      expect(url.searchParams.has("lang")).toBe(false);
    }
  });

  it("/login passes prompt=none and prompt=login, never anything else", async () => {
    const prompt = async (p: string) => new URL((await get(`/login?prompt=${p}`)).headers.get("location")!).searchParams.get("prompt");
    expect(await prompt("none")).toBe("none");
    expect(await prompt("login")).toBe("login");
    expect(await prompt("select_account")).toBeNull();
  });

  it("callback with a code -> session, back to the saved path, old session ended", async () => {
    const login = await get("/login?return=%2F%3Flang%3Dar");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    client.exchange.mockResolvedValue({ err: false, tokens: { access: jwt(NOW_S + 900), refresh: "r0" } });
    client.verify.mockResolvedValue({ subject: { type: "user", properties: USER } });
    const old = await seedSession(jwt(NOW_S + 900), "r-old", "old-sid");

    const res = await get(`/callback?code=c1&state=${state}`, `${cookiePair(login, LOGIN_COOKIE)}; ${old}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?lang=ar");
    const sid = cookiePair(res, "profile_session")!.split("=")[1];
    expect((await stored(sid))?.user).toEqual(USER);
    expect(setCookies(res).some((c) => c.startsWith(`${LOGIN_COOKIE}=;`))).toBe(true);
    expect(await stored("old-sid")).toBeNull();
  });

  // AlUmmahNow#2199: the JWKS load this request awaited belonged to another, finished request
  it("callback: a key fetch left by a finished request is dropped and the token verified again", async () => {
    const login = await get("/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    client.exchange.mockResolvedValue({ err: false, tokens: { access: jwt(NOW_S + 900), refresh: "r0" } });
    client.verify
      .mockRejectedValueOnce(new Error("This promise was created by a request that has since ended, so it can never settle."))
      .mockResolvedValueOnce({ subject: { type: "user", properties: USER } });
    clearClientCache.mockReset();

    const res = await get(`/callback?code=c1&state=${state}`, cookiePair(login, LOGIN_COOKIE)!);
    expect(res.headers.get("location")).toBe("/");
    expect(cookiePair(res, "profile_session")).not.toBeNull();
    expect(clearClientCache).toHaveBeenCalledTimes(1);
    expect(client.verify).toHaveBeenCalledTimes(2);
  });

  it("callback: any other verify failure is not retried", async () => {
    const login = await get("/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    client.exchange.mockResolvedValue({ err: false, tokens: { access: jwt(NOW_S + 900), refresh: "r0" } });
    client.verify.mockRejectedValueOnce(new Error("Failed to fetch https://auth/.well-known/jwks.json: 503"));
    clearClientCache.mockReset();
    const res = await get(`/callback?code=c1&state=${state}`, cookiePair(login, LOGIN_COOKIE)!);
    expect(res.headers.get("location")).toBe("/?error=server_error");
    expect(clearClientCache).not.toHaveBeenCalled();
    expect(client.verify).toHaveBeenCalledTimes(1);
  });

  describe("callback state check (login CSRF)", () => {
    const cases: Array<[string, string, string]> = [
      ["missing state", "/callback?code=c1", `${LOGIN_COOKIE}=mine.${encodeURIComponent("/")}`],
      ["mismatched state", "/callback?code=c1&state=forged", `${LOGIN_COOKIE}=mine.${encodeURIComponent("/")}`],
      ["missing login cookie", "/callback?code=c1&state=mine", ""],
      ["duplicate state", "/callback?code=c1&state=mine&state=other", `${LOGIN_COOKIE}=mine.%2F`],
    ];
    for (const [name, path, loginCookieHeader] of cases) {
      it(`${name} -> rejected: no token exchange, the old session is not ended`, async () => {
        const old = await seedSession(jwt(NOW_S + 900), "r-old", "old-sid");
        const res = await get(path, [loginCookieHeader, old].filter(Boolean).join("; "));
        expect(res.status).toBe(400);
        const html = await res.text();
        expect(html).toContain('href="/login"');
        expect(html).not.toMatch(/invalid_state/i);
        expect(client.exchange).not.toHaveBeenCalled();
        expect(await stored("old-sid")).not.toBeNull();
        expect(cookiePair(res, "profile_session")).toBeNull();
        expect(setCookies(res).some((c) => c.startsWith(`${LOGIN_COOKIE}=;`))).toBe(true);
      });
    }

    it("an error callback with a forged state is rejected too", async () => {
      const res = await get("/callback?error=login_required&state=forged", `${LOGIN_COOKIE}=mine.%2F`);
      expect(res.status).toBe(400);
    });
  });

  it("login_required (silent sign-in found no account) -> the sign-in form via /login without prompt", async () => {
    const res = await get(`/callback?error=login_required&state=s1`, `${LOGIN_COOKIE}=s1.${encodeURIComponent("/?lang=ar")}`);
    expect(res.headers.get("location")).toBe("/login?return=%2F%3Flang%3Dar");
  });

  it("keeps token exchange diagnostics out of the callback redirect", async () => {
    client.exchange.mockRejectedValueOnce(new Error("internal exchange diagnostic"));
    const res = await get("/callback?code=c1&state=s1", `${LOGIN_COOKIE}=s1.%2F`);
    expect(res.headers.get("location")).toBe("/?error=server_error");
  });

  it("other callback errors render the page signed out (no redirect loop)", async () => {
    const res = await get(`/callback?error=access_denied&state=s1`, `${LOGIN_COOKIE}=s1.%2F`);
    expect(res.headers.get("location")).toBe("/?error=access_denied");
    const page = await get("/?error=access_denied");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('id="loggedOutView"');
  });

  it("signed in -> the page, no prompt", async () => {
    const res = await get("/", await seedSession(jwt(NOW_S + 900)));
    expect(res.status).toBe(200);
    expect(client.refresh).not.toHaveBeenCalled();
  });

  it("serves the profile without refreshing or ending the session during maintenance", async () => {
    const access = jwt(NOW_S + 30);
    const cookie = await seedSession(access);
    const response = await worker.fetch(new Request(APP, { headers: { Cookie: cookie } }), {
      ...env(),
      APP_CONFIG: { get: async () => "on" },
    } as never, {} as ExecutionContext);
    expect(response.status).toBe(200);
    expect(client.refresh).not.toHaveBeenCalled();
    expect((await stored("sid-1"))?.tokens).toEqual({ access, refresh: "r0" });
  });

  it("refreshes the access token before it expires and keeps the session", async () => {
    const next = jwt(NOW_S + 900, "new");
    client.refresh.mockResolvedValue({ err: false, tokens: { access: next, refresh: "r1" } });
    const res = await get("/", await seedSession(jwt(NOW_S + 30)));
    expect(res.status).toBe(200);
    expect((await stored("sid-1"))?.tokens).toEqual({ access: next, refresh: "r1" });
  });

  it("refresh failure after expiry -> silent re-auth (prompt=none), session ended", async () => {
    client.refresh.mockResolvedValue({ err: new Error("invalid_grant") });
    const res = await get("/", await seedSession(jwt(NOW_S - 30)));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login?return=%2F&prompt=none");
    expect(await stored("sid-1")).toBeNull();
  });

  it("/api/me refreshes too and answers 401 once the session lapsed", async () => {
    client.refresh.mockResolvedValue({ err: new Error("invalid_grant") });
    expect((await get("/api/me", await seedSession(jwt(NOW_S - 30)))).status).toBe(401);
    expect((await get("/api/me", await seedSession(jwt(NOW_S + 900), "r0", "sid-2"))).status).toBe(200);
  });

  it("/logout (single sign-out) ends the session for good and continues auth's chain", async () => {
    const next = `${AUTH}/logout?step=1`;
    const res = await get(`/logout?next=${encodeURIComponent(next)}`, await seedSession(jwt(NOW_S + 900)));
    expect(res.headers.get("location")).toBe(next);
    expect(await stored("sid-1")).toBeNull();
    expect((await get("/", "profile_session=sid-1")).headers.get("location")).toBe("/login?return=%2F");
  });
});

describe("account menu app icons", () => {
  beforeEach(async () => {
    kv = new FakeKV();
    db = await fakeD1();
  });

  it("serves every app's favicon as a separate WebP file, without a session", async () => {
    for (const id of ["www", "videos", "profile", "cms", "admin", "auth-admin"]) {
      const res = await get(`/aun-nav/icons/${id}.webp`);
      expect(res.status, id).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      const body = new Uint8Array(await res.arrayBuffer());
      expect(new TextDecoder().decode(body.subarray(8, 12))).toBe("WEBP");
    }
  });

  it("serves the header controls' fonts, without a session", async () => {
    for (const name of ["source-serif-4-latin-400-normal", "amiri-arabic-400-normal", "inter-latin-400-normal", "noto-kufi-arabic-arabic-400-normal"]) {
      const res = await get(`/aun-nav/fonts/${name}.woff2`);
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type")).toBe("font/woff2");
      expect(new TextDecoder().decode(new Uint8Array(await res.arrayBuffer()).subarray(0, 4))).toBe("wOF2");
    }
  });
});

describe("sessions and devices", () => {
  it("goes to the auth host's page in the same language", async () => {
    for (const lang of ["", "?lang=ar"]) {
      const res = await get(`/settings/sessions${lang}`);
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe(`${AUTH}/settings/sessions${lang}`);
    }
  });

  it("signing in for it comes back to it", async () => {
    const res = await get(`/login?return=${encodeURIComponent("/settings/sessions?lang=ar")}`);
    expect(res.status).toBe(302);
    expect(res.headers.getSetCookie().map(decodeURIComponent).join(" ")).toContain("/settings/sessions?lang=ar");
  });
});

describe("passkeys in the hub (AUTH-PASSKEYS)", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_MS);
    kv = new FakeKV();
    db = await fakeD1();
  });

  it("Add a passkey goes to the auth host's setup page, back to the hub", async () => {
    const res = await get("/passkeys/add?lang=ar");
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location")!);
    expect(to.origin + to.pathname).toBe(`${AUTH}/passkeys/setup`);
    expect(to.searchParams.get("lang")).toBe("ar");
    expect(to.searchParams.get("return_to")).toBe(`${APP}/?lang=ar#passkeys`);
  });

  it("the list needs a session, and changes need this app's origin", async () => {
    expect((await get("/api/passkeys")).status).toBe(401);
    const cross = await worker.fetch(
      new Request(`${APP}/api/passkeys/abc`, { method: "DELETE", headers: { Origin: "https://evil.example" } }),
      env() as never,
      {} as ExecutionContext,
    );
    expect(cross.status).toBe(403);
  });

  it("forwards to Auth with the user's own token", async () => {
    const cookie = await seedSession(jwt(NOW_S + 900));
    client.refresh.mockReset();
    const calls: Array<{ url: string; auth: string | null; method: string }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization"), method: init?.method ?? "GET" });
      return new Response(JSON.stringify({ passkeys: [] }), { status: 200 });
    }) as typeof fetch;
    try {
      const res = await worker.fetch(
        new Request(`${APP}/api/passkeys/cred_1`, { method: "DELETE", headers: { Cookie: cookie, Origin: APP } }),
        env() as never,
        {} as ExecutionContext,
      );
      expect(res.status).toBe(200);
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toBe(`${AUTH}/account/passkeys/cred_1`);
      expect(calls[0].method).toBe("DELETE");
      expect(calls[0].auth).toMatch(/^Bearer /);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("connected apps and agents in the hub (AUN-AGENTS §8.3)", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW_MS);
    kv = new FakeKV();
    db = await fakeD1();
  });

  const AGENT = "https://agent.example.com/oauth/client.json";

  it("needs a session; Revoke needs this app's origin; only GET the list and DELETE one app", async () => {
    expect((await get("/api/connections")).status).toBe(401);
    const send = (path: string, init: RequestInit) => worker.fetch(new Request(`${APP}${path}`, init), env() as never, {} as ExecutionContext);
    expect((await send(`/api/connections/${encodeURIComponent(AGENT)}`, { method: "DELETE", headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect((await send("/api/connections", { method: "POST", headers: { Origin: APP } })).status).toBe(404);
    expect((await send("/api/connections/a/b", { method: "DELETE", headers: { Origin: APP } })).status).toBe(404);
  });

  it("forwards the list (with ?lang=ar) and Revoke to Auth with the user's own token", async () => {
    const cookie = await seedSession(jwt(NOW_S + 900));
    client.refresh.mockReset();
    const calls: Array<{ url: string; auth: string | null; method: string }> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
      calls.push({ url: String(input), auth: new Headers(init?.headers).get("Authorization"), method: init?.method ?? "GET" });
      return init?.method === "DELETE" ? new Response(null, { status: 204 }) : new Response(JSON.stringify({ apps: [] }), { status: 200 });
    }) as typeof fetch;
    try {
      const list = await worker.fetch(new Request(`${APP}/api/connections?lang=ar`, { headers: { Cookie: cookie } }), env() as never, {} as ExecutionContext);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ apps: [] });
      const revoke = await worker.fetch(
        new Request(`${APP}/api/connections/${encodeURIComponent(AGENT)}`, { method: "DELETE", headers: { Cookie: cookie, Origin: APP } }),
        env() as never,
        {} as ExecutionContext,
      );
      expect(revoke.status).toBe(204);
      expect(calls.map((c) => [c.method, c.url])).toEqual([
        ["GET", `${AUTH}/account/connections?lang=ar`],
        ["DELETE", `${AUTH}/account/connections/${encodeURIComponent(AGENT)}`],
      ]);
      for (const c of calls) expect(c.auth).toMatch(/^Bearer /);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("answers the list with { off: true } while agent access is off, so the page logs no failed load", async () => {
    const cookie = await seedSession(jwt(NOW_S + 900));
    client.refresh.mockReset();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => new Response(JSON.stringify({ error: "not_found" }), { status: 404 })) as typeof fetch;
    try {
      const list = await worker.fetch(new Request(`${APP}/api/connections`, { headers: { Cookie: cookie } }), env() as never, {} as ExecutionContext);
      expect(list.status).toBe(200);
      expect(await list.json()).toEqual({ off: true });
      // Revoke keeps Auth's status: the page treats a 404 there as already revoked
      const revoke = await worker.fetch(
        new Request(`${APP}/api/connections/${encodeURIComponent(AGENT)}`, { method: "DELETE", headers: { Cookie: cookie, Origin: APP } }),
        env() as never,
        {} as ExecutionContext,
      );
      expect(revoke.status).toBe(404);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});

describe("tenants", () => {
  const SECOND = "https://account.qa.testbrand.test";
  let remove = () => {};
  beforeEach(async () => {
    kv = new FakeKV();
    db = await fakeD1();
    remove = registerTestTenant(TEST_TENANT);
    return () => remove();
  });
  const ask = (url: string, bindings: object = {}, cookie = "") =>
    worker.fetch(new Request(url, { headers: cookie ? { Cookie: cookie } : {}, redirect: "manual" }), { ...env(), ...bindings } as never, {} as ExecutionContext);

  it("the host decides: the second tenant signs in at its own issuer with its own client", async () => {
    const own = await fakeD1();
    const at = new URL((await ask(`${SECOND}/login`, { AUTH_DB__TESTBRAND: own })).headers.get("location")!);
    expect(at.origin).toBe("https://auth.qa.testbrand.test");
    expect(at.searchParams.get("client_id")).toBe("testbrand-profile");
    expect(at.searchParams.get("redirect_uri")).toBe(`${SECOND}/callback`);
    expect((await ask("https://profile.example.com/")).status).toBe(404);
  });

  it("a session of one tenant is none at the other", async () => {
    const cookie = await seedSession(jwt(NOW_S + 900));
    expect((await ask(`${APP}/`, {}, cookie)).status).toBe(200);
    const res = await ask(`${SECOND}/`, { AUTH_DB__TESTBRAND: await fakeD1() }, cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/login");
  });

  it("a token of another tenant starts no session", async () => {
    const access = `h.${btoa(JSON.stringify({ exp: NOW_S + 900, tenant_id: "testbrand" }))}.s`;
    client.exchange.mockResolvedValue({ err: false, tokens: { access, refresh: "r0" } });
    client.verify.mockResolvedValue({ subject: { type: "user", properties: USER } });
    const login = await get("/login");
    const state = new URL(login.headers.get("location")!).searchParams.get("state")!;
    const cookies = setCookies(login).map((c) => c.split(";")[0]).join("; ");
    const res = await get(`/callback?code=c&state=${encodeURIComponent(state)}`, cookies);
    expect(client.verify).toHaveBeenCalled();
    expect(res.headers.get("location")).toBe("/?error=server_error");
    expect(cookiePair(res, "profile_session")).toBeNull();
  });

  it("its pages don't name Al Ummah Now", async () => {
    const html = (await (await ask(`${SECOND}/?error=server_error`, { AUTH_DB__TESTBRAND: await fakeD1() })).text()).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(html).toContain("Test Brand");
    expect([...html.matchAll(/.{0,60}(al\s?ummah\s?now|الأمة الآن).{0,30}/gi)].map((m) => m[0])).toEqual([]);
  });
});
