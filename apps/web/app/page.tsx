import { isPublicRegistrationEnabled } from '@vibeproductpal/auth';
import { AuthGate } from '../src/client/auth-gate';

export const dynamic = 'force-dynamic';

export default function HomePage() {
  return <AuthGate publicRegistration={isPublicRegistrationEnabled()} />;
}
