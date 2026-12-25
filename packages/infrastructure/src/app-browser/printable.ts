import { APP_BROWSER_LIMITS } from '@vibeproductpal/application';
import { redactSandboxOutput } from '../preview-profile';

/** One bounded, printable line of something the app wrote. */
export const line = (value: unknown): string =>
  redactSandboxOutput(String(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' '))
    .trim()
    .slice(0, APP_BROWSER_LIMITS.maxEntryCharacters);
