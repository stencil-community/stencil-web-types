import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import ConventionalChangelog from '@release-it/conventional-changelog';

const GROUP_SCRIPT = join(import.meta.dirname, 'group-bot-updates.mts');

// matches the prefix of dependency updates, which the 'angular' preset omits from the changelog
const DEPS_PREFIX_RE = /^chore\(deps[^)]*\):\s*/;

// matches the PR number that GitHub adds to the end of squashed commits
const PR_SUFFIX_RE = /\s*\(#(\d+)\)$/;

/**
 * A release-it plugin that generates a changelog from semantic commits, followed by a list of the dependency updates made
 * by bots. The updates are grouped by `group-bot-updates.mts`.
 *
 * The GitHub release notes only contain the semantic commits, and refer to CHANGELOG.md for the rest.
 */
export default class ChangelogPlugin extends ConventionalChangelog {
  // the changelog for this release, without the dependency updates
  private semanticChangelog = '';

  async generateChangelog(options: { releaseCount?: number } = {}): Promise<string> {
    const changelog: string = await super.generateChangelog(options);

    // a `releaseCount` of 0 regenerates every entry at once, rather than the entry for a single release
    if (options.releaseCount === 0) {
      return changelog;
    }
    this.semanticChangelog = changelog;

    const updates = this.getBotUpdates();
    if (updates.length === 0) {
      return changelog;
    }

    const grouped = execFileSync(process.execPath, [GROUP_SCRIPT, '-'], {
      encoding: 'utf-8',
      input: updates.join('\n'),
    });

    return `${changelog}\n\n### Dependencies\n\n${grouped.trim()}`;
  }

  async beforeRelease(): Promise<void> {
    // this writes CHANGELOG.md
    await super.beforeRelease();

    // release-it uses `changelog` as the GitHub release notes, which it reads after this
    const releaseNotes = this.getReleaseNotes();
    this.config.setContext({ changelog: releaseNotes });
    this.log.preview({ title: 'release notes', text: releaseNotes });
  }

  private getReleaseNotes(): string {
    const { tagName } = this.config.getContext();
    const notes = [this.semanticChangelog];

    // if there aren't any changes to list, the changelog is only a heading
    if (!this.semanticChangelog.includes('\n')) {
      notes.push('No user-facing changes.');
    }
    notes.push(`See [CHANGELOG.md](${this.getRepoUrl()}/blob/${tagName}/CHANGELOG.md) for detailed updates`);

    return notes.join('\n\n');
  }

  private getRepoUrl(): string {
    const { repo } = this.config.getContext();
    return `https://${repo.host}/${repo.repository}`;
  }

  /**
   * Get the dependency updates in this release, in the format of GitHub's generated release notes. This is the format that
   * `group-bot-updates.mts` parses.
   */
  private getBotUpdates(): string[] {
    const { latestTag, secondLatestTag } = this.config.getContext();
    const [from, to] = this.config.isIncrement ? [latestTag, 'HEAD'] : [secondLatestTag, latestTag];
    const repoUrl = this.getRepoUrl();

    const log = execFileSync(
      'git',
      ['log', '--reverse', '--no-merges', '--format=%H%x09%an%x09%s', from ? `${from}..${to}` : to],
      { encoding: 'utf-8' },
    );

    return log
      .split('\n')
      .map((line) => line.split('\t'))
      .filter(([, author, subject]) => author?.endsWith('[bot]') && DEPS_PREFIX_RE.test(subject))
      .map(([hash, author, subject]) => {
        const pr = subject.match(PR_SUFFIX_RE)?.[1];
        const link = pr ? `${repoUrl}/pull/${pr}` : `${repoUrl}/commit/${hash}`;
        // the prefix is redundant under the "Dependencies" heading
        const title = subject.replace(DEPS_PREFIX_RE, '').replace(PR_SUFFIX_RE, '');
        return `* ${title} by @${author} in ${link}`;
      });
  }
}
