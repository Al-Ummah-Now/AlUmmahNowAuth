# White-label Auth

Auth is white-label per deployment: one codebase, one brand per deployment. Al Ummah Now is the
default brand and its output does not change. A second deployment (Hamza Labs Auth at
auth.hamzalabs.dev) ships its own brand and theme from a thin deployment repo that pins this
code by version.

## Where brand values live

`packages/ui/src/brand/`

- `types.ts`: the `Brand` shape.
- `default/brand.ts`: Al Ummah Now's values, the only place they are spelled.
- `index.ts`: `BRAND`, what every app imports.

Code reads `BRAND.*`. It never spells a brand name, domain or address itself.

## The guard

`scripts/__tests__/brand-strings.test.ts` counts "Al Ummah Now", «الأمة الآن» and `alummahnow`
spellings in product source (`apps/*/src`, `apps/admin/app`, `packages/*/src`, not tests) per file
against `scripts/brand/baseline.json`.

- A file that gains one fails: use `BRAND` instead.
- A file that loses one also fails until the baseline is lowered:
  `node --experimental-strip-types scripts/brand/scan.ts --write`.

The baseline only shrinks. Each brand PR moves one area into the brand and lowers it.

## Moving in, step by step

1. Email sender, support address, export file name (this step).
2. Names and en/ar copy: email layout and templates, pages, profile and admin copy, header site name.
3. Theme: default theme id and the theme package's format and author, bundled with the brand.
4. Hosts: cookie and host checks, tenant host map, redirect and site lists, discovery docs link,
   app launcher URLs, native app ids.
5. Clients and roles: fixed client-id lists and seed data become brand data.
6. Links to Al Ummah Now services (errors ingest, sites registry, videos erase, front-channel logout,
   invites) become optional brand settings.
7. Brand swap at build time: a deployment points `BRAND` at its own brand module.
