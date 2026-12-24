import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ChangelogPlugin from './changelog-plugin.mts';

const REPO_URL = 'https://github.com/test-org/test-repo';
const RENOVATE = 'renovate[bot]';
const PREVIOUS_CHANGELOG = '# Changelog\n\n## 1.0.0\n\nthe first release\n';

describe('ChangelogPlugin', () => {
  const originalDir = process.cwd();
  let repoDir: string;

  // the plugin reads commits from the current directory, so run each test in its own git repository
  beforeEach(() => {
    repoDir = mkdtempSync(join(tmpdir(), 'changelog-plugin-'));
    process.chdir(repoDir);
    git('init', '--quiet');
    git('remote', 'add', 'origin', `${REPO_URL}.git`);
    commit('feat: a change in the first release');
    git('tag', 'v1.0.0');
    writeFileSync('CHANGELOG.md', PREVIOUS_CHANGELOG);
  });

  afterEach(() => {
    process.chdir(originalDir);
    rmSync(repoDir, { recursive: true, force: true });
  });

  describe('CHANGELOG.md', () => {
    it('lists semantic commits, followed by dependency updates', async () => {
      commit('chore(deps): update dependency oxlint to v1.1.0 (#1)', RENOVATE);
      commit('fix(html): fix a bug (#2)');

      const { entry } = await release();

      expect(entry).toMatch(/^## \[1\.0\.1\]/);
      expect(entry).toContain('### Bug Fixes\n\n* **html:** fix a bug');
      expect(entry).toContain(
        `### Dependencies\n\n* update dependency oxlint to v1.1.0 by @renovate[bot] in ${REPO_URL}/pull/1`,
      );
      expect(entry.indexOf('### Bug Fixes')).toBeLessThan(entry.indexOf('### Dependencies'));
    });

    it('groups updates to the same package, from oldest to newest', async () => {
      commit('chore(deps): bump qs from 1.0.0 to 1.1.0 (#1)', 'dependabot[bot]');
      commit('chore(deps-dev): bump qs from 1.1.0 to 1.2.0 (#2)', 'dependabot[bot]');

      const { entry } = await release();

      expect(entry).toContain(
        [
          '* <details><summary>Bump <code>qs</code> from <code>1.0.0</code> to <code>1.2.0</code> (2 updates)</summary>',
          '',
          `  - bump qs from 1.0.0 to 1.1.0 by @dependabot[bot] in ${REPO_URL}/pull/1`,
          `  - bump qs from 1.1.0 to 1.2.0 by @dependabot[bot] in ${REPO_URL}/pull/2`,
          '',
          '  </details>',
        ].join('\n'),
      );
    });

    it('links to the commit if an update does not have a PR', async () => {
      commit('chore(deps): update dependency oxlint to v1.1.0', RENOVATE);
      const hash = git('rev-parse', 'HEAD').trim();

      const { entry } = await release();

      expect(entry).toContain(`by @renovate[bot] in ${REPO_URL}/commit/${hash}`);
    });

    it.each([
      ['a dependency update made by a person', 'chore(deps): update dependency oxlint to v1.1.0 (#1)', 'A Person'],
      ['another type of commit made by a bot', 'chore(config): migrate config (#1)', RENOVATE],
    ])('omits %s', async (_description, subject, author) => {
      commit(subject, author);

      const { entry } = await release();

      expect(entry).toMatch(/^## \[1\.0\.1\]/);
      expect(entry).not.toContain('\n');
    });

    it('only includes updates since the last release', async () => {
      commit('chore(deps): update dependency oxlint to v1.1.0 (#1)', RENOVATE);
      git('tag', 'v1.0.1');
      commit('chore(deps): update dependency oxlint to v1.2.0 (#2)', RENOVATE);

      const { entry } = await release({ latestTag: 'v1.0.1', version: '1.0.2' });

      expect(entry).toContain('/pull/2');
      expect(entry).not.toContain('/pull/1');
    });

    it('keeps the previous entries', async () => {
      commit('fix: fix a bug');

      await release();

      const changelog = readFileSync('CHANGELOG.md', 'utf-8');
      expect(changelog.match(/^# Changelog$/gm)).toHaveLength(1);
      expect(changelog.endsWith('\n\n## 1.0.0\n\nthe first release\n')).toBe(true);
    });

    it('is created if it does not exist', async () => {
      rmSync('CHANGELOG.md');
      commit('fix: fix a bug');
      commit('chore(deps): update dependency oxlint to v1.1.0 (#1)', RENOVATE);

      const { entry } = await release();

      expect(entry).toMatch(/^## \[1\.0\.1\]/);
      expect(entry).toContain('### Bug Fixes');
      expect(entry).toContain('### Dependencies');
    });

    it('is not written during a dry run', async () => {
      commit('fix: fix a bug');

      const { releaseNotes } = await release({ isDryRun: true });

      expect(readFileSync('CHANGELOG.md', 'utf-8')).toBe(PREVIOUS_CHANGELOG);
      expect(releaseNotes).toContain('fix a bug');
    });
  });

  describe('release notes', () => {
    const CHANGELOG_LINK = `See [CHANGELOG.md](${REPO_URL}/blob/v1.0.1/CHANGELOG.md) for detailed updates`;

    it('lists semantic commits, but not dependency updates', async () => {
      commit('fix(html): fix a bug (#1)');
      commit('chore(deps): update dependency oxlint to v1.1.0 (#2)', RENOVATE);

      const { releaseNotes } = await release();

      expect(releaseNotes).toContain('### Bug Fixes\n\n* **html:** fix a bug');
      expect(releaseNotes).not.toContain('oxlint');
      expect(releaseNotes).not.toContain('No user-facing changes.');
      expect(releaseNotes.endsWith(`\n\n${CHANGELOG_LINK}`)).toBe(true);
    });

    it('states when there are no user-facing changes', async () => {
      commit('chore(deps): update dependency oxlint to v1.1.0 (#1)', RENOVATE);

      const { releaseNotes } = await release();

      const [heading, ...rest] = releaseNotes.split('\n\n');
      expect(heading).toMatch(/^## \[1\.0\.1\]/);
      expect(rest).toEqual(['No user-facing changes.', CHANGELOG_LINK]);
    });
  });
});

/**
 * Run git in the current directory, ignoring the configuration of the machine that the tests are run on
 * @param args the arguments to pass to git
 * @returns the output of git
 */
function git(...args: string[]): string {
  return execFileSync('git', args, {
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: devNull,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

function commit(message: string, author = 'A Person'): void {
  git('commit', '--quiet', '--allow-empty', `--author=${author} <author@example.com>`, '--message', message);
}

/**
 * Run the parts of a release that involve the plugin, in the same order as release-it
 * @param options the details of the release
 * @returns the new entry in CHANGELOG.md, and the text that release-it uses for the GitHub release notes
 */
async function release({ latestTag = 'v1.0.0', version = '1.0.1', isDryRun = false } = {}): Promise<{
  entry: string;
  releaseNotes: string;
}> {
  const context: Record<string, unknown> = {
    latestTag,
    tagTemplate: 'v${version}',
    repo: { host: 'github.com', repository: 'test-org/test-repo' },
    version: {},
  };
  const namespace = 'changelog-plugin';
  const plugin = new ChangelogPlugin({
    namespace,
    options: { [namespace]: { header: '# Changelog', infile: 'CHANGELOG.md', preset: { name: 'angular' } } },
    container: {
      config: {
        isIncrement: true,
        isDryRun,
        getContext: (key?: string) => (key ? context[key] : context),
        setContext: (values: object) => Object.assign(context, values),
      },
      log: { exec: vi.fn<() => void>(), preview: vi.fn<() => void>(), warn: vi.fn<() => void>() },
      shell: { exec: vi.fn<() => void>() },
    },
  });

  context.changelog = await plugin.getChangelog(latestTag.slice(1));
  context.tagName = `v${version}`;
  await plugin.bump(version);
  await plugin.beforeRelease();

  const changelog = readFileSync('CHANGELOG.md', 'utf-8');
  const entry = changelog.replace('# Changelog', '').split('\n\n## 1.0.0')[0].trim();
  return { entry, releaseNotes: context.changelog as string };
}
