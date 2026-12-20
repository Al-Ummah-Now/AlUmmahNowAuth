/** White-label step 6: account deletion skips Videos erase when brand.services.videosErase is false. */
import { describe, expect, it, vi } from "vitest";
import { ALUMMAHNOW_BRAND } from "../../../packages/ui/src/brand/default/brand.ts";
import type { Brand } from "../../../packages/ui/src/brand/index.ts";
import { orchestrateAccountDeletion, type DeletionState } from "./delete-account";
import type { DeleteProgress } from "./delete-progress";

function makeToken(userId: string, authTimeSec: number): string {
  const payload = btoa(JSON.stringify({ properties: { id: userId }, auth_time: authTimeSec }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `h.${payload}.s`;
}

function memState(): DeletionState {
  let saved: { raw: string; record: DeleteProgress } | null = null;
  return {
    read: async () => saved,
    put: async (p, expected) => {
      if ((saved?.raw ?? null) !== expected) return null;
      const raw = JSON.stringify(p);
      saved = { raw, record: p };
      return raw;
    },
    remove: async () => true,
    accountDeleted: async () => false,
    lastSuperAdmin: async () => false,
  };
}

describe("BRAND.services.videosErase", () => {
  it("skips Videos API and deletes Auth account directly when videosErase is false", async () => {
    const standaloneBrand: Brand = {
      ...ALUMMAHNOW_BRAND,
      id: "hamzalabs",
      services: { ...ALUMMAHNOW_BRAND.services, videosErase: false },
    };
    const nowMs = Date.now();
    const token = makeToken("user-1", Math.floor(nowMs / 1000) - 10);
    const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe("https://auth.hamzalabs.dev/account");
      return new Response(JSON.stringify({ deleted: true, deletedAt: 12345 }), { status: 200 });
    }) as unknown as typeof fetch;

    const result = await orchestrateAccountDeletion({
      accessToken: token,
      expectedUserId: "user-1",
      authServerUrl: "https://auth.hamzalabs.dev",
      videosApiUrl: null,
      state: memState(),
      nowMs,
      fetchFn,
      brand: standaloneBrand,
    });
    expect(result).toEqual({ ok: true, complete: true, deletedAt: 12345 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("still refuses deletion when videosErase is true and videosApiUrl is null (Al Ummah Now)", async () => {
    const nowMs = Date.now();
    const token = makeToken("user-1", Math.floor(nowMs / 1000) - 10);
    const fetchFn = vi.fn() as unknown as typeof fetch;

    const result = await orchestrateAccountDeletion({
      accessToken: token,
      expectedUserId: "user-1",
      authServerUrl: "https://auth.alummahnow.net",
      videosApiUrl: null,
      state: memState(),
      nowMs,
      fetchFn,
    });
    expect(result).toMatchObject({ ok: false, status: 503, error: "videos_api_unconfigured" });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
