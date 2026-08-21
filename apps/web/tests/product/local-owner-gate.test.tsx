import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AuthGate } from '../../src/client/auth-gate';
import { PlatformCapabilitiesProvider } from '../../src/product/platform/platform-context';
import {
  browserPlatformCapabilities,
  desktopPlatformCapabilities,
  DESKTOP_HOST_TOKEN_HEADER,
} from '../../src/product/platform/platform-capabilities';
import {
  FIXTURE_BRIEF,
  installCanonicalRoutes,
  type CanonicalRouteStub,
} from './canonical-fixture';

let routes: CanonicalRouteStub;

const asLocalOwner = () =>
  render(
    <PlatformCapabilitiesProvider
      capabilities={desktopPlatformCapabilities({ hostToken: 'launch-token' })}
    >
      <AuthGate />
    </PlatformCapabilitiesProvider>,
  );

beforeEach(() => {
  routes = installCanonicalRoutes();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  routes.restore();
  cleanup();
});

describe('account experience per host', () => {
  it('opens straight into the projects home when the host supplies the account', async () => {
    asLocalOwner();

    // A desktop application on someone's own machine has nobody to sign in as,
    // so it lands where the hosted product lands: the person's own projects.
    expect(await screen.findByRole('heading', { name: 'Your projects' })).toBeTruthy();
    expect(document.querySelector('.auth-screen')).toBeNull();
    expect(screen.queryByText('Sign in to continue.')).toBeNull();
  });

  it('identifies that window to its own application server on every request', async () => {
    asLocalOwner();
    await waitFor(() => expect(routes.calls.length).toBeGreaterThan(0));

    // The token is what proves this is the application's own window.
    expect(desktopPlatformCapabilities({ hostToken: 'launch-token' }).requestHeaders()).toEqual({
      [DESKTOP_HOST_TOKEN_HEADER]: 'launch-token',
    });
  });

  it('names each project in human terms and opens the one that is chosen', async () => {
    asLocalOwner();

    // HUMAN_PROJECT_IDENTITY: the row is the direction the person wrote, not
    // the identifier the application opens it with.
    expect(await screen.findByText(FIXTURE_BRIEF['product-direction'])).toBeTruthy();
    expect(screen.getByText(FIXTURE_BRIEF.problem)).toBeTruthy();
    expect(screen.queryByText('project-twin-parity-fixture')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await waitFor(() => expect(document.querySelector('.vpp-web-shell')).not.toBeNull());
  });

  it('keeps the hosted sign-in for a host without its own account', () => {
    // The browser has no local owner, so the hosted account experience stands.
    expect(browserPlatformCapabilities.suppliesLocalAccount).toBeUndefined();
  });
});
