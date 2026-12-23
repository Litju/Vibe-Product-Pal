import { useEffect, useState } from 'react';
import { api, messageOf, onDataChanged, patientLabel } from '../api';
import { ErrorMessage, StatusMessage } from './Feedback';

type State =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready';
      readonly rows: readonly { id: number; label: string; count: number }[];
    };

/** How many exercises each patient was given. */
export function PatientExerciseCounts() {
  const [state, setState] = useState<State>({ status: 'loading' });
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const again = () => setVersion((value) => value + 1);
    const stops = [onDataChanged('patients', again), onDataChanged('assignments', again)];
    return () => stops.forEach((stop) => stop());
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const load = async () => {
      const patients = await api.patients.list({ limit: 200 }, controller.signal);
      const rows = await Promise.all(
        patients.items.map(async (patient) => {
          const assigned = await api.assignments.list(
            { patient_id: String(patient.id), limit: 1 },
            controller.signal,
          );
          return { id: patient.id, label: patientLabel(patient), count: assigned.total };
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
    <section aria-labelledby="exercise-counts-title">
      <h2 id="exercise-counts-title">Exercises per patient</h2>
      {state.status === 'loading' ? <StatusMessage>Counting exercises…</StatusMessage> : null}
      {state.status === 'error' ? (
        <ErrorMessage message={state.message} onRetry={() => setVersion((value) => value + 1)} />
      ) : null}
      {state.status === 'ready' && state.rows.length === 0 ? <p>No patients yet.</p> : null}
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
