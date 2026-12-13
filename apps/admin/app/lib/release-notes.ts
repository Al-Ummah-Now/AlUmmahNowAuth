import {
  AUTH_RELEASE_REPOSITORY, OPENAUTH_RELEASE_REPOSITORY, RELEASE_REPOSITORY_OWNER,
} from "../../../../packages/ui/src/brand/default/release-repositories";

export const releaseRepos = {
  [AUTH_RELEASE_REPOSITORY]: ["auth", "profile"],
  [OPENAUTH_RELEASE_REPOSITORY]: ["openauth"],
} as const;

export type ReleaseRepo = keyof typeof releaseRepos;
export type ReleaseProduct = "auth" | "profile" | "openauth";
export type Localized = { en: string; ar: string };
export type Highlight = Localized & { kind: "new" | "improved" | "fixed" | "security" };
export type Editorial = { summary: Localized; highlights: Highlight[] };
export type Section = {
  product: ReleaseProduct;
  summary: Localized | null;
  highlights: Highlight[];
  technical: { pr: number; title: string; url: string; area: string }[];
  migrations: string[];
  deployed: { name: string; version: string }[];
};
export type ReleaseNotes = {
  schema: 1;
  repo: ReleaseRepo;
  tag: string;
  publishedAt: string;
  previousTag: string | null;
  compareUrl: string | null;
  status: "live" | "rolled-back" | "superseded";
  rollbackUrl?: string;
  rollbacks?: { url: string; reason?: string }[];
  legacyBody?: string;
};
export type Release = ReleaseNotes & Section;

export function releaseTag(repo: ReleaseRepo, tag: string) {
  return repo === OPENAUTH_RELEASE_REPOSITORY ? /^v\d+\.\d+\.\d+$/.test(tag) : /^v\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/.test(tag);
}

export function validCopy(value: unknown): value is Localized {
  if (!value || typeof value !== "object") return false;
  const { en, ar } = value as Partial<Localized>;
  return typeof en === "string" && en.trim().length > 0 && en.length <= 2000 &&
    typeof ar === "string" && ar.trim().length > 0 && ar.length <= 2000 &&
    !/[\p{Script=Latin}0-9·]/u.test(ar);
}

export function validHighlights(value: unknown): value is Highlight[] {
  return Array.isArray(value) && value.length <= 100 && value.every((line) =>
    validCopy(line) && ["new", "improved", "fixed", "security"].includes((line as Highlight).kind));
}

export const githubReleasesBase = `https://github.com/${RELEASE_REPOSITORY_OWNER}/`;
export const githubReleaseApiBase = `https://api.github.com/repos/${RELEASE_REPOSITORY_OWNER}/`;

export function githubUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" &&
      url.pathname.split("/")[1]?.toLowerCase() === RELEASE_REPOSITORY_OWNER.toLowerCase();
  } catch {
    return false;
  }
}
