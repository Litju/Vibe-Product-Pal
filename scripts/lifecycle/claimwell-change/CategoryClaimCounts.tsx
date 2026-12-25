import { useEffect, useState } from 'react';
import { api, messageOf, onDataChanged, categoryLabel } from '../api';
import { ErrorMessage, StatusMessage } from './Feedback';

type State =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly rows: readonly { id: number; label: string; count: number }[];
    };

/** How many claims each category has, among those the person may see. A rejected claim does not count. */
export function CategoryClaimCounts() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const again = () => setVersion((value) => value + 1);
    const stops = [onDataChanged('categories', again), onDataChanged('claims', again)];
    return () => stops.forEach((stop) => stop());
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const categories = await api.categories.list({ limit: 200 }, controller.signal);
      const rows = await Promise.all(
        categories.items.map(async (category) => {
          const category_id = String(category.id);
          const all = await api.claims.list({ category_id, limit: 1 }, controller.signal);
          const rejected = await api.claims.list(
            { category_id, status: 'rejected', limit: 1 },
            controller.signal,
          );
          return {
            id: category.id,
            label: categoryLabel(category),
            count: all.total - rejected.total,
          };
        }),
      );
      setState({ status: 'ready', rows });
    };
    load().catch((error: unknown) => {
      if (!controller.signal.aborted) setState({ status: 'error', message: messageOf(error) });
    });
    return () => controller.abort();
  }, [version]);
  return (
    <section aria-labelledby="claim-counts-title">
      <h2 id="claim-counts-title">Claims per category</h2>
      {state.status === 'loading' ? <StatusMessage>Counting claims…</StatusMessage> : null}
      {state.status === 'error' ? (
        <ErrorMessage message={state.message} onRetry={() => setVersion((value) => value + 1)} />
      ) : null}
      {state.status === 'ready' && state.rows.length === 0 ? <p>No categories yet.</p> : null}
      {state.status === 'ready' && state.rows.length > 0 ? (
        <ul>
          {state.rows.map((row) => (
            <li key={row.id}>{row.label + ': ' + String(row.count)}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
