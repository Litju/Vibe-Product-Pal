'use client';

import React, { useRef, useState } from 'react';
import { AccountSecurityPanel, type AuthenticatedWebUser } from './auth-ux';
import { ProductEntry } from './product-entry';

/**
 * Local-only entry for deterministic UX work.
 *
 * The server already exposes a development identity seam
 * (`x-vpp-dev-identity`, see `src/server/auth.ts`) that is unreachable when
 * NODE_ENV is production, and every client fetch in this app already sends
 * that header outside production. This gate is the matching client half: it
 * skips the Better Auth session so the projects home and every arena can be
 * rendered and audited without a durable auth authority.
 *
 * It is never reachable in a production build — `AuthGate` selects it behind
 * a `process.env.NODE_ENV !== 'production'` check that Next inlines and
 * eliminates at build time.
 */
const developmentUser: AuthenticatedWebUser = {
  id: 'gate3-local',
  email: 'gate3-local@example.invalid',
  name: 'Gate 3 local identity',
};

export const DevelopmentAuthGate = () => {
  const [securityOpen, setSecurityOpen] = useState(false);
  const accountButtonRef = useRef<HTMLButtonElement>(null);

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
          </div>
        }
      />
      {securityOpen ? (
        <AccountSecurityPanel
          user={developmentUser}
          onClose={() => {
            setSecurityOpen(false);
            accountButtonRef.current?.focus();
          }}
        />
      ) : null}
    </>
  );
};
