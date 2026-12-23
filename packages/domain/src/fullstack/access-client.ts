import type { SystemAccess } from '../system-access';
import { literal } from './client-util';

/**
 * The client half of an access contract: sign-up, sign-in, invitations, members and account.
 * The files that do not depend on the model are written as they are generated.
 */

const SESSION_TS = String.raw`import { useSyncExternalStore } from 'react';
import { onSignedOut, request } from '../api';
import type { Role } from './permissions';

/** Who is signed in, as the server last said, and the requests that change it. */
export interface Session {
  readonly user: { readonly id: number; readonly name: string; readonly email: string };
  readonly organization: { readonly id: number; readonly name: string };
  readonly role: Role;
}

export interface Member {
  readonly id: number;
  readonly user_id: number;
  readonly name: string;
  readonly email: string;
  readonly role: Role;
}

export interface Invitation {
  readonly id: number;
  readonly email: string;
  readonly role: Role;
  readonly status: 'pending' | 'accepted' | 'cancelled' | 'expired';
  readonly expires_at: string;
}

/** undefined until the server has answered, null for a visitor. */
let current: Session | null | undefined;
const listeners = new Set<() => void>();

export function setSession(session: Session | null): void {
  current = session;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const useSession = (): Session | null | undefined => useSyncExternalStore(subscribe, () => current);

// Any request may find out that the session has ended, for example after a role change.
onSignedOut(() => setSession(null));

const readSession = () => request<{ session: Session | null }>('GET', '/auth/session').then(({ session }) => session);

export const loadSession = (): Promise<void> => readSession().then(setSession);

/** A browser may refuse the cookie inside a frame. Then the sign-in worked but nothing after it would. */
const enter = async (signedIn: Promise<Session>): Promise<void> => {
  await signedIn;
  const session = await readSession();
  if (session === null)
    throw new Error('Your browser did not keep the sign-in. This happens when the app is shown inside another page. Open it in its own tab.');
  setSession(session);
};

type Fields = Readonly<Record<string, string>>;
interface List<T> {
  readonly items: readonly T[];
}

export const auth = {
  register: (body: Fields) => enter(request<Session>('POST', '/auth/register', { body })),
  signIn: (body: Fields) => enter(request<Session>('POST', '/auth/sign-in', { body })),
  accept: (body: Fields) => enter(request<Session>('POST', '/auth/invitations/accept', { body })),
  inspect: (token: string) =>
    request<{ organization_name: string; email: string }>('POST', '/auth/invitations/inspect', { body: { token } }),
  signOut: (everywhere = false) =>
    request<void>('POST', everywhere ? '/auth/sign-out-everywhere' : '/auth/sign-out', { body: {} }).then(() => setSession(null)),
  changePassword: (body: Fields) => request<void>('POST', '/auth/password', { body }),
  members: () => request<List<Member>>('GET', '/auth/members'),
  setRole: (id: number, role: Role) => request<unknown>('PATCH', '/auth/members/' + id, { body: { role } }),
  removeMember: (id: number) => request<void>('DELETE', '/auth/members/' + id),
  invitations: () => request<List<Invitation>>('GET', '/auth/invitations'),
  invite: (email: string, role: Role) =>
    request<Invitation & { readonly token: string }>('POST', '/auth/invitations', { body: { email, role } }),
  cancelInvitation: (id: number) => request<void>('DELETE', '/auth/invitations/' + id),
};
`;

