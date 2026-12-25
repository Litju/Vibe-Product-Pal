import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BRIEF_LINE_IDS,
  applyDiscoveryChanges,
  type DiscoveryChange,
  type DiscoveryStamp,
  type ProductDiscovery,
} from '@vibeproductpal/domain';
import { ConfirmationReview } from '../../src/product/components/ConfirmationReview';
import { PlanItems } from '../../src/product/studio/PlanItems';
import type {
  BrainstormArenaSession,
  BrainstormPayload,
  BrainstormSessionSnapshot,
} from '../../src/product/studio/arena-sessions';

afterEach(() => cleanup());

const user: DiscoveryStamp = {
  authority: 'user',
  why: '',
  at: '2026-12-23T10:00:00.000Z',
  revision: 2,
};
const pal: DiscoveryStamp = { ...user, authority: 'product-pal' };
const change = (
  current: ProductDiscovery | undefined,
  ...changes: readonly DiscoveryChange[]
): ProductDiscovery => {
  const result = applyDiscoveryChanges(current, changes, { lineIds: BRIEF_LINE_IDS });
  if (!result.ok) throw new Error(result.error.message);
  return result.value.discovery;
};
const discovery = change(
  change(
    undefined,
    { type: 'add', kind: 'requirement', content: { text: 'Lend a tool' }, stamp: user },
    { type: 'add', kind: 'requirement', content: { text: 'Remind people' }, stamp: pal },
    { type: 'add', kind: 'requirement', content: { text: 'Sell tools' }, stamp: pal },
    {
      type: 'add',
      kind: 'criterion',
      content: { text: 'It shows who has it', links: ['req-001'] },
      stamp: user,
    },
  ),
  {
    type: 'revise',
    id: 'req-001',
    content: { text: 'Lend for 14 days' },
    stamp: { ...user, why: 'Loans need an end' },
  },
  { type: 'retire', id: 'req-003', stamp: { ...user, why: 'Not a shop' } },
);
const payload = (items: ProductDiscovery | undefined = discovery): BrainstormPayload => ({
  decisions: BRIEF_LINE_IDS.map((id) => ({
    id,
    label: id,
    value: 'Written',
    status: 'Confirmed',
    lineage: [],
  })),
  directions: [],
  unresolvedItems: [],
  contradictions: [],
  ...(items === undefined ? {} : { discovery: items }),
});
const show = (items?: ProductDiscovery) => {
  const applyDiscovery = vi.fn(() => ({ ok: true }));
  render(
    <PlanItems
      payload={items === undefined ? payload() : payload(items)}
      session={{ applyDiscovery } as unknown as BrainstormArenaSession}
    />,
  );
  return applyDiscovery;
};

describe('what is behind the brief', () => {
  it('shows each item with its version, who stands behind it, its past and its checks', () => {
    show();
    const lend = screen.getByRole('article', { name: 'req-001 Requirement' });
    expect(within(lend).getByText('req-001 · v2')).toBeInTheDocument();
    expect(within(lend).getByText('confirmed')).toBeInTheDocument();
    expect(within(lend).getByText('Lend for 14 days')).toBeInTheDocument();
    expect(
      within(lend).getByText('v1: Lend a tool Changed because: Loans need an end'),
    ).toBeInTheDocument();
    const checks = screen.getByRole('list', { name: 'How to tell that req-001 works' });
    expect(within(checks).getByText('It shows who has it')).toBeInTheDocument();
    expect(
      within(screen.getByRole('article', { name: 'req-002 Requirement' })).getByText(
        'proposed by Product Pal',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('req-003: Sell tools Removed because: Not a shop')).toBeInTheDocument();
  });

  it('sends the person’s own confirmation, change and removal', () => {
    const send = show();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm req-002' }));
    expect(send).toHaveBeenLastCalledWith({ change: [{ id: 'req-002', action: 'confirm' }] });
    expect(screen.queryByRole('button', { name: 'Confirm req-001' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove req-002' }));
    expect(send).toHaveBeenLastCalledWith({ change: [{ id: 'req-002', action: 'remove' }] });

    fireEvent.click(screen.getByRole('button', { name: 'Edit req-002' }));
    const form = screen.getByRole('form', { name: 'Edit req-002' });
    fireEvent.change(within(form).getByLabelText('When'), { target: { value: 'later' } });
    fireEvent.change(within(form).getByLabelText('Why it changes'), {
      target: { value: 'Too much at once' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Save' }));
    expect(send).toHaveBeenLastCalledWith({
      change: [
        {
          id: 'req-002',
          action: 'revise',
          text: 'Remind people',
          type: 'functional',
          priority: 'should',
          scope: 'later',
          links: [],
          why: 'Too much at once',
        },
      ],
    });
  });

  it('adds a check to its requirement', () => {
    const send = show();
    fireEvent.click(screen.getAllByRole('button', { name: 'Add a check' })[0]!);
    fireEvent.change(screen.getByRole('textbox', { name: 'Check' }), {
      target: { value: 'After 14 days it is marked late' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(send).toHaveBeenLastCalledWith({
      add: [
        {
          kind: 'criterion',
          text: 'After 14 days it is marked late',
          priority: 'must',
          links: ['req-001'],
        },
      ],
    });
  });

  it('records a contradiction only with both sides named', () => {
    const send = show();
    fireEvent.change(screen.getByLabelText('Add to the plan'), {
      target: { value: 'contradiction' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Contradiction' }), {
      target: { value: 'Both cannot hold' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Lend for 14 days' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Remind people' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(send).toHaveBeenLastCalledWith({
      add: [{ kind: 'contradiction', text: 'Both cannot hold', links: ['req-001', 'req-002'] }],
    });
  });
});

describe('reviewing the plan', () => {
  const review = (items: ProductDiscovery | undefined) => {
    const onAccept = vi.fn();
    render(
      <ConfirmationReview
        snapshot={{ payload: payload(items) } as BrainstormSessionSnapshot}
        onBack={() => undefined}
        onAccept={onAccept}
      />,
    );
    return onAccept;
  };

  it('names what is proposed and what is weak, and lets the person accept it', () => {
    const onAccept = review(discovery);
    expect(screen.getByText('req-002 · proposed')).toBeInTheDocument();
    expect(screen.getByText(/nothing says how to tell that it works/u)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Save plan' }));
    expect(onAccept).toHaveBeenCalledTimes(1);
  });

  it('does not save a plan that contradicts itself', () => {
    review(
      change(discovery, {
        type: 'add',
        kind: 'contradiction',
        content: { text: 'Both cannot hold', links: ['req-001', 'req-002'] },
        stamp: user,
      }),
    );
    expect(screen.getByRole('alert')).toHaveTextContent('Settle this before saving');
    expect(screen.getByRole('button', { name: 'Save plan' })).toBeDisabled();
  });

  it('looks as it always did for a plan saved before requirements existed', () => {
    render(
      <ConfirmationReview
        snapshot={
          {
            payload: { ...payload(), discovery: undefined },
          } as unknown as BrainstormSessionSnapshot
        }
        onBack={() => undefined}
        onAccept={() => undefined}
      />,
    );
    expect(screen.getByText('Nothing is left open.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
