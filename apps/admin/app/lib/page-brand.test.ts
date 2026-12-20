/** The accounts admin renders with the request's tenant, and the browser hydrates with the same brand. */
import { describe, expect, it } from "vitest";
import { runInTenant } from "../../../../packages/tenancy/src/index.ts";
import { TEST_BRAND, TEST_TENANT } from "../../../../packages/tenancy/src/testing.ts";
import { ACTIVE_BRAND } from "../../../../packages/ui/src/brand/active.ts";
import { headerLogoSrc } from "../../../../packages/ui/src/nav/letter-mark.ts";
import { adminCopy, pageTitle } from "./admin-copy";
import { getAuthServerUrl, getOAuthClientId } from "./config";
import { pageBrand, readPageBrand } from "./page-brand";
import { shellCopy } from "./shell-copy";

const page = (content: string | null) => ({ querySelector: () => (content === null ? null : { getAttribute: () => content }) }) as unknown as Document;

describe("the page's brand", () => {
  it("the deployment's own pages carry none and read as before", () => {
    expect(pageBrand()).toBeNull();
    expect(readPageBrand(page(null))).toBe(ACTIVE_BRAND);
    expect(readPageBrand(page("{broken"))).toBe(ACTIVE_BRAND);
    expect(headerLogoSrc()).toBe("/brand/logo-64.webp");
  });

  it("another tenant's page carries its whole brand", () => {
    const sent = runInTenant(TEST_TENANT, () => pageBrand());
    expect(readPageBrand(page(sent))).toEqual(TEST_BRAND);
  });

  it("another tenant's admin has its own name, issuer, client and logo", () => {
    runInTenant(TEST_TENANT, () => {
      expect(shellCopy("en").brand).toBe("Test Brand");
      expect(shellCopy("ar").brand).toBe("علامة تجريبية");
      expect(pageTitle("users", "en")).toContain("Test Brand");
      expect(JSON.stringify([adminCopy("en"), adminCopy("ar")])).not.toMatch(/al ummah now|الأمة الآن/i);
      expect(getOAuthClientId({})).toBe("testbrand-admin");
      expect(getAuthServerUrl(new Request("https://accounts-admin.testbrand.test/"), {})).toBe("https://auth.testbrand.test");
      expect(headerLogoSrc()).toMatch(/^data:image\/svg/);
    });
    expect(shellCopy("en").brand).toBe(ACTIVE_BRAND.name.en);
  });
});
