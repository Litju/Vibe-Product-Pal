// @vitest-environment jsdom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const authMocks = vi.hoisted(() => ({
  email: vi.fn(),
  signUpEmail: vi.fn(),
  requestPasswordReset: vi.fn(),
  social: vi.fn(),
  addPasskey: vi.fn(),
  signOut: vi.fn(),
  useSession: vi.fn(),
}));

vi.mock('../src/client/auth-client', () => ({
  authClient: {
    signIn: {
      email: authMocks.email,
      social: authMocks.social,
    },
    signUp: {
      email: authMocks.signUpEmail,
    },
    requestPasswordReset: authMocks.requestPasswordReset,
    passkey: {
      addPasskey: authMocks.addPasskey,
    },
    signOut: authMocks.signOut,
    useSession: authMocks.useSession,
  },
}));

vi.mock('../src/client/web-vpp-shell', () => ({
  WebVppShell: ({ accountActions }: { accountActions?: React.ReactNode }) => (
    <>
      <div data-testid="vpp-workspace">Workspace</div>
      {accountActions}
    </>
  ),
}));

import { AccountSecurityPanel, AuthScreen } from '../src/client/auth-ux';
import { ProductionAuthGate } from '../src/client/auth-gate';

const user = userEvent.setup;

beforeEach(() => {
  authMocks.email.mockReset().mockResolvedValue({ error: null });
  authMocks.signUpEmail.mockReset().mockResolvedValue({ error: null });
  authMocks.requestPasswordReset.mockReset().mockResolvedValue({ error: null });
  authMocks.social.mockReset().mockResolvedValue({ error: null });
  authMocks.addPasskey.mockReset().mockResolvedValue({ error: null, data: {} });
  authMocks.signOut.mockReset().mockResolvedValue({ error: null });
  authMocks.useSession.mockReset();
  window.history.replaceState({}, '', '/');
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('auth UX', () => {
  it('GOOGLE_BUTTON_RENDERED exposes an accessible Google provider action', () => {
    render(<AuthScreen />);
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeTruthy();
  });

  it('UNCONFIGURED_PROVIDER_HIDDEN does not offer a broken GitHub action', () => {
    render(<AuthScreen />);
    expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).toBeNull();
  });

  it('EMAIL_FALLBACK_RENDERED keeps the email/password fallback visible', () => {
    render(<AuthScreen />);
    expect(screen.getByLabelText('Email')).toBeTruthy();
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign in with email' })).toBeTruthy();
  });

  it('requests account recovery with the reset page and a generic receipt', async () => {
    render(<AuthScreen publicRegistration />);
    expect(screen.queryByText('Private alpha')).toBeNull();
    await user().click(screen.getByRole('button', { name: 'Forgot password?' }));
    await user().type(screen.getByLabelText('Email'), 'founder@example.com');
    await user().click(screen.getByRole('button', { name: 'Send reset link' }));
    expect(authMocks.requestPasswordReset).toHaveBeenCalledWith({
      email: 'founder@example.com',
      redirectTo: '/reset-password',
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'If an account exists for that email',
    );
  });

  it('SOCIAL_SIGNIN_REQUEST calls Better Auth with the selected provider', async () => {
    render(<AuthScreen />);
    await user().click(screen.getByRole('button', { name: 'Continue with Google' }));
    expect(authMocks.social).toHaveBeenCalledWith({ provider: 'google' });
  });

  it('SOCIAL_ERROR_RECOVERY returns to a usable auth screen without exposing provider details', async () => {
    window.history.replaceState({}, '', '/?error=access_denied&error_description=provider-secret');
    render(<AuthScreen />);
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Sign-in could not be completed');
    expect(alert.textContent).not.toContain('provider-secret');
    expect(screen.getByLabelText('Email')).toBeTruthy();
  });

  it('DOUBLE_SUBMIT_BLOCKED ignores a second email submission while the first is pending', async () => {
    let resolveEmail: ((value: { readonly error: null }) => void) | undefined;
    authMocks.email.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveEmail = resolve;
        }),
    );
    render(<AuthScreen />);
    const emailInput = screen.getByLabelText('Email');
    const passwordInput = screen.getByLabelText('Password');
    await user().type(emailInput, 'founder@example.com');
    await user().type(passwordInput, 'correct horse battery staple');
    const submit = screen.getByRole('button', { name: 'Sign in with email' });
    await user().click(submit);
    await user().click(submit);
    expect(authMocks.email).toHaveBeenCalledTimes(1);
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    resolveEmail?.({ error: null });
    await waitFor(() => expect((submit as HTMLButtonElement).disabled).toBe(false));
  });

  it('EMAIL_PASSWORD_REGRESSION sends the existing email/password request', async () => {
    render(<AuthScreen />);
    await user().type(screen.getByLabelText('Email'), 'founder@example.com');
    await user().type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user().click(screen.getByRole('button', { name: 'Sign in with email' }));
    expect(authMocks.email).toHaveBeenCalledWith({
      email: 'founder@example.com',
      password: 'correct horse battery staple',
    });
  });

  it('VERIFIED_EMAIL_SIGNUP creates an account without starting a session', async () => {
    render(<AuthScreen />);
    await user().click(screen.getByRole('button', { name: 'Create account' }));
    await user().type(screen.getByLabelText('Name'), 'Demo Founder');
    await user().type(screen.getByLabelText('Email'), 'founder@example.com');
    await user().type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user().type(screen.getByLabelText('Confirm password'), 'correct horse battery staple');
    await user().click(screen.getByRole('button', { name: 'Create account with email' }));

    expect(authMocks.signUpEmail).toHaveBeenCalledWith({
      name: 'Demo Founder',
      email: 'founder@example.com',
      password: 'correct horse battery staple',
      callbackURL: '/',
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Check your email to verify your account',
    );
  });

  it('SIGNUP_PASSWORD_CONFIRMATION blocks mismatched credentials', async () => {
    render(<AuthScreen />);
    await user().click(screen.getByRole('button', { name: 'Create account' }));
    await user().type(screen.getByLabelText('Name'), 'Demo Founder');
    await user().type(screen.getByLabelText('Email'), 'founder@example.com');
    await user().type(screen.getByLabelText('Password'), 'correct horse battery staple');
    await user().type(screen.getByLabelText('Confirm password'), 'different password');
    await user().click(screen.getByRole('button', { name: 'Create account with email' }));

    expect(authMocks.signUpEmail).not.toHaveBeenCalled();
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match');
  });

  it('PASSKEY_ENROLLMENT_UI exposes passkey enrollment from Account → Security', async () => {
    render(
      <AccountSecurityPanel
        user={{ id: 'user-1', email: 'founder@example.com', name: 'Founder' }}
        onClose={() => undefined}
      />,
    );
    await user().click(screen.getByRole('button', { name: 'Add a passkey' }));
    expect(authMocks.addPasskey).toHaveBeenCalledWith({ name: 'VibeProductPal passkey' });
  });

  it('PASSKEY_AUTHENTICATED_ONLY does not render enrollment without an account', () => {
    render(<AccountSecurityPanel user={null} onClose={() => undefined} />);
    expect(screen.queryByRole('button', { name: 'Add a passkey' })).toBeNull();
  });

  it('EXISTING_SESSION_REDIRECT opens the projects home for an existing Better Auth session', async () => {
    authMocks.useSession.mockReturnValue({
      isPending: false,
      data: { user: { id: 'user-1', email: 'founder@example.com', name: 'Founder' } },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ projects: ['project-1'] }),
      }),
    );
    render(<ProductionAuthGate />);
    // Signed in means "here is your work", not "here is a sign-in screen".
    expect(await screen.findByRole('heading', { name: 'Your projects' })).toBeTruthy();
    expect(screen.queryByText('Sign in to continue.')).toBeNull();
  });

  it('ACCOUNT_SECURITY_CLOSE removes the modal and returns focus to Account', async () => {
    authMocks.useSession.mockReturnValue({
      isPending: false,
      data: { user: { id: 'user-1', email: 'founder@example.com', name: 'Founder' } },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ projects: ['project-1'] }),
      }),
    );
    render(<ProductionAuthGate />);
    await screen.findByRole('heading', { name: 'Your projects' });
    await user().click(screen.getByRole('button', { name: 'Account' }));
    expect(screen.getByRole('dialog', { name: 'Security' })).toBeTruthy();
    await user().click(screen.getByRole('button', { name: 'Close account security' }));
    expect(screen.queryByRole('dialog', { name: 'Security' })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Account' }));
  });
});
