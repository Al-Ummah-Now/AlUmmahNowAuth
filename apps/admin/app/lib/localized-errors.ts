import type { Lang, LocalizedPairValue } from "../../../../packages/ui/src/l10n/localized";

const WHAT_AR: Record<string, string> = { name: "الاسم", description: "الوصف", title: "العنوان" };

/** Save-time errors for a pair: both languages are required. Messages are in the admin's language. */
export function pairErrors(value: LocalizedPairValue, what = "this", uiLang: Lang = "en"): Partial<Record<Lang, string>> | undefined {
  const e: Partial<Record<Lang, string>> = {};
  if (uiLang === "ar") {
    const w = WHAT_AR[what] ?? "النص";
    if (!value.en.trim()) e.en = `أدخل ${w} بالإنجليزية`;
    if (!value.ar.trim()) e.ar = `أدخل ${w} بالعربية`;
  } else {
    if (!value.en.trim()) e.en = `Enter the English ${what}`;
    if (!value.ar.trim()) e.ar = `Enter the Arabic ${what}`;
  }
  return e.en || e.ar ? e : undefined;
}
