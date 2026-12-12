import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultRootFolder } from '../../src/main/defaultRoot';

describe('defaultRootFolder', () => {
  it('uses the home folder when PRESSURE_COOKER_ROOT is unset or empty', () => {
    const home = path.join(os.homedir(), 'Pressure Cooker');
    expect(defaultRootFolder(undefined)).toBe(home);
    expect(defaultRootFolder('')).toBe(home);
    expect(defaultRootFolder('   ')).toBe(home);
  });

  it('resolves any other value to a full path', () => {
    expect(defaultRootFolder('scratch')).toBe(path.resolve('scratch'));
    expect(path.isAbsolute(defaultRootFolder('scratch'))).toBe(true);
  });
});
