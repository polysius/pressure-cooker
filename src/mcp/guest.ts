// How a Guest names and registers itself. Apart from janko-mcp.ts, which starts the server on import, so tests can use it.
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { BoardApi } from './api-client';

/**
 * The name a Guest takes when PRESSURE_COOKER_GUEST_NAME is not set. The same name is the same Guest, so the folder
 * alone would make two Claude Code sessions in one folder one Guest. The random part keeps them apart.
 */
export function defaultGuestName(cwd: string, suffix: () => string = () => randomBytes(2).toString('hex')): string {
  return `guest-${path.basename(cwd) || 'root'}-${suffix()}`;
}

/**
 * Registers the Guest the first time its id is asked for. A failed registration is not remembered, so once
 * Pressure Cooker is running, the next call goes through.
 */
export function lazyGuestId(url: string, name: string): () => Promise<string> {
  let registered: Promise<string> | null = null;
  return () => {
    registered ??= BoardApi.registerGuest(url, name).then(
      (guest) => guest.id,
      (error: unknown) => {
        registered = null;
        throw error;
      },
    );
    return registered;
  };
}
