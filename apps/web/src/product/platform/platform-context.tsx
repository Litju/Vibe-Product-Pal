'use client';

import { createContext, useContext, useMemo, type ReactNode } from 'react';
import {
  browserPlatformCapabilities,
  detectPlatformCapabilities,
  type PlatformCapabilities,
} from './platform-capabilities';

const PlatformContext = createContext<PlatformCapabilities>(browserPlatformCapabilities);

export const PlatformCapabilitiesProvider = ({
  children,
  capabilities,
}: {
  readonly children: ReactNode;
  /** Test seam. Production detects the host once at the application edge. */
  readonly capabilities?: PlatformCapabilities;
}) => {
  const value = useMemo(() => capabilities ?? detectPlatformCapabilities(), [capabilities]);
  return <PlatformContext.Provider value={value}>{children}</PlatformContext.Provider>;
};

/** What this host can do. Components ask for capabilities, never for a host name. */
export const usePlatformCapabilities = (): PlatformCapabilities => useContext(PlatformContext);
