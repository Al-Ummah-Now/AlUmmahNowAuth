/**
 * The deployment's brand. Every app imports it from here; a white-label deployment swaps
 * this module for its own brand at build time, and the default is Al Ummah Now.
 */
import { ALUMMAHNOW_BRAND } from './default/brand.ts';
import type { Brand } from './types.ts';

export type { Brand, LocalizedText } from './types.ts';

export const BRAND: Brand = ALUMMAHNOW_BRAND;

/** "an Al Ummah Now admin" at the start of a sentence: "An Al Ummah Now admin". */
export const sentenceStart = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
