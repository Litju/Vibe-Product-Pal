import type { AppBrowserAvailability } from '@vibeproductpal/application';
import type { AppBrowserMethod } from '@vibeproductpal/contracts';

/**
 * One empty tab, driven over the Chrome DevTools Protocol.
 *
 * The desktop's hidden Electron window and a locally installed Chrome both speak it, so one
 * driver gives the same behaviour on both. The tab never holds a credential of this product.
 */
export interface AppBrowserTab {
  send(method: AppBrowserMethod, params?: Readonly<Record<string, unknown>>): Promise<unknown>;
  onEvent(listener: (method: string, params: Readonly<Record<string, unknown>>) => void): void;
  /** Discards the tab and everything the app stored in it. */
  close(): Promise<void>;
}

export interface AppBrowserHost {
  availability(): Promise<AppBrowserAvailability>;
  /** A tab that can reach `origin` and nothing else. */
  open(input: {
    readonly origin: string;
    readonly viewport: { readonly width: number; readonly height: number };
  }): Promise<AppBrowserTab>;
}

/** A host with no browser. It says why, and never invents a picture. */
export class NoBrowserHost implements AppBrowserHost {
  public constructor(private readonly reason: string) {}
  public async availability(): Promise<AppBrowserAvailability> {
    return { available: false, reason: this.reason };
  }
  public async open(): Promise<never> {
    throw new Error(this.reason);
  }
}
