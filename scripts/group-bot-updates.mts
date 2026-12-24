#!/usr/bin/env -S node --experimental-strip-types
/**
 * Usage:
 *   node --experimental-strip-types group-bot-updates.mts release-notes.md
 *   cat release-note.md | node --experimental-strip-types group-bot-updates.mts -
 */

import { readFileSync } from 'node:fs';

const BOT_MARKERS: ReadonlyArray<string> = ['dependabot', 'renovate'];

// "Bump X from A to B" (classic Dependabot; some Renovate configs use this too)
const FROM_TO_RE =
  /^(?<indent>[-*]\s+)(?:chore\(deps[^)]*\):\s*)?(?:Bump|Update(?:\s+dependency)?)\s+(?<pkg>\S+)\s+from\s+(?<old>\S+)\s+to\s+(?<new>\S+)\b.*?by\s+@(?<author>\S+)\s+in\s+(?<link>\S+)\s*$/i;

// "Update dependency X to vY" / "Update X action to vY" (Renovate, no "from" version given)
const TO_ONLY_RE =
  /^(?<indent>[-*]\s+)(?:chore\(deps[^)]*\):\s*)?Update\s+(?:dependency\s+)?(?<pkg>\S+)(?:\s+action)?\s+to\s+(?<new>\S+)(?:\s*-\s*autoclosed)?\s+by\s+@(?<author>\S+)\s+in\s+(?<link>\S+)\s*$/i;

interface BotUpdate {
  readonly pkg: string;
  readonly old: string | null;
  readonly new: string;
  readonly author: string;
  readonly link: string;
  readonly raw: string;
}

type Token = { readonly kind: 'text'; readonly line: string } | { readonly kind: 'group'; readonly pkg: string };

/**
 * Best-effort sortable key for a version string (handles an optional
 * leading 'v' and typical dotted numeric/pre-release segments).
 */
function versionKey(v: string): ReadonlyArray<readonly [number, number | string]> {
  let s = v.trim();
  if (s.toLowerCase().startsWith('v')) {
    s = s.slice(1);
  }
  const parts = s.split(/[.\-+]/);
  return parts.map((p) => (/^\d+$/.test(p) ? [0, parseInt(p, 10)] : [1, p]));
}

function compareVersionKeys(
  a: ReadonlyArray<readonly [number, number | string]>,
  b: ReadonlyArray<readonly [number, number | string]>,
): number {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const [ta, va] = a[i] ?? [0, 0];
    const [tb, vb] = b[i] ?? [0, 0];
    if (ta !== tb) {
      return ta - tb;
    }
    if (va !== vb) {
      return va < vb ? -1 : va > vb ? 1 : 0;
    }
  }
  return 0;
}

function minVersion(versions: ReadonlyArray<string>): string | null {
  if (versions.length === 0) {
    return null;
  }
  return versions.reduce((min, v) => (compareVersionKeys(versionKey(v), versionKey(min)) < 0 ? v : min));
}

function maxVersion(versions: ReadonlyArray<string>): string | null {
  if (versions.length === 0) {
    return null;
  }
  return versions.reduce((max, v) => (compareVersionKeys(versionKey(v), versionKey(max)) > 0 ? v : max));
}

/**
 * Get the version a package was at before a group of updates, or `null` if it isn't known.
 *
 * Not every update states the version it was made from. The lowest "from" version is only the starting point if it's older
 * than every version that was updated to. Otherwise, there was an earlier update that didn't state its "from" version.
 */
function startingVersion(updates: ReadonlyArray<BotUpdate>): string | null {
  const oldest = minVersion(updates.flatMap((u) => (u.old ? [u.old] : [])));
  if (oldest === null) {
    return null;
  }
  const oldestKey = versionKey(oldest);
  return updates.every((u) => compareVersionKeys(oldestKey, versionKey(u.new)) < 0) ? oldest : null;
}

function parseLine(line: string): BotUpdate | null {
  let match = line.match(FROM_TO_RE);
  let old: string | null = null;
  let pkg: string;
  let newVersion: string;
  let author: string;

  if (match?.groups) {
    pkg = match.groups.pkg;
    old = match.groups.old;
    newVersion = match.groups.new;
    author = match.groups.author;
  } else {
    match = line.match(TO_ONLY_RE);
    if (!match?.groups) {
      return null;
    }
    pkg = match.groups.pkg;
    newVersion = match.groups.new;
    author = match.groups.author;
  }

  if (!BOT_MARKERS.some((marker) => author.toLowerCase().includes(marker))) {
    return null;
  }

  return {
    pkg,
    old,
    new: newVersion,
    author,
    link: match.groups!.link,
    raw: line.replace(/\s+$/, ''),
  };
}

function groupUpdates(lines: ReadonlyArray<string>): {
  readonly tokens: ReadonlyArray<Token>;
  readonly groups: ReadonlyMap<string, ReadonlyArray<BotUpdate>>;
} {
  const tokens: Token[] = [];
  const groups = new Map<string, BotUpdate[]>();

  for (const line of lines) {
    const update = parseLine(line);
    if (update === null) {
      tokens.push({ kind: 'text', line: line.trim() });
      continue;
    }

    if (!groups.has(update.pkg)) {
      groups.set(update.pkg, []);
      tokens.push({ kind: 'group', pkg: update.pkg });
    }
    groups.get(update.pkg)!.push(update);
  }

  return { tokens, groups };
}

function render(tokens: ReadonlyArray<Token>, groups: ReadonlyMap<string, ReadonlyArray<BotUpdate>>): string {
  const out: string[] = [];
  const rendered = new Set<string>();

  for (const token of tokens) {
    if (token.kind === 'text') {
      out.push(token.line);
      continue;
    }

    const pkg = token.pkg;
    if (rendered.has(pkg)) {
      continue;
    }
    rendered.add(pkg);

    const updates = groups.get(pkg)!;

    if (updates.length === 1) {
      out.push(updates[0].raw);
      continue;
    }

    const rangeOld = startingVersion(updates);
    const rangeNew = maxVersion(updates.map((u) => u.new));

    const countLabel = `${updates.length} updates`;

    // markdown isn't rendered inside of <summary>, so use <code> instead of backticks
    const summary = rangeOld
      ? `Bump <code>${pkg}</code> from <code>${rangeOld}</code> to <code>${rangeNew}</code> (${countLabel})`
      : `Bump <code>${pkg}</code> to <code>${rangeNew}</code> (${countLabel})`;

    // the blank lines are required for the list inside of <details> to be rendered as markdown
    out.push(`* <details><summary>${summary}</summary>`, '');
    for (const u of updates) {
      const body = u.raw.replace(/^[-*]\s*/, '').trim();
      out.push(`  - ${body}`);
    }
    out.push('', '  </details>');
  }

  return out.join('\n');
}

function main(): void {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error('Usage: node group-bot-updates.mts <input-file>');
    process.exit(1);
  }

  const inputArg = args[0];
  const text = inputArg === '-' ? readFileSync(0, 'utf-8') : readFileSync(inputArg, 'utf-8');

  const lines = text.split(/\r?\n/);
  const { tokens, groups } = groupUpdates(lines);
  const result = render(tokens, groups);

  console.log(result);
}

main();
