import { BRAND, perBrand, type Brand } from './brand/index.ts';

/**
 * Role names in Arabic, by the lower-cased name with spaces ("super admin"). Shared by Profile and the
 * Auth admin so a role reads the same everywhere; a role not listed shows its own name.
 */
export const ROLE_NAMES_AR: Record<string, string> = perBrand(() => BRAND.roles.labelsAr);

/**
 * A role's name in the page language: "super_admin" → «مشرف عام» in Arabic and "Super admin" in English
 * (sentence case, as Profile shows roles); a role with no Arabic name keeps its own name.
 */
export function roleLabel(role: string, lang: string, brand: Brand = BRAND): string {
  const key = role.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (lang === "ar") return brand.roles.labelsAr[key] ?? role;
  if (brand.roles.labelsEn && Object.hasOwn(brand.roles.labelsEn, key)) return brand.roles.labelsEn[key];
  return key ? key.charAt(0).toUpperCase() + key.slice(1) : role;
}

/**
 * The built-in roles' descriptions in Arabic, by the English text the migrations seed
 * (apps/auth/migrations). A description an admin has changed is shown as written.
 */
export const ROLE_DESCRIPTIONS_AR: Record<string, string> = perBrand(() => BRAND.roles.descriptionsAr);

/** A role's description in the page language: a built-in role's seeded text in Arabic, anything else as written. */
export function roleDescription(description: string | null | undefined, lang: string, brand: Brand = BRAND): string {
  if (!description) return "";
  return lang === "ar" ? brand.roles.descriptionsAr[description.trim()] ?? description : description;
}
