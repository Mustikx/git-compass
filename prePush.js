const vscode = require('vscode');
const g = require('./git');

// Checks that run before Git Compass pushes a branch: secrets, conflict markers and
// debug code in the lines you added, very large files, commits made as the wrong person,
// fixup/WIP commits, and (optionally) a missing ticket reference in commit messages.

const SECRET_RULES = [
  { label: 'private key', re: /-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/ },
  { label: 'AWS access key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { label: 'GitHub token', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})\b/ },
  { label: 'GitLab token', re: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { label: 'Slack token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { label: 'Stripe live key', re: /\b[sr]k_live_[A-Za-z0-9]{20,}/ },
  { label: 'API key', re: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{32,}/ },
];
const CONFLICT_MARKER = /^(?:<{7}|>{7})(?: |$)/;
const CONFLICT_DIVIDER = /^={7}$/;
const DEFAULT_DEBUG_PATTERNS = [
  'console\\.log\\(',
  '^\\s*debugger;?\\s*$',
  '\\b(?:describe|it|test)\\.only\\(',
  '(?<![.\\w])(?:fdescribe|fit)\\(',
  '\\bbinding\\.pry\\b',
  '\\bvar_dump\\(',
  '\\bpdb\\.set_trace\\(\\)|^\\s*breakpoint\\(\\)',
];
const NO_DEBUG_CHECK = /\.(?:md|mdx|markdown|txt|rst|adoc|lock|snap|svg|map)$|(?:^|\/)(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|CHANGELOG[^/]*)$|\.min\.[a-z]+$/i;
const WIP_SUBJECT = /^(?:fixup!|squash!|amend!)|^wip\b/i;
const MAX_FINDINGS = 200;
// Loose version of SECRET_RULES for git log -G, so git only prints the files that matter.
const SECRET_FILTER = 'PRIVATE KEY-----|(AKIA|ASIA)[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_|glpat-|xox[baprs]-|[sr]k_live_|sk-[A-Za-z0-9_-]{32}';
const BIG = { maxBuffer: 512 * 1024 * 1024 };
// The same diff whatever the user's git config says: fixed a/ and b/ prefixes, and the real
// content instead of an external diff or a textconv filter.
const PATCH = ['--no-ext-diff', '--no-textconv', '--no-color', '-U0', '--src-prefix=a/', '--dst-prefix=b/'];

function compile(patterns) {
  const out = [];
  for (const p of patterns || []) {
    try {
      out.push({ source: p, re: new RegExp(p) });
    } catch {
      // An invalid pattern in settings is skipped rather than blocking every push.
    }
  }
  return out;
}

// Added lines of a unified diff (git diff -U0), with their file and new line number. In the
// combined diff of a merge commit, a line counts when it is new compared with every parent.
function* addedLines(diff) {
  const lines = String(diff).split('\n');
  const fromGit = lines.some((l) => l.startsWith('diff --'));
  let file;
  let line = 0;
  let parents = 1;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    // An added line can start with "++ " too; the real header follows a "--- " line.
    if (raw.startsWith('+++ ') && (!fromGit || lines[i - 1]?.startsWith('--- '))) {
      const name = raw.slice(4);
      // Git ends the name with a tab when it contains a space.
      file = name === '/dev/null' ? undefined : name.replace(/^b\//, '').replace(/\t$/, '');
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('diff --')) continue;
    const hunk = /^@(@+) (?:-\d+(?:,\d+)? )+\+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      parents = hunk[1].length;
      line = Number(hunk[2]);
      continue;
    }
    if (!file) continue;
    const marks = raw.slice(0, parents);
    if (marks === '+'.repeat(parents)) {
      yield { file, line, text: raw.slice(parents) };
      line += 1;
    } else if (/^[ +]+$/.test(marks)) {
      line += 1;
    }
  }
}

const lineKey = (l) => `${l.file}\0${l.line}`;

function scanDiff(diff, { debugPatterns = DEFAULT_DEBUG_PATTERNS, max = MAX_FINDINGS } = {}) {
  const debug = compile(debugPatterns);
  const findings = [];
  for (const { file, line, text } of addedLines(diff)) {
    if (findings.length >= max) break;
    const where = `${file}:${line}`;
    const secret = SECRET_RULES.find((r) => r.re.test(text));
    if (secret) {
      findings.push({ kind: 'secret', file, line, text: `Possible ${secret.label} in ${where}` });
      continue;
    }
    // "=======" on its own is also a heading underline in Markdown and similar files.
    if (CONFLICT_MARKER.test(text) || (CONFLICT_DIVIDER.test(text) && !NO_DEBUG_CHECK.test(file))) {
      findings.push({ kind: 'conflict', file, line, text: `Leftover conflict marker in ${where}` });
      continue;
    }
    if (NO_DEBUG_CHECK.test(file)) continue;
    const hit = debug.find((d) => d.re.test(text));
    if (hit) findings.push({ kind: 'debug', file, line, text: `Debug code in ${where}: ${text.trim().slice(0, 80)}` });
  }
  return findings;
}

// Secrets added by any of the commits (git log -p with "%x1e%h" headers), each one once and
// with the oldest commit that added it. The final diff is not enough: removing a secret in a
// later commit leaves it in the history.
function secretsInHistory(log) {
  const found = new Map();
  for (const record of String(log).split(/^\x1e/m).slice(1).reverse()) {
    const end = record.indexOf('\n');
    const commit = record.slice(0, end === -1 ? undefined : end).trim();
    for (const { file, text } of addedLines(record)) {
      for (const { label, re } of SECRET_RULES) {
        const value = re.exec(text)?.[0];
        if (!value) continue;
        // Every private key starts with the same line, so tell those apart by file.
        const shared = label === 'private key';
        const key = shared ? `${file}\0${value}` : value;
        if (!found.has(key)) found.set(key, { file, value, commit, label, shared });
        break;
      }
      if (found.size >= MAX_FINDINGS) return [...found.values()];
    }
  }
  return [...found.values()];
}

async function historyFindings(root, tip, sent) {
  // --text: files marked as binary or "-diff" can hold secrets too.
  const log = await g.git(root, ['log', '-p', '--cc', '--root', '--text', ...PATCH, `-G${SECRET_FILTER}`, '--format=%x1e%h', ...sent], BIG);
  const secrets = secretsInHistory(log);
  if (!secrets.length) return [];
  // Which of them are still in the files, and where. The values go in on stdin, not as arguments.
  const input = `${[...new Set(secrets.map((s) => s.value))].join('\n')}\n`;
  const grep = await g.git(root, ['grep', '-n', '-z', '-a', '-F', '--no-color', '--no-column', '-f', '-', tip], { input, ...BIG }).catch(() => '');
  const places = [];
  for (const l of grep.split('\n')) {
    const m = /^([^\0]*)\0(\d+)[\0:]([\s\S]*)$/.exec(l.slice(tip.length + 1));
    if (m) places.push({ file: m[1], line: Number(m[2]), text: m[3] });
  }
  return secrets.map((s) => {
    const all = places.filter((p) => p.text.includes(s.value));
    const at = all.find((p) => p.file === s.file) || (s.shared ? undefined : all[0]);
    if (at) return { kind: 'secret', file: at.file, line: at.line, text: `Possible ${s.label} in ${at.file}:${at.line}` };
    return { kind: 'secret', file: s.file, hash: s.commit, text: `Possible ${s.label} in ${s.file}, added in commit ${s.commit} and removed later. It is still in the history you push` };
  });
}

function checkCommits(commits, { expectedEmail, ticketPattern } = {}) {
  const findings = [];
  let ticket;
  if (ticketPattern) {
    try {
      ticket = new RegExp(ticketPattern);
    } catch {
      ticket = undefined;
    }
  }
  for (const c of commits) {
    const label = `${c.short} "${c.subject}"`;
    if (expectedEmail && c.email && c.email.toLowerCase() !== expectedEmail.toLowerCase()) {
      findings.push({ kind: 'identity', hash: c.hash, text: `${label} was committed as ${c.email}, but this repository's identity rule expects ${expectedEmail}` });
    }
    if (WIP_SUBJECT.test(c.subject || '')) findings.push({ kind: 'wip', hash: c.hash, text: `${label} looks like a fixup or work-in-progress commit` });
    if (ticket && !ticket.test(`${c.subject}\n${c.body || ''}`)) findings.push({ kind: 'ticket', hash: c.hash, text: `${label} has no ticket reference (${ticketPattern})` });
  }
  return findings;
}

function checkSizes(entries, maxKB) {
  if (!maxKB) return [];
  return entries.filter((e) => e.size > maxKB * 1024).map((e) => ({ kind: 'size', file: e.path, text: `${e.path} is ${(e.size / 1024 / 1024).toFixed(1)} MB (limit ${maxKB >= 1024 ? `${(maxKB / 1024).toFixed(1)} MB` : `${maxKB} KB`})` }));
}

// What pushing `tip` to `target` would send, as git log arguments, and the commits to compare
// the result with: the remote's copy of the branch and the base branch. Only what is on the
// target counts as published. A commit on another remote, or only on your own main, is sent too.
async function pushRange(root, tip, target, published) {
  const [names, main, resolved] = await Promise.all([g.remoteNames(root), g.remoteName(root), g.resolveBases(root)]);
  const base = resolved[0];
  const baseIsPublic = !!base && names.includes(main) && base.startsWith(`${main}/`);
  const known = published && (await g.refExists(root, published)) ? published : undefined;
  const not = [];
  if (known) not.push(known);
  if (names.includes(target.remote)) not.push(`--remotes=${target.remote}`);
  if (baseIsPublic) not.push(`refs/remotes/${base}`);
  else if (base && !names.length) not.push(base);

  const candidates = [];
  if (names.includes(target.remote)) candidates.push([`refs/remotes/${target.remote}/${target.ref}`, `${target.remote}/${target.ref}`]);
  if (known) candidates.push([known, `${target.ref} on the remote`]);
  if (base) candidates.push([base, g.shortRef(base)]);
  const bases = [];
  for (const [ref, label] of candidates) {
    if (!(await g.refExists(root, ref))) continue;
    const from = (await g.git(root, ['merge-base', ref, tip]).catch(() => '')).trim();
    if (from && !bases.some((b) => b.from === from)) bases.push({ from, label });
  }
  return { bases, sent: [tip, '--not', ...not, '--'] };
}

async function expectedIdentity(root) {
  try {
    const identities = require('./identities');
    const url = (await g.git(root, ['remote', 'get-url', await g.remoteName(root)])).trim();
    return identities.matchIdentity(identities.identities(), url);
  } catch {
    return undefined;
  }
}

// Debug code and conflict markers in lines that are new compared with every base: a line that
// is new to only one of them came in through a merge.
async function lineFindings(root, tip, bases, debugPatterns) {
  const diff = bases.length ? await g.git(root, ['diff', ...PATCH, bases[0].from, tip], BIG) : await g.git(root, ['show', ...PATCH, '--format=', tip], BIG);
  let found = scanDiff(diff, { debugPatterns, max: Infinity }).filter((f) => f.kind !== 'secret');
  for (const { from } of bases.slice(1)) {
    const files = [...new Set(found.map((f) => f.file))];
    if (!files.length) break;
    // Names git had to quote cannot be used as a path.
    const paths = files.length > 500 || files.some((f) => f.startsWith('"')) ? [] : files.map((f) => `:(literal)${f}`);
    const other = await g.git(root, ['diff', ...PATCH, from, tip, '--', ...paths], BIG).catch(() => undefined);
    // Better a finding too many than no check at all.
    if (other === undefined) continue;
    const lines = new Set(Array.from(addedLines(other), lineKey));
    found = found.filter((f) => lines.has(lineKey(f)));
  }
  return found.slice(0, MAX_FINDINGS);
}

// Checks what pushing the branch would send. `target` and `published` say where it goes and
// what is there now; `tip` is the commit being pushed.
async function runChecks(root, branch, { target, published, tip } = {}) {
  const cfg = g.config();
  const head = tip || (await g.git(root, ['rev-parse', '--verify', `${branch ? `refs/heads/${branch}` : 'HEAD'}^{commit}`])).trim();
  const to = target || (branch && (await g.pushTarget(root, branch).catch(() => undefined))) || { remote: await g.remoteName(root), ref: branch };
  const { bases, sent } = await pushRange(root, head, to, published);
  const start = bases[0];
  const [commits, secrets, lines, expected] = await Promise.all([
    g.logCommits(root, ['--no-merges', '-n200', ...sent]),
    historyFindings(root, head, sent),
    lineFindings(root, head, bases, cfg.get('prePush.debugPatterns', DEFAULT_DEBUG_PATTERNS)),
    expectedIdentity(root),
  ]);
  const findings = [...secrets, ...lines, ...checkCommits(commits, { expectedEmail: expected?.email, ticketPattern: cfg.get('prePush.ticketPattern', '') })];
  const maxKB = cfg.get('prePush.maxFileSizeKB', 5120);
  if (maxKB && start) {
    const names = await Promise.all(bases.map((b) => g.git(root, ['diff', '--name-only', '-z', '--diff-filter=AM', b.from, head]).then((o) => new Set(o.split('\0').filter(Boolean)))));
    const changed = new Set([...names[0]].filter((n) => names.every((s) => s.has(n))));
    if (changed.size) {
      const entries = (await g.git(root, ['ls-tree', '-r', '-l', '-z', head]))
        .split('\0')
        .map((rec) => /^\d+ blob \w+\s+(\d+)\t(.*)$/s.exec(rec))
        .filter((m) => m && changed.has(m[2]))
        .map((m) => ({ path: m[2], size: Number(m[1]) }));
      findings.push(...checkSizes(entries, maxKB));
    }
  }
  return { findings, commits: commits.length, against: start?.label };
}

const KIND_TITLES = {
  secret: 'Possible secrets',
  conflict: 'Conflict markers',
  debug: 'Debug code',
  size: 'Large files',
  identity: 'Committed as someone else',
  wip: 'Fixup and WIP commits',
  ticket: 'Missing ticket reference',
};

function report(branch, result) {
  const lines = [`# Pre-push checks for ${branch || 'HEAD'}`, '', `${result.commits} commit${result.commits === 1 ? '' : 's'} checked${result.against ? ` against ${result.against}` : ''}.`, ''];
  if (!result.findings.length) lines.push('No problems found.');
  for (const [kind, title] of Object.entries(KIND_TITLES)) {
    const items = result.findings.filter((f) => f.kind === kind);
    if (!items.length) continue;
    lines.push(`## ${title} (${items.length})`, '', ...items.map((f) => `- ${f.text}`), '');
  }
  lines.push('', 'Change these checks with the `gitCompass.prePush.*` settings.');
  return lines.join('\n');
}

async function showReport(branch, result) {
  const doc = await vscode.workspace.openTextDocument({ content: report(branch, result), language: 'markdown' });
  await vscode.window.showTextDocument(doc, { preview: true });
}

function summary(findings, max = 8) {
  const shown = findings.slice(0, max).map((f) => `• ${f.text}`);
  if (findings.length > max) shown.push(`…and ${findings.length - max} more`);
  return shown.join('\n');
}

// Returns true when the push should go ahead.
async function gate(root, branch, options) {
  if (!g.config().get('prePush.enabled', true)) return true;
  let result;
  try {
    result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Checking commits before push…' }, () => runChecks(root, branch, options));
  } catch (e) {
    const go = await vscode.window.showWarningMessage(
      `The checks before pushing ${branch} could not run`,
      { modal: true, detail: `${e.message}\n\nNothing was checked for secrets, debug code or conflict markers.` },
      'Push Anyway'
    );
    return go === 'Push Anyway';
  }
  if (!result.findings.length) return true;
  const n = result.findings.length;
  const pick = await vscode.window.showWarningMessage(
    `Before you push ${branch}: ${n} thing${n === 1 ? '' : 's'} to check`,
    { modal: true, detail: `${summary(result.findings)}\n\nTurn these checks off with gitCompass.prePush.enabled.` },
    'Push Anyway',
    'Show Details'
  );
  if (pick === 'Show Details') await showReport(branch, result);
  return pick === 'Push Anyway';
}

async function checkNow() {
  const root = g.requireRepo();
  const branch = (await g.git(root, ['symbolic-ref', '--short', '-q', 'HEAD']).catch(() => '')).trim();
  const result = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Checking commits before push…' }, () => runChecks(root, branch));
  if (!result.findings.length) {
    vscode.window.showInformationMessage(`Pre-push checks: ${result.commits} commit${result.commits === 1 ? '' : 's'} checked${result.against ? ` against ${result.against}` : ''}, no problems found.`);
    return result;
  }
  await showReport(branch, result);
  return result;
}

function register(context) {
  context.subscriptions.push(
    vscode.commands.registerCommand('gitCompass.prePush.check', async () => {
      try {
        await g.getGitApi();
        await checkNow();
      } catch (e) {
        vscode.window.showErrorMessage(`Git Compass: ${e.message}`);
      }
    })
  );
}

module.exports = { register, gate, runChecks, checkNow, scanDiff, secretsInHistory, checkCommits, checkSizes, addedLines, report, DEFAULT_DEBUG_PATTERNS };
