import { getAuth } from '../src/index';

const email = process.env.VPP_BOOTSTRAP_OWNER_EMAIL?.trim();
const password = process.env.VPP_BOOTSTRAP_OWNER_PASSWORD;

if (!email || !password) {
  console.log('OWNER_BOOTSTRAP_REQUIRED=YES');
  process.exitCode = 2;
} else {
  const hasUser = (value: unknown): boolean =>
    typeof value === 'object' &&
    value !== null &&
    'user' in value &&
    typeof (value as { readonly user?: unknown }).user === 'object' &&
    (value as { readonly user?: { readonly id?: unknown } }).user?.id !== undefined;

  try {
    const auth = getAuth();
    const created = await auth.api.signUpEmail({
      body: { name: 'VibeProductPal Owner', email, password },
    });
    if (hasUser(created)) {
      console.log('OWNER_BOOTSTRAP_CREATED=YES');
    } else {
      const existing = await auth.api.signInEmail({ body: { email, password } });
      if (!hasUser(existing)) throw new Error('OWNER_BOOTSTRAP_NOT_CONFIRMED');
      console.log('OWNER_BOOTSTRAP_ALREADY_PRESENT=YES');
    }
  } catch {
    try {
      const auth = getAuth();
      const existing = await auth.api.signInEmail({ body: { email, password } });
      if (!hasUser(existing)) throw new Error('OWNER_BOOTSTRAP_NOT_CONFIRMED');
      console.log('OWNER_BOOTSTRAP_ALREADY_PRESENT=YES');
    } catch {
      console.error('OWNER_BOOTSTRAP_FAILED=YES');
      process.exitCode = 1;
    }
  }
}
