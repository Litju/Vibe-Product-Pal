import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FullStackPreview } from '../../src/product/studio/ProductWorkspace';
import { DataModelView } from '../../src/product/studio/DataModelView';
import {
  isChangeStillOpen,
  preparedSourceChangeFrom,
} from '../../src/product/components/ProductPalRail';
import type { ProductSessionSnapshot } from '../../src/product/studio/arena-sessions';

afterEach(cleanup);

type Preview = ProductSessionSnapshot['appPreview'];

const preview = (overrides: Partial<Preview> = {}): Preview => ({
  status: 'idle',
  url: null,
  error: null,
  outOfDate: false,
  ...overrides,
});

const handlers = () => ({
  onStart: vi.fn(),
  onSetUp: vi.fn(),
  onStop: vi.fn(),
  onRegenerate: vi.fn(),
  onCheck: vi.fn(),
});

const renderPreview = (
  overrides: Partial<React.ComponentProps<typeof FullStackPreview>> = {},
  appPreview: Partial<Preview> = {},
) => {
  const callbacks = handlers();
  render(
    <FullStackPreview
      preview={preview(appPreview)}
      outOfDateWithPlan={false}
      checksFailed={false}
      planArenas={[]}
      gaps={[]}
      regeneration={null}
      regenerating={false}
      {...callbacks}
      {...overrides}
    />,
  );
  return callbacks;
};

