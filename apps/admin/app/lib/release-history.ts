import history from "../../../../packages/ui/src/brand/default/release-notes-history.json";
import type { Editorial, Release } from "./release-notes";

const releases: Record<string, Record<string, unknown>> = history;

/** Curated copy applies to both newly indexed and already stored releases. */
export function withReleaseHistory(release: Release, editorial?: Editorial | null): Release {
  const historical = releases[release.repo]?.[release.tag] as (Editorial & { sources: string[] }) | undefined;
  const copy = editorial ?? historical;
  return copy ? { ...release, summary: copy.summary, highlights: copy.highlights } : release;
}