const AUTH_FORM_TSX = String.raw`import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError, messageOf } from '../api';
import { ErrorMessage } from '../components/Feedback';

export interface AuthField {
  readonly name: string;
  readonly label: string;
  readonly type: 'text' | 'email' | 'password';
  readonly autoComplete: string;
  readonly hint?: string;
}

/** A form that keeps what was typed when it is refused, and shows the server's message at the field. */
export function AuthForm({
  id,
  fields,
  submitLabel,
  onSubmit,
  children,
}: {
  readonly id: string;
  readonly fields: readonly AuthField[];
  readonly submitLabel: string;
  readonly onSubmit: (values: Readonly<Record<string, string>>) => Promise<void>;
  readonly children?: ReactNode;
}) {
  const uid = useId();
  const [values, setValues] = useState<Readonly<Record<string, string>>>({});
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const inputs = useRef<Record<string, HTMLInputElement | null>>({});

  const show = (found: Readonly<Record<string, string>>): void => {
    setErrors(found);
    const first = fields.find((field) => found[field.name] !== undefined);
    if (first !== undefined) inputs.current[first.name]?.focus();
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setFormError(null);
    const empty = fields.filter((field) => (values[field.name] ?? '').trim() === '');
    show(Object.fromEntries(empty.map((field) => [field.name, field.label + ' is required.'])));
    if (empty.length > 0) return;
    setPending(true);
    try {
      await onSubmit(Object.fromEntries(fields.map((field) => [field.name, values[field.name] ?? ''])));
      setValues({});
    } catch (error) {
      if (error instanceof ApiError)
        show(Object.fromEntries(fields.flatMap(({ name, label }) => (error.fields[name] === undefined ? [] : [[name, label + ' ' + error.fields[name] + '.']]))));
      setFormError(messageOf(error));
    } finally {
      setPending(false);
    }
  }

  return (
    <form data-form={id} className="entity-form" noValidate onSubmit={submit}>
      {fields.map((field) => {
        const inputId = uid + '-' + field.name;
        const error = errors[field.name];
        const describedBy = [field.hint === undefined ? '' : inputId + '-hint', error === undefined ? '' : inputId + '-error'].join(' ').trim();
        return (
          <div key={field.name} className="field">
            <label htmlFor={inputId}>{field.label}</label>
            {field.hint === undefined ? null : <p id={inputId + '-hint'} className="hint">{field.hint}</p>}
            <input
              id={inputId}
              className="input"
              type={field.type}
              autoComplete={field.autoComplete}
              value={values[field.name] ?? ''}
              required
              ref={(element) => {
                inputs.current[field.name] = element;
              }}
              aria-invalid={error === undefined ? undefined : true}
              aria-describedby={describedBy === '' ? undefined : describedBy}
              onChange={(event) => setValues((previous) => ({ ...previous, [field.name]: event.target.value }))}
            />
            {error === undefined ? null : <p id={inputId + '-error'} className="field-error">{error}</p>}
          </div>
        );
      })}
      {children}
      {formError === null ? null : <ErrorMessage message={formError} />}
      <div className="actions">
        <button type="submit" className="button primary" disabled={pending}>
          {pending ? 'One moment…' : submitLabel}
        </button>
      </div>
    </form>
  );
}

export const EMAIL: AuthField = { name: 'email', label: 'Email', type: 'email', autoComplete: 'username' };
export const NAME: AuthField = { name: 'name', label: 'Your name', type: 'text', autoComplete: 'name' };
export const NEW_PASSWORD: AuthField = {
  name: 'password',
  label: 'Password',
  type: 'password',
  autoComplete: 'new-password',
  hint: 'At least 12 characters.',
};
`;