describe('the full-stack app preview', () => {
  it('offers to start the app and never shows a mock before it runs', () => {
    const callbacks = renderPreview();
    expect(screen.queryByTitle('Running app')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start the app' }));
    expect(callbacks.onStart).toHaveBeenCalledWith('start');
  });

  it('offers the one-time setup in place of an error the person could not act on', () => {
    const callbacks = renderPreview(
      {},
      { status: 'failed', error: 'x (Detail: runtime-image-missing: y)' },
    );
    expect(screen.queryByText('The app did not start')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Set up this computer' }));
    expect(callbacks.onSetUp).toHaveBeenCalled();
    expect(callbacks.onStart).not.toHaveBeenCalled();
  });

  it('says it is starting, that it can take minutes, and keeps stop available', () => {
    const callbacks = renderPreview({}, { status: 'starting' });
    expect(screen.getByText(/can take a few minutes/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: 'Starting the app' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stop the app' }));
    expect(callbacks.onStop).toHaveBeenCalledTimes(1);
  });

  it('frames only the sandbox origin, with the sandbox rules, and offers a new tab', () => {
    renderPreview({}, { status: 'running', url: 'http://127.0.0.1:4321/' });
    const frame = screen.getByTitle('Running app');
    expect(frame).toHaveAttribute('src', 'http://127.0.0.1:4321/');
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts allow-forms allow-same-origin');
    const link = screen.getByRole('link', { name: /Open in new tab/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('shows the server’s own words when the app fails to start, and offers a retry', () => {
    const callbacks = renderPreview(
      {},
      { status: 'failed', error: 'Dependencies could not be installed.' },
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Dependencies could not be installed.');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(callbacks.onStart).toHaveBeenCalledWith('start');
  });

  it('says Running only once the frame has loaded, and asks whether the app is still up', () => {
    const callbacks = renderPreview({}, { status: 'running', url: 'http://127.0.0.1:4321/' });
    expect(screen.queryByText('Running')).toBeNull();
    expect(screen.getByText('Opening the app…')).toBeInTheDocument();
    expect(callbacks.onCheck).toHaveBeenCalledTimes(1);
    fireEvent.load(screen.getByTitle('Running app'));
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.queryByText('Opening the app…')).toBeNull();
  });

  it('takes the frame away when the app has ended, and says why', () => {
    const callbacks = renderPreview({}, { status: 'ended', error: 'The source changed.' });
    expect(screen.queryByTitle('Running app')).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('The app stopped');
    expect(screen.getByRole('alert')).toHaveTextContent('The source changed.');
    fireEvent.click(screen.getByRole('button', { name: 'Start the app again' }));
    expect(callbacks.onStart).toHaveBeenCalledWith('start');
  });

  it('says a running app is out of date once the source changed', () => {
    renderPreview({}, { status: 'running', url: 'http://127.0.0.1:4321/', outOfDate: true });
    expect(screen.getByText('The running app is out of date')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Restart the app' })).toBeInTheDocument();
  });

  it('says the app is behind the approved plan, and offers the rebuild', () => {
    const callbacks = renderPreview({ outOfDateWithPlan: true, planArenas: ['System', 'Design'] });
    expect(screen.getByRole('alert')).toHaveTextContent('This app is behind the approved plan');
    expect(screen.getByText(/System and Design changed/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild from the new plan' }));
    expect(callbacks.onRegenerate).toHaveBeenCalledTimes(1);
  });

  it('disables the rebuild while it runs', () => {
    renderPreview({ outOfDateWithPlan: true, planArenas: ['System'], regenerating: true });
    expect(screen.getByRole('button', { name: 'Rebuilding…' })).toBeDisabled();
  });

  it('names the files whose hand edits were kept', () => {
    renderPreview({
      regeneration: { conflicts: ['src/App.tsx', 'src/styles.css'], entries: 4 },
    });
    expect(screen.getByText('Your edits were kept in 2 files')).toBeInTheDocument();
    expect(screen.getByText('src/App.tsx')).toBeInTheDocument();
    expect(screen.getByText('src/styles.css')).toBeInTheDocument();
  });

  it('offers to rebuild an app whose checks failed, once and not beside a changed plan', () => {
    const callbacks = renderPreview({ checksFailed: true });
    fireEvent.click(screen.getByRole('button', { name: 'Rebuild from the same plan' }));
    expect(callbacks.onRegenerate).toHaveBeenCalledOnce();
    cleanup();
    renderPreview({ checksFailed: true, outOfDateWithPlan: true, planArenas: ['System'] });
    expect(screen.getAllByRole('button', { name: /^Rebuild/u })).toHaveLength(1);
  });

  it('collapses a long list of things not built, and opens a short one', () => {
    const { rerender } = render(
      <FullStackPreview
        preview={preview()}
        outOfDateWithPlan={false}
        checksFailed={false}
        planArenas={[]}
        gaps={['a', 'b', 'c', 'd', 'e']}
        regeneration={null}
        regenerating={false}
        {...handlers()}
      />,
    );
    const long = screen.getByText('Not built').closest('details');
    expect(long).not.toHaveAttribute('open');
    expect(screen.getByText('Not built').parentElement).toHaveTextContent('5');
    rerender(
      <FullStackPreview
        preview={preview()}
        outOfDateWithPlan={false}
        checksFailed={false}
        planArenas={[]}
        gaps={['Sign-in is not built.']}
        regeneration={null}
        regenerating={false}
        {...handlers()}
      />,
    );
    expect(screen.getByText('Not built').closest('details')).toHaveAttribute('open');
    expect(screen.getByText('Sign-in is not built.')).toBeInTheDocument();
  });
});

describe('the data model a person approves', () => {
  const model = {
    entities: [
      {
        name: 'room',
        plural: 'rooms',
        label: 'Room',
        description: 'A room people book.',
        operations: ['list', 'read', 'create', 'update', 'delete'],
        brainstormRefs: [],
        invariants: [],
        fields: [{ name: 'name', label: 'Name', type: 'text', required: true, maxLength: 60 }],
      },
      {
        name: 'booking',
        plural: 'bookings',
        label: 'Booking',
        description: '',
        operations: ['list', 'read', 'create', 'update', 'delete'],
        brainstormRefs: [],
        fields: [
          { name: 'room_id', label: 'Room', type: 'reference', required: true, references: 'room' },
        ],
        invariants: [
          {
            kind: 'transitions',
            id: 'flow',
            field: 'room_id',
            initial: 'open',
            allowed: [{ from: 'open', to: 'closed' }],
            message: 'Bookings close once.',
          },
        ],
      },
    ],
  } as never;

  it('shows each entity, its fields in plain words, and each rule with its message, read-only', () => {
    render(<DataModelView model={model} />);
    expect(screen.getByText('2 entities')).toBeInTheDocument();
    expect(screen.getByText('A room people book.')).toBeInTheDocument();
    expect(screen.getByText('Name: text, required, up to 60 characters.')).toBeInTheDocument();
    expect(screen.getByText('Room: an item from Room, required.')).toBeInTheDocument();
    expect(screen.getByText(/Bookings close once\./)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('a prepared change with several files', () => {
  const current = [
    { path: 'src/App.tsx', content: 'old app' },
    { path: 'src/old.ts', content: 'moved bytes' },
    { path: 'src/gone.ts', content: 'removed' },
    { path: 'src/same.ts', content: 'untouched' },
  ];

  it('lists every added, modified, deleted and renamed file, and keeps the promotion untouched', () => {
    const promotion = {
      diff: {
        files: [
          { path: 'src/App.tsx', baseSha256: 'a', currentSha256: 'b', content: 'new app' },
          { path: 'src/new.ts', baseSha256: null, currentSha256: 'c', content: 'fresh' },
          { path: 'src/gone.ts', baseSha256: 'd', currentSha256: null, content: null },
          {
            path: 'src/moved.ts',
            baseSha256: null,
            currentSha256: 'hash-of-moved',
            content: 'moved bytes',
          },
          { path: 'src/old.ts', baseSha256: 'hash-of-moved', currentSha256: null, content: null },
          { path: 'src/same.ts', baseSha256: 'e', currentSha256: 'e', content: 'untouched' },
        ],
      },
    };
    const prepared = preparedSourceChangeFrom({ data: { promotion } }, current);
    expect(prepared?.summary).toBe('Product Pal prepared changes to 4 files.');
    // Files are listed in path order, whatever their kind.
    expect(prepared?.files.map((file) => [file.kind, file.path])).toEqual([
      ['modified', 'src/App.tsx'],
      ['deleted', 'src/gone.ts'],
      ['renamed', 'src/moved.ts'],
      ['added', 'src/new.ts'],
    ]);
    expect(prepared?.files[0]).toMatchObject({ before: 'old app', after: 'new app' });
    expect(prepared?.files[1]).toMatchObject({ before: 'removed', after: '' });
    expect(prepared?.files[2]).toMatchObject({
      from: 'src/old.ts',
      before: 'moved bytes',
      after: 'moved bytes',
    });
    expect(prepared?.files[3]).toMatchObject({ before: '', after: 'fresh' });
    expect(prepared?.promotion).toBe(promotion);
  });

  it('offers a prepared change only while the app is at the revision it was prepared from', () => {
    const change = { promotion: { baseWorkingRevision: 1 } };
    expect(isChangeStillOpen(change, 1)).toBe(true);
    // Product Pal applied it itself, so the app moved on and nothing is left to decide.
    expect(isChangeStillOpen(change, 2)).toBe(false);
    expect(isChangeStillOpen(change, undefined)).toBe(true);
  });

  it('names one file in the summary when only one changed, and shows nothing when nothing changed', () => {
    const one = preparedSourceChangeFrom(
      {
        data: {
          promotion: {
            diff: {
              files: [
                { path: 'src/App.tsx', baseSha256: 'a', currentSha256: 'b', content: 'changed' },
              ],
            },
          },
        },
      },
      current,
    );
    expect(one?.summary).toBe('Product Pal prepared a change to src/App.tsx.');
    expect(
      preparedSourceChangeFrom(
        {
          data: {
            promotion: {
              diff: {
                files: [
                  {
                    path: 'src/same.ts',
                    baseSha256: 'e',
                    currentSha256: 'e',
                    content: 'untouched',
                  },
                ],
              },
            },
          },
        },
        current,
      ),
    ).toBeNull();
    expect(preparedSourceChangeFrom({ data: {} }, current)).toBeNull();
  });
});
