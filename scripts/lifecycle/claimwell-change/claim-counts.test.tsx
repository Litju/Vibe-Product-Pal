// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { CategoryClaimCounts } from '../src/components/CategoryClaimCounts.tsx';

const page = (items: unknown[], total: number): Response =>
  new Response(JSON.stringify({ items, total }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('claims per category', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it('counts the claims of a category without the rejected ones', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/categories')) return page([{ id: 7, name: 'Travel' }], 1);
        return url.includes('status=rejected') ? page([], 2) : page([], 5);
      }),
    );
    render(<CategoryClaimCounts />);
    await waitFor(() => expect(screen.getByText('Travel: 3')).toBeTruthy());
  });
});
