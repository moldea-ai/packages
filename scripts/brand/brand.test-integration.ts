import { createHash } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';

import { BRAND_ASSETS } from './brand.ts';

const ROOT = resolve(import.meta.dirname, '../..');

for (const { source, size, sha256, copies } of BRAND_ASSETS) {
  test.each(copies)(`%s matches ${source}`, async (copy) => {
    const file = resolve(ROOT, copy);
    expect(await realpath(file)).toBe(file);
    const info = await lstat(file);
    expect(info.isFile()).toBe(true);
    expect(info.size).toBe(size);
    const bytes = await readFile(file);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(sha256);
  });
}