const GATE_TSX = String.raw`import { useEffect, useState, type ReactNode } from 'react';
import { messageOf } from '../api';
import { AppLink } from '../components/AppLink';
import { ErrorMessage, StatusMessage } from '../components/Feedback';
import { navigateTo, useLocation } from '../router';
import { AuthForm, EMAIL, NAME, NEW_PASSWORD } from './AuthForm';
import { auth, loadSession, useSession } from './session';

/** Leaves the account screens after a sign-in. Any other address stays, so a saved link still opens. */
const goOn = (): void => {
  if (window.location.pathname.startsWith('/auth/')) navigateTo('/', 'replace');
};

function Panel({ product, title, children }: { product: string; title: string; children: ReactNode }) {
  useEffect(() => {
    document.title = title + ' · ' + product;
  }, [title, product]);
  return (
    <div className="app">
      <header className="app-bar">
        <span className="app-brand">{product}</span>
      </header>
      <main id="main" tabIndex={-1} className="auth-panel">
        <h1>{title}</h1>
        {children}
      </main>
    </div>
  );
}

function SignIn({ product }: { product: string }) {
  return (
    <Panel product={product} title="Sign in">
      <AuthForm
        id="sign-in"
        fields={[EMAIL, { ...NEW_PASSWORD, autoComplete: 'current-password', hint: undefined }]}
        submitLabel="Sign in"
        onSubmit={(values) => auth.signIn(values).then(goOn)}
      />
      <p>
        New here? <AppLink to="/auth/sign-up">Create an organization</AppLink>
      </p>
      <p className="hint">
        To join an organization that exists, open the invitation link its administrator sent you. A
        forgotten password cannot be recovered in this app.
      </p>
    </Panel>
  );
}

function SignUp({ product }: { product: string }) {
  return (
    <Panel product={product} title="Create an organization">
      <p>You will be its administrator and can invite others.</p>
      <AuthForm
        id="sign-up"
        fields={[
          { name: 'organization_name', label: 'Organization', type: 'text', autoComplete: 'organization' },
          NAME,
          { ...EMAIL, hint: 'You sign in with it. The app does not check it and sends no email.' },
          NEW_PASSWORD,
        ]}
        submitLabel="Create account"
        onSubmit={(values) => auth.register(values).then(goOn)}
      />
      <p>
        Have an account? <AppLink to="/auth/sign-in">Sign in</AppLink>
      </p>
    </Panel>
  );
}

/** The token is behind the # of the link, which browsers do not send to any server. */
function Join({ product }: { product: string }) {
  const [token] = useState(() => window.location.hash.slice(1));
  const [invitation, setInvitation] = useState<{ readonly organization_name: string; readonly email: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const session = useSession();
  useEffect(() => {
    let active = true;
    auth.inspect(token).then(
      (found) => {
        if (active) setInvitation(found);
      },
      (problem: unknown) => {
        if (active) setError(messageOf(problem));
      },
    );
    return () => {
      active = false;
    };
  }, [token]);
  if (error !== null)
    return (
      <Panel product={product} title="Invitation">
        <ErrorMessage message={error} />
        <AppLink to="/" className="button">Go to the start page</AppLink>
      </Panel>
    );
  if (invitation === null)
    return (
      <Panel product={product} title="Invitation">
        <StatusMessage>Loading…</StatusMessage>
      </Panel>
    );
  return (
    <Panel product={product} title={'Join ' + invitation.organization_name}>
      <p>
        You were invited as <strong>{invitation.email}</strong>, which you will sign in with.
      </p>
      {session ? <p className="hint">You are signed in as {session.user.email}. Joining signs you out of it here.</p> : null}
      <AuthForm
        id="join"
        fields={[NAME, NEW_PASSWORD]}
        submitLabel="Join"
        onSubmit={(values) => auth.accept({ ...values, token }).then(goOn)}
      />
    </Panel>
  );
}

/** Shows the app only to someone who is signed in. The server refuses the data in any case. */
export function Gate({ product, children }: { product: string; children: ReactNode }) {
  const session = useSession();
  const { pathname } = useLocation();
  const [error, setError] = useState<string | null>(null);
  const load = () => {
    setError(null);
    loadSession().catch((problem: unknown) => setError(messageOf(problem)));
  };
  useEffect(() => {
    if (session === undefined) load();
  }, [session]);
  // Another tab may have signed in as someone else, or out.
  useEffect(() => {
    const check = () => {
      if (document.visibilityState === 'visible') loadSession().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);
  if (session === undefined)
    return (
      <Panel product={product} title={product}>
        {error === null ? <StatusMessage>Loading…</StatusMessage> : <ErrorMessage message={error} onRetry={load} />}
      </Panel>
    );
  if (pathname === '/auth/join') return <Join product={product} />;
  if (session === null)
    return pathname === '/auth/sign-up' ? <SignUp product={product} /> : <SignIn product={product} />;
  // Another person gets fresh screens, with nothing left over from the one before.
  return <div key={session.user.id + '-' + session.role}>{children}</div>;
}

export function AccountNav() {
  const session = useSession();
  const [error, setError] = useState<string | null>(null);
  if (!session) return null;
  return (
    <nav className="app-nav" aria-label="Account">
      {session.role === 'admin' ? <AppLink to="/auth/members">Members</AppLink> : null}
      <AppLink to="/auth/account">Account</AppLink>
      <button
        type="button"
        className="button"
        onClick={() => {
          setError(null);
          auth.signOut().catch((problem: unknown) => setError(messageOf(problem)));
        }}
      >
        Sign out
      </button>
      {error === null ? null : <span role="alert">{error}</span>}
    </nav>
  );
}
`;

