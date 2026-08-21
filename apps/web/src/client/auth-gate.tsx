'use client';

import React, { useEffect, useRef, useState } from 'react';
import { authClient } from './auth-client';
import { AccountSecurityPanel, AuthScreen } from './auth-ux';
import { DevelopmentAuthGate } from './development-gate';
import { ProductEntry } from './product-entry';
import { usePlatformCapabilities } from '../product/platform/platform-context';

/**
 * Who is here, and therefore which projects are theirs.
 *
 * Identity is the only thing this file decides. Once it is decided, every host
 * lands on the same entry -- the person's own projects -- rendered by the same
 * component against the same canonical application server.
 */

/**
 * The workspace for a host that supplies its own account.
 *
 * Same entry, same projects, same arenas, same Product Pal -- the only thing
 * missing is the hosted sign-in, because on this host the person is already
 * the owner.
 */
export const LocalOwnerGate = () => <ProductEntry />;

export const ProductionAuthGate = () => {
  const session = authClient.useSession();
  const [securityOpen, setSecurityOpen] = useState(false);
  const accountButtonRef = useRef<HTMLButtonElement>(null);

  const closeSecurity = () => {
    setSecurityOpen(false);
    accountButtonRef.current?.focus();
  };

  useEffect(() => {
    if (session.data?.user === undefined || session.data.user === null) setSecurityOpen(false);
  }, [session.data?.user?.id]);

  if (session.isPending) return <main className="web-loading-screen">Checking your session…</main>;

  if (session.data?.user === undefined || session.data.user === null) return <AuthScreen />;

  return (
    <>
      <ProductEntry
        accountActions={
          <div className="auth-session-actions">
            <button
              ref={accountButtonRef}
              type="button"
              className="auth-account-button"
              aria-haspopup="dialog"
              aria-expanded={securityOpen}
              onClick={() => setSecurityOpen(true)}
            >
              Account
            </button>
            <button
              type="button"
              className="auth-sign-out-button"
              onClick={() => void authClient.signOut()}
            >
              Sign out
            </button>
          </div>
        }
      />
      {securityOpen ? (
        <AccountSecurityPanel user={session.data.user} onClose={closeSecurity} />
      ) : null}
    </>
  );
};

/**
 * Local UX work renders the workspace through the development identity seam
 * so the arenas are reachable without a durable auth authority. `?auth=1`
 * still forces the real Better Auth screen locally so it can be audited.
 * Production always resolves to `ProductionAuthGate`; the branch below is
 * inlined and eliminated by the production build.
 */
const DevelopmentEntry = () => {
  const [forceAuthScreen, setForceAuthScreen] = useState(false);
  useEffect(() => {
    setForceAuthScreen(new URLSearchParams(window.location.search).get('auth') === '1');
  }, []);
  return forceAuthScreen ? <ProductionAuthGate /> : <DevelopmentAuthGate />;
};

export const AuthGate = () => {
  // A host that supplies its own account never shows a hosted sign-in screen.
  const { suppliesLocalAccount } = usePlatformCapabilities();
  if (suppliesLocalAccount === true) return <LocalOwnerGate />;
  return process.env.NODE_ENV === 'production' ? <ProductionAuthGate /> : <DevelopmentEntry />;
};
