import './globals.css';
import localFont from 'next/font/local';
import { PlatformCapabilitiesProvider } from '../src/product/platform/platform-context';

/*
 * Atelier type: EB Garamond names the work, Inter operates it, JetBrains Mono
 * holds code and identifiers. All three are SIL Open Font License 1.1 builds,
 * self-hosted from ./fonts so both hosts render them offline.
 */
const serif = localFont({
  src: [
    { path: './fonts/eb-garamond.woff2', style: 'normal', weight: '400 800' },
    { path: './fonts/eb-garamond-italic.woff2', style: 'italic', weight: '400 800' },
  ],
  variable: '--font-serif',
  display: 'swap',
  fallback: ['Garamond', 'Georgia', 'serif'],
});
const sans = localFont({
  src: [{ path: './fonts/inter.woff2', style: 'normal', weight: '100 900' }],
  variable: '--font-sans',
  display: 'swap',
  fallback: ['ui-sans-serif', 'system-ui', 'Segoe UI', 'sans-serif'],
});
const mono = localFont({
  src: [{ path: './fonts/jetbrains-mono.woff2', style: 'normal', weight: '100 800' }],
  variable: '--font-mono',
  display: 'swap',
  fallback: ['ui-monospace', 'Consolas', 'monospace'],
});

export const metadata = {
  title: 'VibeProductPal Web',
  description: 'A simple place to turn an idea into a working app.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${serif.variable} ${sans.variable} ${mono.variable}`}>
      <body>
        <PlatformCapabilitiesProvider>{children}</PlatformCapabilitiesProvider>
      </body>
    </html>
  );
}