const ACCOUNT_TSX = String.raw`import { useState } from 'react';
import { messageOf } from '../api';
import { ErrorMessage, StatusMessage } from '../components/Feedback';
import { AuthForm, NEW_PASSWORD } from './AuthForm';
import { ROLE_LABELS } from './permissions';
import { auth, useSession } from './session';

export function AccountPage() {
  const session = useSession();
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!session) return <StatusMessage>Signed out.</StatusMessage>;
  return (
    <main id="main" tabIndex={-1} className="auth-panel">
      <h1>Account</h1>
      <dl className="account-facts">
        <dt>Name</dt>
        <dd>{session.user.name}</dd>
        <dt>Email</dt>
        <dd>{session.user.email}</dd>
        <dt>Organization</dt>
        <dd>{session.organization.name}</dd>
        <dt>Role</dt>
        <dd>{ROLE_LABELS[session.role]}</dd>
      </dl>
      <h2>Change password</h2>
      <p className="hint">Every other place where you are signed in will be signed out.</p>
      <AuthForm
        id="password"
        fields={[
          { name: 'current_password', label: 'Current password', type: 'password', autoComplete: 'current-password' },
          { ...NEW_PASSWORD, name: 'new_password', label: 'New password' },
        ]}
        submitLabel="Change password"
        onSubmit={async (values) => {
          setSaved(false);
          await auth.changePassword(values);
          setSaved(true);
        }}
      />
      {saved ? <StatusMessage>Password changed.</StatusMessage> : null}
      <h2>Sessions</h2>
      {error === null ? null : <ErrorMessage message={error} />}
      <div className="actions">
        <button
          type="button"
          className="button"
          onClick={() => {
            setError(null);
            auth.signOut(true).catch((problem: unknown) => setError(messageOf(problem)));
          }}
        >
          Sign out everywhere
        </button>
      </div>
    </main>
  );
}
`;

