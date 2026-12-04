/**
 * Active brand for this build. Defaults to Al Ummah Now; a white-label deployment runs
 * `node --experimental-strip-types scripts/brand/apply.ts --brand <brand.json> [--themes <dir>]`
 * before building/deploying to swap this module at build time.
 */
export { ALUMMAHNOW_BRAND as ACTIVE_BRAND } from './default/brand.ts';
