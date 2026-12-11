import os from 'node:os';
import path from 'node:path';

/** The default root folder. Test runs set PRESSURE_COOKER_ROOT; an empty value is ignored, and any other goes through resolve. */
export function defaultRootFolder(override: string | undefined = process.env.PRESSURE_COOKER_ROOT): string {
  return override ? path.resolve(override) : path.join(os.homedir(), 'Pressure Cooker');
}
