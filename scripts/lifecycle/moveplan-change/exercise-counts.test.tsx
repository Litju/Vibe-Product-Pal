// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { PatientExerciseCounts } from '../src/components/PatientExerciseCounts.tsx';

const page = (items: unknown[], total: number): Response =>
  new Response(JSON.stringify({ items, total }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

describe('exercises per patient', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
  it('counts the assignments of each patient, not of all of them', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.includes('/api/patients')) return page([{ id: 7, full_name: 'Ana' }], 1);
        return url.includes('patient_id=7') ? page([], 3) : page([], 9);
      }),
    );
    render(<PatientExerciseCounts />);
    await waitFor(() => expect(screen.getByText('Ana: 3')).toBeTruthy());
  });
});
