import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebVppShell } from '../../src/client/web-vpp-shell';
import { arenaLabel } from '../../src/product/components/JourneyRail';
import {
  FIXTURE_PROJECT_ID,
  installCanonicalRoutes,
  type CanonicalRouteStub,
} from './canonical-fixture';

let routes: CanonicalRouteStub;

beforeEach(() => {
  routes = installCanonicalRoutes();
});

afterEach(() => {
  routes.restore();
  cleanup();
});

const renderShell = (onNewProject = vi.fn()) =>
  render(
    <WebVppShell
      projectId={FIXTURE_PROJECT_ID}
      projectName="Twin parity fixture"
      onNewProject={onNewProject}
    />,
  );

const readyShell = async () => {
  const view = renderShell();
  await waitFor(() => expect(document.querySelector('.vpp-web-shell')).not.toBeNull());
  return view;
};

describe('canonical application shell', () => {
  it('opens the workspace from canonical authority alone', async () => {
    await readyShell();

    // Every arena is loaded from the same canonical route contract both hosts serve.
    for (const arena of ['Brainstorm', 'System', 'Design', 'Product', 'Export'])
      expect(
        routes.calls.some(
          (call) => call.method === 'GET' && call.url.endsWith(`/workspace/${arena}`),
        ),
      ).toBe(true);
  });

  it('composes the header, journey rail, arena and Product Pal in one tree', async () => {
    await readyShell();

    expect(screen.getByText('VibeProductPal')).toBeInTheDocument();
    expect(screen.getByLabelText('Active project')).toHaveTextContent('Twin parity fixture');
    expect(screen.getByRole('navigation', { name: 'Project steps' })).toBeInTheDocument();
    expect(
      screen.getByRole('main', { name: `${arenaLabel('Brainstorm')} workspace` }),
    ).toBeInTheDocument();
    expect(document.querySelector('.web-pal-dock')).not.toBeNull();
  });

  it('starts on the arena the canonical project says is active', async () => {
    await readyShell();
    const workspace = screen.getByRole('main', { name: /workspace/u });
    expect(workspace).toHaveAttribute('data-arena', 'Brainstorm');
    const rail = screen.getByRole('navigation', { name: 'Project steps' });
    expect(within(rail).getByRole('button', { name: /Plan/u })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('locks steps the project has not reached yet', async () => {
    await readyShell();
    const rail = screen.getByRole('navigation', { name: 'Project steps' });
    for (const label of ['Structure', 'Design', 'Preview', 'Export'])
      expect(within(rail).getByRole('button', { name: new RegExp(label, 'u') })).toBeDisabled();
  });

  it('hands the person the only global action', async () => {
    const onNewProject = vi.fn();
    render(
      <WebVppShell
        projectId={FIXTURE_PROJECT_ID}
        projectName="Twin parity fixture"
        onNewProject={onNewProject}
      />,
    );
    await waitFor(() => expect(document.querySelector('.vpp-web-shell')).not.toBeNull());
    // The global action lives in the project menu beside the project's name,
    // so it is named there rather than left as a bare glyph in the header.
    fireEvent.click(screen.getByRole('button', { name: /^Project menu: Twin parity fixture/u }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'New project' }));
    expect(onNewProject).toHaveBeenCalledTimes(1);
  });

  it('can replace a newly-created project shell without mistaking the browser adapter for a host', async () => {
    const view = renderShell();
    await waitFor(() => expect(document.querySelector('.vpp-web-shell')).not.toBeNull());

    view.rerender(
      <WebVppShell key="next-project" projectId="project-next" projectName="Next project" />,
    );

    await waitFor(() => expect(document.querySelector('.vpp-web-shell')).not.toBeNull());
    expect(screen.getByLabelText('Active project')).toHaveTextContent('Next project');
  });
});

describe('responsive Product Pal', () => {
  it('collapses to an opener and opens a drawer without leaving the tree', async () => {
    await readyShell();

    // The shell always renders Product Pal collapsed; the drawer is the narrow
    // composition of the same component, not a second implementation.
    await waitFor(() => expect(document.querySelector('.product-pal-collapsed')).not.toBeNull());
    const collapsed = document.querySelector<HTMLElement>('.product-pal-collapsed');
    if (collapsed === null) throw new Error('Product Pal did not collapse');
    const opener = within(collapsed).getByRole('button', { name: /product pal/iu });

    opener.click();
    await waitFor(() => expect(document.querySelector('.product-pal-drawer-open')).not.toBeNull());
    expect(document.querySelectorAll('.product-pal')).toHaveLength(1);
  });
});
