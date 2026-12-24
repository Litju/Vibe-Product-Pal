import { join } from 'node:path';
import { withEve } from 'eve/next';
import { assertSupportedNode } from '../../scripts/require-node-24.mjs';
import type { NextConfig } from 'next';

// Product Pal runs on Eve, which requires Node 24. Refuse at configuration time
// rather than letting Next boot and Eve fail afterwards.
assertSupportedNode();

// These callback settings are local-only defaults. Eve loads provider credentials from the
// product-pal-agent app root; production deployments must provide their own callback URL/token.
if (process.env.NODE_ENV === 'development') {
  process.env.VPP_TOOL_CALLBACK_URL ??= `http://127.0.0.1:${process.env.PORT ?? '3000'}/api/eve/tools`;
  process.env.VPP_TOOL_CALLBACK_TOKEN ??= 'gate3-local-callback';
}

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The desktop host loads this same application from a packaged standalone
  // server, so the product keeps its server behaviour on both hosts.
  output: 'standalone',
  // Product Pal's event stream reaches the browser through a rewrite, which Next
  // otherwise cuts after 30 quiet seconds, in the middle of a long step.
  experimental: { proxyTimeout: 15 * 60_000 },
  outputFileTracingRoot: join(import.meta.dirname, '..', '..'),
  // Its source text is run inside the page being checked, so it must not be rewritten.
  serverExternalPackages: ['axe-core'],
  transpilePackages: [
    '@vibeproductpal/auth',
    '@vibeproductpal/application',
    '@vibeproductpal/contracts',
    '@vibeproductpal/domain',
    '@vibeproductpal/infrastructure',
    'eve',
  ],
};

export default withEve(nextConfig, {
  eveRoot: '../product-pal-agent',
  devServerTimeoutMs: 180_000,
});
