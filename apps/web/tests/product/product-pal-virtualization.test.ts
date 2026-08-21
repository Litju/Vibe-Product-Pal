import { describe, expect, it } from 'vitest';
import {
  PRODUCT_PAL_TRANSCRIPT_VIRTUALIZE_ABOVE,
  productPalTranscriptRenderMode,
} from '../../src/product/components/ProductPalRail';

describe('Product Pal transcript virtualization', () => {
  it('uses the production virtualized path only after the deterministic threshold', () => {
    expect(productPalTranscriptRenderMode(PRODUCT_PAL_TRANSCRIPT_VIRTUALIZE_ABOVE)).toBe('full');
    expect(productPalTranscriptRenderMode(PRODUCT_PAL_TRANSCRIPT_VIRTUALIZE_ABOVE + 1)).toBe(
      'virtualized',
    );
  });
});
