import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const SCRIPT = join(import.meta.dirname, 'group-bot-updates.mts');

/**
 * Run the script with the provided lines as its input
 * @param lines the lines of the release notes
 * @returns the lines that the script printed
 */
function group(...lines: string[]): string[] {
  const output = execFileSync(process.execPath, [SCRIPT, '-'], { encoding: 'utf-8', input: lines.join('\n') });
  return output.trimEnd().split('\n');
}

/**
 * Get the summary of every group in the script's output
 * @param output the lines that the script printed
 * @returns the text of each summary
 */
function summaries(output: string[]): string[] {
  return output.flatMap((line) => line.match(/<summary>(.*)<\/summary>/)?.[1] ?? []);
}

const renovate = (title: string, pr = 1) => `* ${title} by @renovate[bot] in https://example.com/pull/${pr}`;
const dependabot = (title: string, pr = 1) => `* ${title} by @dependabot[bot] in https://example.com/pull/${pr}`;

describe('group-bot-updates', () => {
  it('groups updates to the same package in a collapsible list', () => {
    const output = group(
      renovate('chore(deps): update dependency oxlint to v1.1.0', 1),
      renovate('chore(deps): update dependency oxlint to v1.2.0', 2),
    );

    expect(output).toEqual([
      '* <details><summary>Bump <code>oxlint</code> to <code>v1.2.0</code> (2 updates)</summary>',
      '',
      '  - chore(deps): update dependency oxlint to v1.1.0 by @renovate[bot] in https://example.com/pull/1',
      '  - chore(deps): update dependency oxlint to v1.2.0 by @renovate[bot] in https://example.com/pull/2',
      '',
      '  </details>',
    ]);
  });

  it('puts a group where its package first appears', () => {
    const other = renovate('chore(deps): update dependency npm to v12.0.0', 2);
    const output = group(
      renovate('chore(deps): update vitest to v5.0.1', 1),
      other,
      renovate('chore(deps): update vitest to v5.0.2', 3),
    );

    expect(summaries(output)).toEqual(['Bump <code>vitest</code> to <code>v5.0.2</code> (2 updates)']);
    expect(output.indexOf(other)).toBe(output.length - 1);
  });

  it.each([
    ['a single update', renovate('chore(deps): update dependency oxlint to v1.1.0')],
    ['an update without a version', renovate('chore(deps): update node + types')],
    ['a line that is not an update', '## What changed'],
  ])('does not modify %s', (_description, line) => {
    expect(group(line)).toEqual([line]);
  });

  it('does not group updates that were not made by a bot', () => {
    const lines = [
      '* chore(deps): bump qs from 1.0.0 to 1.1.0 by @someone in https://example.com/pull/1',
      '* chore(deps): bump qs from 1.1.0 to 1.2.0 by @someone in https://example.com/pull/2',
    ];

    expect(group(...lines)).toEqual(lines);
  });

  it.each([
    ['bump qs from 1.0.0 to 1.1.0', 'bump qs from 1.1.0 to 1.2.0'],
    ['Bump qs from 1.0.0 to 1.1.0', 'Update qs from 1.1.0 to 1.2.0'],
    ['chore(deps): bump qs from 1.0.0 to 1.1.0', 'chore(deps-dev): bump qs from 1.1.0 to 1.2.0'],
    ['chore(deps): update dependency qs from 1.0.0 to 1.1.0', 'chore(deps): update qs from 1.1.0 to 1.2.0'],
  ])("groups '%s' with '%s'", (first, second) => {
    expect(summaries(group(dependabot(first), dependabot(second)))).toEqual([
      'Bump <code>qs</code> from <code>1.0.0</code> to <code>1.2.0</code> (2 updates)',
    ]);
  });

  it('groups GitHub actions', () => {
    const output = group(
      renovate('chore(deps): update actions/checkout action to v6'),
      renovate('chore(deps): update actions/checkout action to v7'),
    );

    expect(summaries(output)).toEqual(['Bump <code>actions/checkout</code> to <code>v7</code> (2 updates)']);
  });

  describe('version range', () => {
    it('compares versions numerically, regardless of their order', () => {
      const output = group(dependabot('bump qs from 1.9.0 to 1.10.0'), dependabot('bump qs from 1.2.0 to 1.9.0'));

      expect(summaries(output)).toEqual([
        'Bump <code>qs</code> from <code>1.2.0</code> to <code>1.10.0</code> (2 updates)',
      ]);
    });

    it("includes the 'from' version if only a later update omits it", () => {
      const output = group(dependabot('bump qs from 1.0.0 to 1.1.0'), renovate('update dependency qs to v1.2.0'));

      expect(summaries(output)).toEqual([
        'Bump <code>qs</code> from <code>1.0.0</code> to <code>v1.2.0</code> (2 updates)',
      ]);
    });

    it("omits the 'from' version if the earliest update does not have one", () => {
      const output = group(renovate('update dependency qs to v1.1.0'), dependabot('bump qs from 1.1.0 to 1.2.0'));

      expect(summaries(output)).toEqual(['Bump <code>qs</code> to <code>1.2.0</code> (2 updates)']);
    });
  });

  it('reads from a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'group-bot-updates-'));
    try {
      const file = join(dir, 'notes.md');
      writeFileSync(file, '## What changed\r\n* a change\r\n');

      const output = execFileSync(process.execPath, [SCRIPT, file], { encoding: 'utf-8' });

      expect(output.trimEnd()).toBe('## What changed\n* a change');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails when no input is provided', () => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf-8' });

    expect(status).toBe(1);
    expect(stderr).toContain('Usage:');
  });
});
