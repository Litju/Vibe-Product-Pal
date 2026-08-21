import './globals.css';
import { PlatformCapabilitiesProvider } from '../src/product/platform/platform-context';

export const metadata = {
  title: 'VibeProductPal Web',
  description: 'A simple place to turn an idea into a working app.',
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>
        <PlatformCapabilitiesProvider>{children}</PlatformCapabilitiesProvider>
      </body>
    </html>
  );
}
