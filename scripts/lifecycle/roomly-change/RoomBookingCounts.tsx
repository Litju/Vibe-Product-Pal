import { useEffect, useState } from 'react';
import { api, messageOf, onDataChanged, roomLabel } from '../api';
import { ErrorMessage, StatusMessage } from './Feedback';

type State =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly rows: readonly { id: number; label: string; count: number }[];
    };

/** How many bookings each room has. A cancelled booking no longer holds the room. */
export function RoomBookingCounts() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const again = () => setVersion((value) => value + 1);
    const stops = [onDataChanged('rooms', again), onDataChanged('bookings', again)];
    return () => stops.forEach((stop) => stop());
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const rooms = await api.rooms.list({ limit: 200 }, controller.signal);
      const rows = await Promise.all(
        rooms.items.map(async (room) => {
          const room_id = String(room.id);
          const all = await api.bookings.list({ room_id, limit: 1 }, controller.signal);
          const cancelled = await api.bookings.list(
            { room_id, status: 'cancelled', limit: 1 },
            controller.signal,
          );
          return { id: room.id, label: roomLabel(room), count: all.total - cancelled.total };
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
    <section aria-labelledby="booking-counts-title">
      <h2 id="booking-counts-title">Bookings per room</h2>
      {state.status === 'loading' ? <StatusMessage>Counting bookings…</StatusMessage> : null}
      {state.status === 'error' ? (
        <ErrorMessage message={state.message} onRetry={() => setVersion((value) => value + 1)} />
      ) : null}
      {state.status === 'ready' && state.rows.length === 0 ? <p>No rooms yet.</p> : null}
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
