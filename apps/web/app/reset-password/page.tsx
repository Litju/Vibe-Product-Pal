import { isPublicRegistrationEnabled } from '@vibeproductpal/auth';
import type { Metadata } from 'next';
import { AuthScreen } from '../../src/client/auth-ux';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Reset password | VibeProductPal',
  referrer: 'no-referrer',
};

export default function ResetPasswordPage() {
  return <AuthScreen publicRegistration={isPublicRegistrationEnabled()} />;
}
