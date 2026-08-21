'use client';

import { detectPlatformCapabilities } from './platform-capabilities';

const DEVELOPMENT_IDENTITY_HEADER = 'x-vpp-dev-identity';
const DEVELOPMENT_IDENTITY_VALUE = 'gate3-local';

/**
 * How this host proves itself to its own application server.
 *
 * The host contributes only what it must to be recognised -- the desktop launch
 * token, or nothing at all in the browser. Every connection the product opens
 * carries these, including the Product Pal runtime connection, so no product
 * code has to know which host it is in.
 */
export const canonicalHostHeaders = (): Readonly<Record<string, string>> => ({
  // The deterministic local identity remains available only outside production
  // builds, exactly as before; it is unreachable in a packaged product.
  ...(process.env.NODE_ENV === 'production'
    ? {}
    : { [DEVELOPMENT_IDENTITY_HEADER]: DEVELOPMENT_IDENTITY_VALUE }),
  ...detectPlatformCapabilities().requestHeaders(),
});

/** The headers every canonical JSON request carries, for whichever host is running. */
export const canonicalRequestHeaders = (
  extra: Readonly<Record<string, string>> = {},
): Readonly<Record<string, string>> => ({
  'content-type': 'application/json',
  ...canonicalHostHeaders(),
  ...extra,
});
