// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { RoomBookingCounts } from '../src/components/RoomBookingCounts.tsx';

const page = (items: unknown[], total: number): Response =>
  new Response(JSON.stringify({ items, total }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('bookings per room', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it('counts a room’s bookings without the cancelled ones', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/rooms')) return page([{ id: 7, name: 'Blue' }], 1);
        return url.includes('status=cancelled') ? page([], 2) : page([], 5);
      }),
    );
    render(<RoomBookingCounts />);
    await waitFor(() => expect(screen.getByText('Blue: 3')).toBeTruthy());
  });
});
