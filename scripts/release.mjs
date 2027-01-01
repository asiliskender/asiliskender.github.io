// Releases a new theme version when the theme changed since the last one.
// Runs in GitHub Actions after every deploy; pushes that only touch notes
// are left alone.
//
// Versions are semver tags without a prefix (1.2.0). The size of the change
// since the last tag picks the next one:
//   major  at least half of the theme was thrown away: a new theme
//   minor  20 or more changed lines, or a new file: a visible change
//   patch  anything smaller: a fix or a tweak
// A line like "Theme-Bump: minor" (major, minor, patch or none) in a commit
// message overrides that; with several, the biggest one counts.
//
// Usage: node scripts/release.mjs --dry-run   shows what would be released
//        node scripts/release.mjs             creates the tag and the release

import { execFileSync } from 'node:child_process';

// What the site looks like: the theme, and the page markup and icons.
const THEME_PATHS = ['theme', 'scripts/build.mjs'];
const MINOR_LINES = 20;
const MAJOR_SHARE = 0.5;
const BUMPS = ['none', 'patch', 'minor', 'major'];

const dryRun = process.argv.includes('--dry-run');
const run = (cmd, args, opts) => execFileSync(cmd, args, { encoding: 'utf8', ...opts }).trim();
const git = (...args) => run('git', args);
const lines = (s) => s.split('\n').filter(Boolean);

const head = git('rev-parse', 'HEAD');
const last = lines(git('tag', '--list', '--sort=-v:refname')).find((t) => /^\d+\.\d+\.\d+$/.test(t));
if (!last) throw new Error('No x.y.z tag found. Was the repo checked out with its tags?');

// Re-running the workflow of an old commit must not release it again.
if (git('merge-base', last, head) !== git('rev-parse', `${last}^{commit}`)) {
  console.log(`${head.slice(0, 7)} is older than ${last}, nothing to release.`);
  process.exit(0);
}

const numstat = lines(git('diff', '--numstat', last, head, '--', ...THEME_PATHS));
if (!numstat.length) {
  console.log(`The theme has not changed since ${last}, nothing to release.`);
  process.exit(0);
}

const commits = git('log', '--reverse', '--no-merges', '--format=%h%x1f%s%x1f%b%x1e', `${last}..${head}`, '--', ...THEME_PATHS)
  .split('\x1e').map((c) => c.trim()).filter(Boolean)
  .map((c) => {
    const [hash, subject, body = ''] = c.split('\x1f');
    return { hash, subject, body };
  });

function bumpFromSize() {
  let added = 0;
  let deleted = 0;
  for (const row of numstat) {
    const [a, d] = row.split('\t');
    added += Number(a) || 0; // "-" for pictures
    deleted += Number(d) || 0;
  }
  const before = lines(git('ls-tree', '-r', '--name-only', last, '--', ...THEME_PATHS))
    .filter((f) => /\.(css|m?js|html)$/.test(f))
    .reduce((sum, f) => sum + git('show', `${last}:${f}`).split('\n').length, 0);
  const newFiles = git('diff', '--name-only', '--diff-filter=A', last, head, '--', ...THEME_PATHS);
  if (before && deleted / before >= MAJOR_SHARE) return 'major';
  return newFiles || added + deleted >= MINOR_LINES ? 'minor' : 'patch';
}

const asked = commits
  .flatMap((c) => [...c.body.matchAll(/^Theme-Bump:\s*(major|minor|patch|none)\s*$/gim)])
  .map((m) => BUMPS.indexOf(m[1].toLowerCase()));
const bump = asked.length ? BUMPS[Math.max(...asked)] : bumpFromSize();
if (bump === 'none') {
  console.log('Theme-Bump: none, nothing to release.');
  process.exit(0);
}

const [major, minor, patch] = last.split('.').map(Number);
const version = {
  major: `${major + 1}.0.0`,
  minor: `${major}.${minor + 1}.0`,
  patch: `${major}.${minor}.${patch + 1}`,
}[bump];

// The notes are the theme commits' own messages, without trailers.
const notes = commits.map(({ hash, subject, body }) => {
  const text = body.replace(/^(Theme-Bump|Co-Authored-By|Signed-off-by):.*$/gim, '').trim()
    .replace(/(\S)\n(?=[^\s*-])/g, '$1 '); // GitHub shows wrapped lines as line breaks
  return `### ${subject} (${hash})${text ? `\n\n${text}` : ''}`;
});
const repo = process.env.GITHUB_REPOSITORY || 'asiliskender/asiliskender.github.io';
notes.push(`**Changes:** https://github.com/${repo}/compare/${last}...${version}`);

const title = commits.length === 1 ? `${version} - ${commits[0].subject}` : version;
const body = `${notes.join('\n\n')}\n`;

console.log(`${last} -> ${version} (${bump})\n\n${title}\n\n${body}`);
if (!dryRun) {
  // Creates the tag and the release together.
  run('gh', ['release', 'create', version, '--target', head, '--title', title, '--notes-file', '-'], { input: body });
}
