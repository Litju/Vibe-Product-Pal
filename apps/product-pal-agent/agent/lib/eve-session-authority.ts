import { neonConfig, Pool } from '@neondatabase/serverless';
import WebSocket from 'ws';

type EveBindingLookup = {
  readonly query: <Row>(
    sql: string,
    values?: readonly unknown[],
  ) => Promise<{ readonly rows: readonly Row[] }>;
};

type BindingRow = { readonly principal_subject: string };

let bindingRepository: EveBindingLookup | undefined;
let bindingRepositoryUrl: string | undefined;

const durableBindingRepository = (): EveBindingLookup | null => {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl === undefined || databaseUrl.length === 0) return null;
  if (bindingRepository === undefined || bindingRepositoryUrl !== databaseUrl) {
    if (neonConfig.webSocketConstructor === undefined) neonConfig.webSocketConstructor = WebSocket;
    const pool = new Pool({ connectionString: databaseUrl });
    bindingRepository = {
      query: async <Row>(sql: string, values: readonly unknown[] = []) => {
        const result = (await pool.query(sql, [...values])) as unknown as {
          rows: readonly Row[];
        };
        return { rows: result.rows };
      },
    };
    bindingRepositoryUrl = databaseUrl;
  }
  return bindingRepository ?? null;
};

/** Extracts the durable Eve session id from /session/:id and /session/:id/* routes. */
export const eveSessionIdFromRequest = (request: Request): string | null => {
  try {
    const segments = new URL(request.url).pathname
      .split('/')
      .filter((segment) => segment.length > 0);
    const sessionIndex = segments.findIndex(
      (segment) => segment === 'session' || segment === 'sessions',
    );
    const candidate = sessionIndex < 0 ? undefined : segments[sessionIndex + 1];
    if (candidate === undefined || candidate === 'stream') return null;
    return decodeURIComponent(candidate);
  } catch {
    return null;
  }
};

/**
 * Whether a durable record of who owns which Eve session exists at all.
 *
 * The hosted product has one: many accounts share one deployment, so every
 * session-scoped request has to be checked against a binding table. A local
 * single-owner host has none, and never will -- there is no second principal
 * for a session to belong to. Distinguishing "the check said no" from "there
 * is nothing to check" is what stops the second host failing closed on a
 * question that does not apply to it.
 */
export const hasDurableSessionBindingAuthority = (): boolean => durableBindingRepository() !== null;

export const isEveSessionOwnedBy = async (
  sessionId: string,
  principalSubject: string,
): Promise<boolean> => {
  const repository = durableBindingRepository();
  if (repository === null || sessionId.trim().length === 0 || principalSubject.trim().length === 0)
    return false;
  try {
    const result = await repository.query<BindingRow>(
      `SELECT binding.principal_subject
         FROM vpp_eve_session_bindings AS binding
         JOIN vpp_project_members AS member
           ON member.project_id = binding.project_id
          AND member.user_subject = binding.principal_subject
        WHERE binding.eve_session_id = $1
          AND binding.principal_subject = $2`,
      [sessionId, principalSubject],
    );
    return result.rows.length > 0 && result.rows[0]?.principal_subject === principalSubject;
  } catch {
    return false;
  }
};