const MEMBERS_TSX = String.raw`import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { messageOf } from '../api';
import { ErrorMessage, StatusMessage } from '../components/Feedback';
import { ROLE_LABELS, ROLES, type Role } from './permissions';
import { auth, useSession, type Invitation, type Member } from './session';

const RoleOptions = () => ROLES.map((role) => <option key={role} value={role}>{ROLE_LABELS[role]}</option>);

/** Members and invitations. The server decides who may use them; this page only shows what it says. */
export function MembersPage() {
  const session = useSession();
  return (
    <main id="main" tabIndex={-1} className="auth-panel auth-wide">
      <h1>Members</h1>
      {session?.role === 'admin' ? <Members /> : <p>Only an administrator can see the members.</p>}
    </main>
  );
}

function Members() {
  const uid = useId();
  const session = useSession();
  const [members, setMembers] = useState<readonly Member[] | null>(null);
  const [invitations, setInvitations] = useState<readonly Invitation[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmId, setConfirmId] = useState<number | null>(null);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role>('member');
  const [link, setLink] = useState<{ readonly url: string; readonly email: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const linkInput = useRef<HTMLInputElement | null>(null);
  const cancelButton = useRef<HTMLButtonElement | null>(null);

  const load = useCallback(async () => {
    try {
      const [people, sent] = await Promise.all([auth.members(), auth.invitations()]);
      setMembers(people.items);
      setInvitations(sent.items);
    } catch (problem) {
      setError(messageOf(problem));
    }
  }, []);
  useEffect(() => void load(), [load]);
  useEffect(() => {
    if (confirmId !== null) cancelButton.current?.focus();
  }, [confirmId]);

  async function change(work: () => Promise<unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await work();
      setConfirmId(null);
    } catch (problem) {
      setError(messageOf(problem));
    }
    await load();
    setBusy(false);
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCopied(false);
    setLink(null);
    void change(async () => {
      const created = await auth.invite(email, role);
      setLink({ url: window.location.origin + '/auth/join#' + created.token, email: created.email });
      setEmail('');
    });
  }

  async function copy() {
    linkInput.current?.select();
    try {
      await navigator.clipboard.writeText(link?.url ?? '');
      setCopied(true);
    } catch {
      // Not allowed here, for example inside a frame. The link is selected and can be copied by hand.
      setCopied(false);
    }
  }

  return (
    <>
      {error === null ? null : <ErrorMessage message={error} />}
      {members === null ? (
        <StatusMessage>Loading…</StatusMessage>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <caption className="visually-hidden">Members</caption>
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col"><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.id}>
                  <td data-label="Name">{member.name + (member.user_id === session?.user.id ? ' (you)' : '')}</td>
                  <td data-label="Email">{member.email}</td>
                  <td data-label="Role">
                    <select
                      aria-label={'Role of ' + member.name}
                      value={member.role}
                      disabled={busy}
                      onChange={(event) => void change(() => auth.setRole(member.id, event.target.value as Role))}
                    >
                      <RoleOptions />
                    </select>
                  </td>
                  <td data-label="Actions">
                    {confirmId === member.id ? (
                      <div className="confirm" role="group" aria-label={'Remove ' + member.name + '?'}>
                        <p>{'Remove ' + member.name + '? They lose access at once. What they added stays.'}</p>
                        <button type="button" className="button danger" disabled={busy} onClick={() => void change(() => auth.removeMember(member.id))}>Confirm removal</button>
                        <button type="button" className="button" ref={cancelButton} onClick={() => setConfirmId(null)}>Cancel</button>
                      </div>
                    ) : (
                      <button type="button" className="button danger" onClick={() => setConfirmId(member.id)}>
                        Remove<span className="visually-hidden"> {member.name}</span>
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2>Invite someone</h2>
      <p className="hint">You get a link to send yourself. The app sends no email.</p>
      <form data-form="invite" className="entity-form" onSubmit={invite}>
        <div className="field">
          <label htmlFor={uid + '-email'}>Email</label>
          <input id={uid + '-email'} className="input" type="email" autoComplete="off" required value={email} onChange={(event) => setEmail(event.target.value)} />
        </div>
        <div className="field">
          <label htmlFor={uid + '-role'}>Role</label>
          <select id={uid + '-role'} className="input" value={role} onChange={(event) => setRole(event.target.value as Role)}>
            <RoleOptions />
          </select>
        </div>
        <div className="actions">
          <button type="submit" className="button primary" disabled={busy}>Create link</button>
        </div>
      </form>
      {link === null ? null : (
        <div className="field" role="status">
          <label htmlFor={uid + '-link'}>{'Invitation link for ' + link.email}</label>
          <p className="hint">Copy it now. It is not shown again, works once, and lets whoever has it join.</p>
          <input id={uid + '-link'} className="input" readOnly ref={linkInput} value={link.url} onFocus={(event) => event.target.select()} />
          <div className="actions">
            <button type="button" className="button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy link'}</button>
          </div>
        </div>
      )}
      <h2>Invitations</h2>
      {invitations.length === 0 ? (
        <StatusMessage>No invitations yet.</StatusMessage>
      ) : (
        <div className="table-wrap">
          <table className="data-table">
            <caption className="visually-hidden">Invitations</caption>
            <thead>
              <tr>
                <th scope="col">Email</th>
                <th scope="col">Role</th>
                <th scope="col">Status</th>
                <th scope="col">Expires</th>
                <th scope="col"><span className="visually-hidden">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {invitations.map((invitation) => (
                <tr key={invitation.id}>
                  <td data-label="Email">{invitation.email}</td>
                  <td data-label="Role">{ROLE_LABELS[invitation.role]}</td>
                  <td data-label="Status">{invitation.status}</td>
                  <td data-label="Expires">{new Date(invitation.expires_at).toLocaleString()}</td>
                  <td data-label="Actions">
                    {invitation.status === 'pending' ? (
                      <button type="button" className="button" disabled={busy} onClick={() => void change(() => auth.cancelInvitation(invitation.id))}>
                        Cancel<span className="visually-hidden"> the invitation of {invitation.email}</span>
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
`;

