'use client';

import React, { useEffect, useRef, useState, type FormEvent } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import { CircleAlert, FingerprintPattern, LoaderCircle, LogOut, Plus, X } from 'lucide-react';
import { authClient } from './auth-client';
import { BrandMark, Rosette } from '../product/components/atelier/Atelier';

type AuthAction = 'email' | 'signup' | 'google';
type AuthMode = 'signin' | 'signup';

const socialErrorMessage = (provider: 'Google' | 'GitHub'): string =>
  `${provider} sign-in could not be completed. Try again or use email and password.`;

const emailErrorMessage =
  'We could not sign you in. Check your email and password, then try again.';

const signUpErrorMessage =
  'We could not create that account. Check your details or ask the owner for access.';

const signUpSuccessMessage =
  'Check your email to verify your account. You can sign in after confirmation.';

const passkeyErrorMessage = 'Passkey setup could not be completed. Try again.';

const startErrorMessage = 'Sign-in could not be completed. Try again or use email and password.';

const isErrorResult = (result: { readonly error: unknown }): boolean => result.error !== null;

export const AuthScreen = () => {
  const [mode, setMode] = useState<AuthMode>('signin');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState<AuthAction | null>(null);
  const busyRef = useRef<AuthAction | null>(null);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (!query.has('error') && !query.has('error_description')) return;
    setMessage(startErrorMessage);
    query.delete('error');
    query.delete('error_description');
    const queryString = query.toString();
    window.history.replaceState(
      window.history.state,
      document.title,
      `${window.location.pathname}${queryString.length > 0 ? `?${queryString}` : ''}${window.location.hash}`,
    );
  }, []);

  const run = async (
    action: AuthAction,
    request: () => Promise<{ readonly error: unknown }>,
    onSuccess?: () => void,
  ) => {
    if (busyRef.current !== null) return;
    busyRef.current = action;
    setBusy(action);
    setMessage(null);
    try {
      const result = await request();
      if (!isErrorResult(result)) {
        onSuccess?.();
        return;
      }
      setMessage(
        action === 'email'
          ? emailErrorMessage
          : action === 'signup'
            ? signUpErrorMessage
            : socialErrorMessage('Google'),
      );
    } catch {
      setMessage(
        action === 'email'
          ? emailErrorMessage
          : action === 'signup'
            ? signUpErrorMessage
            : socialErrorMessage('Google'),
      );
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };

  const signInWithEmail = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mode === 'signin') {
      void run('email', () => authClient.signIn.email({ email, password }));
      return;
    }
    if (password !== passwordConfirmation) {
      setMessage('Passwords do not match.');
      return;
    }
    void run(
      'signup',
      () => authClient.signUp.email({ name, email, password, callbackURL: '/' }),
      () => {
        setMessage(signUpSuccessMessage);
        setPassword('');
        setPasswordConfirmation('');
      },
    );
  };

  const selectMode = (nextMode: AuthMode) => {
    if (busyRef.current !== null) return;
    setMode(nextMode);
    setMessage(null);
    setPassword('');
    setPasswordConfirmation('');
  };

  const mismatch = message === 'Passwords do not match.';
  return (
    <main className="auth-screen">
      <div className="auth-backdrop" aria-hidden="true">
        <Rosette states={AUTH_ROSETTE} r={330} inner={0.985} label={false} />
      </div>
      <header className="auth-masthead">
        <span className="brand-lockup">
          <BrandMark />
        </span>
        <span className="wordmark">
          Vibe<span>Product</span>Pal
        </span>
        <span className="auth-journey" aria-hidden="true">
          Plan · Structure · Design · Preview · Export
        </span>
      </header>
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-brand-mark" aria-hidden="true">
          <BrandMark size={40} />
        </div>
        <p className="auth-eyebrow overline">Private alpha</p>
        <h1 id="auth-title">Welcome to VibeProductPal</h1>
        <p className="auth-intro">Sign in or create an approved account to continue.</p>

        <div className="auth-mode-switch segmented" role="group" aria-label="Email account action">
          <button
            type="button"
            aria-pressed={mode === 'signin'}
            onClick={() => selectMode('signin')}
            disabled={busy !== null}
          >
            Sign in
          </button>
          <button
            type="button"
            aria-pressed={mode === 'signup'}
            onClick={() => selectMode('signup')}
            disabled={busy !== null}
          >
            Create account
          </button>
        </div>

        <div className="auth-provider-grid" aria-label="Social sign-in options">
          <button
            type="button"
            className="auth-provider-button"
            aria-label="Continue with Google"
            disabled={busy !== null}
            onClick={() =>
              void run('google', () => authClient.signIn.social({ provider: 'google' }))
            }
          >
            <span aria-hidden="true" className="auth-provider-glyph">
              G
            </span>
            {busy === 'google' ? 'Opening Google…' : 'Continue with Google'}
          </button>
        </div>

        <div className="auth-divider" role="separator">
          <span>or with email</span>
        </div>

        <form
          className="auth-form"
          onSubmit={signInWithEmail}
          aria-label={mode === 'signin' ? 'Sign in' : 'Create account'}
          aria-busy={busy !== null}
        >
          {mode === 'signup' ? (
            <div className="field">
              <label htmlFor="auth-name">Name</label>
              <input
                id="auth-name"
                type="text"
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
                disabled={busy !== null}
              />
            </div>
          ) : null}
          <div className="field">
            <label htmlFor="auth-email">Email</label>
            <input
              id="auth-email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
              disabled={busy !== null}
            />
          </div>
          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              minLength={8}
              required
              disabled={busy !== null}
            />
          </div>
          {mode === 'signup' ? (
            <div className="field">
              <label htmlFor="auth-password-confirmation">Confirm password</label>
              <input
                id="auth-password-confirmation"
                type="password"
                autoComplete="new-password"
                value={passwordConfirmation}
                onChange={(event) => setPasswordConfirmation(event.target.value)}
                minLength={8}
                required
                disabled={busy !== null}
                aria-invalid={mismatch}
                aria-describedby={mismatch ? 'auth-mismatch' : undefined}
              />
              {mismatch ? (
                <p id="auth-mismatch" className="field-error" role="alert">
                  <CircleAlert aria-hidden="true" />
                  {message}
                </p>
              ) : null}
            </div>
          ) : null}
          <button
            type="submit"
            className="button button-accent button-lg button-block auth-submit-button"
            disabled={busy !== null}
            aria-label={mode === 'signin' ? 'Sign in with email' : 'Create account with email'}
          >
            {busy === 'email' || busy === 'signup' ? (
              <LoaderCircle className="is-spinning" aria-hidden="true" />
            ) : null}
            {mode === 'signin'
              ? busy === 'email'
                ? 'Signing in…'
                : 'Sign in'
              : busy === 'signup'
                ? 'Creating account…'
                : 'Create account'}
          </button>
        </form>

        {message === null || mismatch ? null : (
          <p
            className={`auth-status${message === signUpSuccessMessage ? '' : ' auth-status-error'}`}
            role={message === signUpSuccessMessage ? 'status' : 'alert'}
            aria-live="polite"
          >
            {message === signUpSuccessMessage ? null : <CircleAlert aria-hidden="true" />}
            {message}
          </p>
        )}
        <p className="auth-footnote">Access is limited to approved private-alpha accounts.</p>
      </section>
    </main>
  );
};

