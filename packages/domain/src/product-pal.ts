import { canonicalize, type ProductProject } from './model';

export const PRODUCT_PAL_ARENAS = ['brainstorm', 'system', 'design', 'product', 'export'] as const;
export type ProductPalArenaId = (typeof PRODUCT_PAL_ARENAS)[number];

export const productPalIdentityIdFor = (projectId: string): string => `product-pal-${projectId}`;

export const nextProductPalSequence = (sequences: readonly number[]): number =>
  sequences.length === 0 ? 0 : Math.max(...sequences) + 1;

export const canonicalProductPalFingerprint = (value: unknown): string => canonicalize(value);

export const productPalArenaFor = (arena: ProductProject['activeArena']): ProductPalArenaId =>
  arena.toLowerCase() as ProductPalArenaId;

export const productPalArenaRank = (
  activeArena: ProductPalArenaId,
  candidateArena: ProductPalArenaId | undefined,
): number => {
  if (candidateArena === activeArena) return 0;
  const activeIndex = PRODUCT_PAL_ARENAS.indexOf(activeArena);
  const candidateIndex =
    candidateArena === undefined ? -1 : PRODUCT_PAL_ARENAS.indexOf(candidateArena);
  if (candidateIndex >= 0 && candidateIndex < activeIndex) return 2;
  if (candidateIndex > activeIndex) return 3;
  return 5;
};
