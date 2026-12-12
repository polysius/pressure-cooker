import os from 'node:os';
import path from 'node:path';

/** The default root folder. Test runs set PRESSURE_COOKER_ROOT; an empty or blank value is ignored, and any other goes through resolve. */
export function defaultRootFolder(override: string | undefined = process.env.PRESSURE_COOKER_ROOT): string {
  const value = override?.trim();
  return value ? path.resolve(value) : path.join(os.homedir(), 'Pressure Cooker');
}