const permissionsTs = (access: SystemAccess): string =>
  [
    "import { useSession } from './session';",
    '',
    '// Generated from the approved access rules. This only hides what the server would refuse anyway.',
    '',
    `export const ROLES = ${literal(access.roles.map(({ name }) => name))} as const;`,
    'export type Role = (typeof ROLES)[number];',
    `export const ROLE_LABELS: Readonly<Record<Role, string>> = ${literal(
      Object.fromEntries(access.roles.map(({ name, label }) => [name, label])),
    )};`,
    '',
    "type Operation = 'list' | 'read' | 'create' | 'update' | 'delete';",
    'interface Rule {',
    '  readonly allow: Readonly<Partial<Record<Operation, readonly Role[]>>>;',
    '  readonly ownRows?: { readonly roles: readonly Role[]; readonly operations: readonly Operation[] };',
    '  readonly guards?: readonly { readonly field: string; readonly values: readonly unknown[]; readonly roles: readonly Role[] }[];',
    '}',
    '',
    'const RULES: Readonly<Record<string, Rule>> = {',
    ...access.entities.map(
      ({ entity, allow, ownRows, guards }) =>
        `  ${entity}: ${literal({
          allow,
          ...(ownRows === undefined ? {} : { ownRows }),
          ...(guards === undefined
            ? {}
            : { guards: guards.map(({ field, values, roles }) => ({ field, values, roles })) }),
        })},`,
    ),
    '};',
    '',
    'export interface Permissions {',
    '  /** Whether the role may do this at all and, when a row is given, to that row. */',
    '  readonly can: (operation: Operation, row?: { readonly created_by: number }) => boolean;',
    '  readonly canSet: (field: string, value: unknown) => boolean;',
    '}',
    '',
    'export function usePermissions(entity: string): Permissions {',
    '  const session = useSession();',
    '  const rule = RULES[entity];',
    '  if (!session || rule === undefined) return { can: () => false, canSet: () => false };',
    '  const { role, user } = session;',
    '  const canSet = (field: string, value: unknown): boolean =>',
    '    (rule.guards ?? []).every((guard) => guard.field !== field || guard.roles.includes(role) || !guard.values.includes(value));',
    '  return {',
    '    canSet,',
    '    can: (operation, row) => {',
    '      if (!rule.allow[operation]?.includes(role)) return false;',
    "      if (row === undefined || operation === 'read') return true;",
    '      const own = rule.ownRows;',
    "      const limited = own?.roles.includes(role) === true && (own.operations.includes(operation) || own.operations.includes('read'));",
    '      if (limited && row.created_by !== user.id) return false;',
    '      const values = row as unknown as Readonly<Record<string, unknown>>;',
    '      return (rule.guards ?? []).every((guard) => canSet(guard.field, values[guard.field]));',
    '    },',
    '  };',
    '}',
    '',
  ].join('\n');

export const accessClientFiles = (
  access: SystemAccess,
): readonly { readonly path: string; readonly content: string }[] => [
  { path: 'src/auth/Account.tsx', content: ACCOUNT_TSX },
  { path: 'src/auth/AuthForm.tsx', content: AUTH_FORM_TSX },
  { path: 'src/auth/Gate.tsx', content: GATE_TSX },
  { path: 'src/auth/Members.tsx', content: MEMBERS_TSX },
  { path: 'src/auth/permissions.ts', content: permissionsTs(access) },
  { path: 'src/auth/session.ts', content: SESSION_TS },
];

export const ACCESS_CSS = `
.auth-panel {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  max-width: 32rem;
  margin: 0 auto;
  padding: clamp(12px, 4vw, 32px);
}

.auth-panel:focus {
  outline: none;
}

.auth-panel a {
  color: var(--vpp-text);
}

.auth-panel h1,
.auth-panel h2,
.auth-panel p {
  margin: 0;
}

.auth-wide {
  max-width: 64rem;
}

.account-facts {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 4px 16px;
  margin: 0;
}

.account-facts dt {
  color: var(--vpp-muted);
}

.account-facts dd {
  margin: 0;
}

.app-nav {
  align-items: center;
}
`;

/** The pages an app with accounts adds. A design cannot use the same addresses. */
export const ACCESS_ROUTE_PREFIX = '/auth/';
