import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArenaWorkspace, START_LABELS } from '../../src/product/components/ArenaWorkspace';
import {
  ArenaIconRail,
  PRESENTATION_ARENAS,
  arenaLabel,
  type PresentationArena,
} from '../../src/product/components/JourneyRail';
import { acceptingSessions } from './canonical-fixture';

afterEach(() => cleanup());

const renderArena = (arena: PresentationArena, onNavigateNext = () => undefined) => {
  const sessions = acceptingSessions();
  return render(
    <ArenaWorkspace
      arena={arena}
      onNavigateNext={onNavigateNext}
      brainstorm={sessions.brainstorm}
      system={sessions.system}
      design={sessions.design}
      product={sessions.product}
      exportSession={sessions.exportSession}
      onReopenBrainstorm={() => undefined}
    />,
  );
};

describe('canonical arena workspaces', () => {
  it.each(PRESENTATION_ARENAS)('renders the %s workspace from one component tree', (arena) => {
    renderArena(arena);
    const workspace = screen.getByRole('main', { name: `${arenaLabel(arena)} workspace` });
    expect(workspace).toHaveAttribute('data-arena', arena);
    expect(workspace.className).toContain(`${arena.toLowerCase()}-arena-workspace`);
  });

  it('offers the next step everywhere except the last, by accessible name', () => {
    for (const [index, arena] of PRESENTATION_ARENAS.entries()) {
      cleanup();
      renderArena(arena);
      const next = PRESENTATION_ARENAS[index + 1];
      if (next === undefined) {
        expect(screen.getByText('This is the last step.')).toBeInTheDocument();
        return;
      }
      expect(screen.getByRole('button', { name: START_LABELS[next] })).toBeInTheDocument();
    }
  });

  it('advances only when the person asks', () => {
    const onNavigateNext = vi.fn();
    renderArena('System', onNavigateNext);
    expect(onNavigateNext).not.toHaveBeenCalled();
    screen.getByRole('button', { name: START_LABELS.Design }).click();
    expect(onNavigateNext).toHaveBeenCalledTimes(1);
  });

  it('offers to stop the app in Export, and only while one runs', () => {
    const sessions = acceptingSessions();
    const startAppPreview = vi.fn(() => ({ ok: true }));
    const findRunningApp = vi.fn(async () => undefined);
    const exportWith = (status: 'running' | 'idle') => {
      cleanup();
      const snapshot = {
        ...sessions.product.getSnapshot(),
        appPreview: { status, url: null, error: null, outOfDate: false },
      };
      render(
        <ArenaWorkspace
          arena="Export"
          onNavigateNext={() => undefined}
          brainstorm={sessions.brainstorm}
          system={sessions.system}
          design={sessions.design}
          product={{
            ...sessions.product,
            getSnapshot: () => snapshot,
            startAppPreview,
            findRunningApp,
          }}
          exportSession={sessions.exportSession}
          onReopenBrainstorm={() => undefined}
        />,
      );
    };
    exportWith('running');
    screen.getByRole('button', { name: 'Stop the app' }).click();
    expect(startAppPreview).toHaveBeenCalledWith('stop');
    expect(findRunningApp).toHaveBeenCalled();
    exportWith('idle');
    expect(screen.queryByRole('button', { name: 'Stop the app' })).toBeNull();
  });

  it('does not advance an empty Product Brief', () => {
    renderArena('Brainstorm');
    expect(screen.getByRole('button', { name: START_LABELS.System })).toBeDisabled();
  });

  it('announces which step of the journey the person is on', () => {
    renderArena('Design');
    expect(
      screen.getByText(`Step 3 of ${PRESENTATION_ARENAS.length}: ${arenaLabel('Design')}`),
    ).toBeInTheDocument();
  });
});

describe('journey rail', () => {
  const renderRail = (
    activeArena: PresentationArena,
    availableArena: PresentationArena,
    onSelect = (_arena: PresentationArena) => undefined,
  ) =>
    render(
      <ArenaIconRail
        activeArena={activeArena}
        availableArena={availableArena}
        onSelect={onSelect}
      />,
    );

  it('names every step and marks the current one', () => {
    renderRail('System', 'Design');
    for (const arena of PRESENTATION_ARENAS)
      expect(screen.getByRole('button', { name: new RegExp(arenaLabel(arena), 'u') })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Structure/u })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('locks steps the project has not reached and never navigates to them', () => {
    const onSelect = vi.fn();
    renderRail('Brainstorm', 'Brainstorm', onSelect);
    const locked = screen.getByRole('button', { name: /Export/u });
    expect(locked).toBeDisabled();
    expect(locked).toHaveAttribute('aria-disabled', 'true');
    locked.click();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('navigates to a step the project has already reached', () => {
    const onSelect = vi.fn();
    renderRail('Design', 'Export', onSelect);
    screen.getByRole('button', { name: /Plan/u }).click();
    expect(onSelect).toHaveBeenCalledWith('Brainstorm');
  });
});