const AUTH_ROSETTE = Array.from({ length: 8 }, () => 'open' as const);

export type AuthenticatedWebUser = {
  readonly id: string;
  readonly email: string;
  readonly name: string;
};

export const AccountSecurityPanel = ({
  user,
  onClose,
  onSignOut,
}: {
  readonly user: AuthenticatedWebUser | null;
  readonly onClose: () => void;
  /** Hosted accounts can sign out from here; a local owner has nothing to leave. */
  readonly onSignOut?: () => void;
}) => {
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const busyRef = useRef(false);

  useEffect(() => {
    if (user === null) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [onClose, user]);

  if (user === null) return null;

  const addPasskey = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const result = await authClient.passkey.addPasskey({ name: 'VibeProductPal passkey' });
      setMessage(isErrorResult(result) ? passkeyErrorMessage : 'Passkey added to your account.');
    } catch {
      setMessage(passkeyErrorMessage);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="auth-security-backdrop" />
        <Dialog.Viewport className="auth-security-viewport">
          <Dialog.Popup
            className="auth-security-dialog"
            aria-labelledby="account-security-title"
            aria-describedby="account-security-description"
          >
            <div className="auth-security-header">
              <div>
                <p className="auth-eyebrow overline">Account</p>
                <h2 id="account-security-title" className="dialog-title">
                  Security
                </h2>
              </div>
              <button
                ref={closeButtonRef}
                type="button"
                className="icon-button auth-close-button"
                onClick={onClose}
                aria-label="Close account security"
              >
                <X aria-hidden="true" />
              </button>
            </div>
            <p id="account-security-description" className="auth-security-copy">
              Add a passkey for faster, phishing-resistant sign-in on this account.
            </p>
            <div className="auth-security-row">
              <span className="auth-security-icon" aria-hidden="true">
                <FingerprintPattern />
              </span>
              <div>
                <strong>Passkeys</strong>
                <span>Use your device or password manager.</span>
              </div>
              <button
                type="button"
                className="button button-sm"
                onClick={() => void addPasskey()}
                disabled={busy}
              >
                {busy ? (
                  <LoaderCircle className="is-spinning" aria-hidden="true" />
                ) : (
                  <Plus aria-hidden="true" />
                )}
                {busy ? 'Adding…' : 'Add a passkey'}
              </button>
            </div>
            {message === null ? null : (
              <p className="auth-status" role="status" aria-live="polite">
                {message}
              </p>
            )}
            {onSignOut === undefined ? null : (
              <div className="auth-security-footer">
                <button type="button" className="button button-quiet button-sm" onClick={onSignOut}>
                  <LogOut aria-hidden="true" />
                  Sign out
                </button>
              </div>
            )}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
