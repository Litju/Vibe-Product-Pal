// @vitest-environment jsdom

import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Response } from '../../src/product/components/ai-elements/Response';
import { productPalToolLabel } from '../../src/product/components/beautiful-ui/ProductPalPrimitives';

describe('AI-native presentation primitives', () => {
  it('renders assistant markdown as safe semantic content', () => {
    render(
      <Response>{`# Plan\n\nMake a **serious product** with \`clear hierarchy\`.\n\n- Calm\n- Dense\n\n[Read more](https://example.com)`}</Response>,
    );

    expect(screen.getByRole('heading', { level: 3, name: 'Plan' })).toBeInTheDocument();
    expect(screen.getByText('serious product').tagName).toBe('STRONG');
    expect(screen.getByText('clear hierarchy').tagName).toBe('CODE');
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Read more' })).toHaveAttribute(
      'href',
      'https://example.com',
    );
  });

  it('uses plain-language outcomes while technical names remain separate', () => {
    expect(productPalToolLabel('inspect_workspace', 'completed')).toBe('Inspected workspace');
    expect(productPalToolLabel('brainstorm_update', 'completed')).toBe('Updated product brief');
    expect(productPalToolLabel('system.compose-architecture', 'completed')).toBe(
      'Composed architecture',
    );
  });
});
