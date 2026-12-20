/**
 * The brand on both sides of a page. The server renders with the request's tenant (workers/app.ts); the
 * browser has only the deployment's brand in its bundle, so a page of another tenant carries its brand in
 * <meta name="brand"> and the browser reads it from there before React hydrates. Imported first by root.tsx.
 */
import { ACTIVE_BRAND } from "../../../../packages/ui/src/brand/active.ts";
import { brandNow, setBrandResolver, type Brand } from "../../../../packages/ui/src/brand/index.ts";

/** What the page carries: nothing for the deployment's own brand, whose pages stay as they were. */
export const pageBrand = (): string | null => (brandNow() === ACTIVE_BRAND ? null : JSON.stringify(brandNow()));

export function readPageBrand(doc: Pick<Document, "querySelector">): Brand {
  const content = doc.querySelector('meta[name="brand"]')?.getAttribute("content");
  if (!content) return ACTIVE_BRAND;
  try {
    return JSON.parse(content) as Brand;
  } catch {
    return ACTIVE_BRAND;
  }
}

if (typeof document !== "undefined" && typeof window !== "undefined" && !import.meta.env?.SSR) {
  let brand: Brand | undefined;
  setBrandResolver(() => (brand ??= readPageBrand(document)));
}
