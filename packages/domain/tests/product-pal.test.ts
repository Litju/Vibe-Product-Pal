import { describe, expect, it } from 'vitest';
import {
  canonicalProductPalFingerprint,
  nextProductPalSequence,
  productPalArenaRank,
  productPalIdentityIdFor,
} from '../src';

describe('Product Pal domain identity', () => {
  it('keeps identity, sequencing, ranking, and fingerprints deterministic', () => {
    expect(productPalIdentityIdFor('project-1')).toBe('product-pal-project-1');
    expect(nextProductPalSequence([])).toBe(0);
    expect(nextProductPalSequence([0, 4, 2])).toBe(5);
    expect(productPalArenaRank('design', 'design')).toBe(0);
    expect(productPalArenaRank('design', 'system')).toBe(2);
    expect(productPalArenaRank('design', 'product')).toBe(3);
    expect(canonicalProductPalFingerprint({ b: 2, a: 1 })).toBe(
      canonicalProductPalFingerprint({ a: 1, b: 2 }),
    );
  });
});
