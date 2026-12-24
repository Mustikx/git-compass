// Bugs that reached a release, each reproduced against real repositories.
const { vscode, state, reset, makeRepo, createContext } = require('./helpers/vscode');
const { createRepo } = require('./helpers/repo');
const { test, beforeEach, afterEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

// Global git config writes must never touch the real one.
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-compass-reg-')));
process.env.GIT_CONFIG_GLOBAL = path.join(home, 'gitconfig');

const g = require('../git');
const ai = require('../ai');
const conflicts = require('../conflicts');
const forge = require('../forge');
const graph = require('../graph');
const identities = require('../identities');
const pr = require('../pullRequests');
const prePush = require('../prePush');
const providers = require('../aiProviders');
const recovery = require('../recovery');
const views = require('../views');

const AWS = 'AKIA' + 'ABCDEFGHIJKLMNOP';
const LOG = 'console' + '.log(';
const repos = [];
const showWarning = vscode.window.showWarningMessage;
const showInformation = vscode.window.showInformationMessage;

function repo() {
  const r = createRepo();
  repos.push(r.root);
  r.write('a.txt', 'one\n');
  r.commit('init');
  return r;
}

function bare(name = 'origin') {
  const dir = fs.mkdtempSync(path.join(home, `${name}-`));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', dir]);
  return dir;
}

function withRemote(name = 'origin') {
  const r = repo();
  r.remote = bare(name);
  r.git('remote', 'add', name, r.remote);
  r.git('push', '-q', '-u', name, 'main');
  return r;
}

async function open(r, branch) {
  state.repos = [makeRepo(r.root, branch)];
  await g.getGitApi();
}

// Presses the first button of every warning and records what was asked.
function agree(before = () => {}) {
  const asked = [];
  vscode.window.showWarningMessage = async (message, options, ...buttons) => {
    asked.push(`${message}\n${options?.detail || ''}`);
    await before();
    return buttons[0];
  };
  return asked;
}

// Registered features start timers; stop them after each test.
const contexts = [];
function context() {
  const c = createContext();
  contexts.push(c);
  return c;
}

const treeOf = (id) => state.trees.get(`gitCompass.views.${id}`).provider;
const errors = () => state.messages.filter(([kind]) => kind === 'error').map(([, text]) => text);

beforeEach(() => {
  reset();
  g.clearBaseCache();
  vscode.window.showWarningMessage = showWarning;
  vscode.window.showInformationMessage = showInformation;
  vscode.workspace.textDocuments = [];
  fs.writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = Test User\n\temail = test@example.com\n');
});

afterEach(() => contexts.splice(0).forEach((c) => c.subscriptions.forEach((d) => d?.dispose?.())));

after(() => {
  pr.setGhRunner();
  forge.setRunners();
  for (const dir of [...repos, home]) fs.rmSync(dir, { recursive: true, force: true });
});

test('the pull request form never pushes another branch than its own', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'featA');
  r.write('a.txt', 'A\n');
  r.commit('A work');
  r.git('push', '-q', '-u', 'origin', 'featA');
  r.git('switch', '-q', '-c', 'featB');
  r.write('b.txt', 'B\n');
  r.commit('B unfinished');
  await open(r, 'featB');
  pr.setGhRunner(async () => 'https://github.com/a/b/pull/1');
  agree();
  await assert.rejects(pr.submitPullRequest(r.root, 'featA', { title: 'A', base: 'origin/main' }), /form is for featA, but you are now on featB/);
  assert.equal(r.git('--git-dir', r.remote, 'log', '-1', '--format=%s', 'featA').trim(), 'A work');

  // Even when the switch happens while the confirmation is open, only featA is pushed.
  r.git('switch', '-q', 'featA');
  r.write('a.txt', 'A2\n');
  r.commit('A more');
  agree(() => r.git('switch', '-q', 'featB'));
  await pr.submitPullRequest(r.root, 'featA', { title: 'A', base: 'origin/main' });
  assert.equal(r.git('--git-dir', r.remote, 'log', '-1', '--format=%s', 'featA').trim(), 'A more');
});

test('work from a fork is pushed to the fork', async () => {
  const r = withRemote();
  const fork = bare('fork');
  r.git('push', '-q', fork, 'main:main');
  r.git('switch', '-q', '-c', 'ann/main');
  for (const key of ['remote', 'pushRemote']) r.git('config', `branch.ann/main.${key}`, fork);
  r.git('config', 'branch.ann/main.merge', 'refs/heads/main');
  r.write('fix.txt', 'fix\n');
  r.commit('resolve');
  await open(r, 'ann/main');
  const asked = agree();
  assert.equal(await pr.pushCurrentBranch(r.root), true);
  assert.ok(asked.some((a) => a.includes(fork)));
  assert.equal(r.git('--git-dir', fork, 'log', '-1', '--format=%s', 'main').trim(), 'resolve');
  assert.equal(r.git('--git-dir', r.remote, 'for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads').trim(), 'main');

  // Pulling from the base branch but pushing elsewhere must not push over the base branch.
  r.git('switch', '-q', '-c', 'feature');
  r.git('config', 'branch.feature.remote', 'origin');
  r.git('config', 'branch.feature.merge', 'refs/heads/main');
  r.git('config', 'branch.feature.pushRemote', fork);
  assert.equal((await pr.pushTarget(r.root, 'feature')).ref, 'feature');
  r.git('config', 'branch.feature.merge', 'refs/pull/4/head');
  await assert.rejects(pr.pushTarget(r.root, 'feature'), /fork you cannot push to/);
});

test('a branch is not "already pushed" because another one ends with its name', async () => {
  const r = withRemote();
  r.git('push', '-q', 'origin', 'main:refs/heads/fix/login');
  r.git('switch', '-q', '-c', 'login');
  assert.equal(await pr.needsPush(r.root, 'login'), true);
  r.git('push', '-q', 'origin', 'login');
  assert.equal(await pr.needsPush(r.root, 'login'), false);
});

test('everything works when the remote is not called origin', async () => {
  const r = withRemote('upstream');
  r.git('switch', '-q', '-c', 'feature');
  r.write('f.txt', 'f\n');
  r.commit('feature');
  await open(r, 'feature');
  assert.equal(await g.remoteName(r.root), 'upstream');
  assert.deepEqual(await g.resolveBases(r.root), ['upstream/main']);
  assert.equal(g.shortRef('upstream/main'), 'main');
  assert.deepEqual(await pr.baseOptions(r.root, 'feature'), ['upstream/main']);
  agree();
  assert.equal(await pr.pushCurrentBranch(r.root), true);
  assert.equal(r.git('rev-parse', '--abbrev-ref', 'feature@{u}').trim(), 'upstream/feature');
  // origin wins as soon as there is one.
  r.git('remote', 'add', 'origin', r.remote);
  g.clearBaseCache();
  assert.equal(await g.remoteName(r.root), 'origin');
});

test('the base branch is found once it exists', async () => {
  const r = createRepo();
  repos.push(r.root);
  assert.deepEqual(await g.resolveBases(r.root), []);
  r.write('a', '1');
  r.commit('first');
  assert.deepEqual(await g.resolveBases(r.root), ['main']);
});

test('pre-push checks leave out what a merge brought in', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.write('mine.js', 'ok();\n');
  r.commit('mine');
  r.git('push', '-q', '-u', 'origin', 'feature');
  r.git('switch', '-q', 'main');
  r.write('theirs.js', `${LOG}1);\n`);
  r.git('add', '-A');
  r.git('commit', '-q', '--author', 'Ann <ann@example.com>', '-m', 'WIP ann');
  r.git('push', '-q', 'origin', 'main');
  r.git('switch', '-q', 'feature');
  r.git('merge', '-q', '--no-edit', 'origin/main');
  assert.deepEqual((await prePush.runChecks(r.root, 'feature')).findings, []);
  r.write('mine.js', `${LOG}2);\n`);
  r.commit('more of mine');
  assert.deepEqual((await prePush.runChecks(r.root, 'feature')).findings.map((f) => f.file), ['mine.js']);
});

test('pre-push checks find a secret that a later commit removed', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.write('key.txt', `${AWS}\n`);
  r.commit('add key');
  const added = r.git('rev-parse', '--short', 'HEAD').trim();
  r.write('key.txt', 'gone\n');
  r.commit('remove key');
  const { findings } = await prePush.runChecks(r.root, 'feature');
  assert.equal(findings.length, 1);
  assert.match(findings[0].text, new RegExp(`AWS access key in key\\.txt, added in commit ${added} and removed later`));
  // Still there: reported once, at its line.
  r.write('key.txt', `${AWS}\n`);
  r.commit('key again');
  assert.deepEqual((await prePush.runChecks(r.root, 'feature')).findings.map((f) => f.text), ['Possible AWS access key in key.txt:1']);
});

test('pre-push checks: heading underlines, names with spaces and checks that cannot run', async () => {
  const added = (file) => `+++ b/${file}\n@@ -0,0 +1,2 @@\n+Install\n+=======\n`;
  assert.deepEqual(prePush.scanDiff(added('README.rst')), []);
  assert.deepEqual(prePush.scanDiff(added('app.js')).map((f) => f.kind), ['conflict']);
  assert.deepEqual(prePush.scanDiff(`+++ b/my notes.md\t\n@@ -0,0 +1 @@\n+${LOG}1)\n`), []);
  const asked = agree();
  assert.equal(await prePush.gate(path.join(home, 'nowhere'), 'feature'), true);
  assert.match(asked[0], /could not run[\s\S]*Nothing was checked/);
  vscode.window.showWarningMessage = async () => undefined;
  assert.equal(await prePush.gate(path.join(home, 'nowhere'), 'feature'), false);
});

test('stashes are dropped and popped by identity, not by position', async () => {
  const r = repo();
  r.write('a.txt', 'old\n');
  r.write('new file.js', 'x\n');
  r.git('stash', 'push', '-q', '-u', '-m', 'old one');
  await open(r);
  views.register(context());
  const [node] = await treeOf('stashes').getChildren();
  const files = await treeOf('stashes').getChildren(node);
  assert.deepEqual(files.map((f) => f.change.path), ['a.txt', 'new file.js']);
  await state.commands.get('gitCompass.openChanges')(files[1]);
  const right = state.executed.find(([id]) => id === 'vscode.diff')[1][1];
  assert.equal(Buffer.from(await g.revisionFs.readFile(right)).toString(), 'x\n');

  // A new stash arrives while the confirmation is open.
  agree(() => {
    r.write('a.txt', 'important\n');
    r.git('stash', 'push', '-q', '-m', 'important');
  });
  await state.commands.get('gitCompass.stash.drop')(node);
  assert.match(r.git('stash', 'list'), /^stash@\{0\}: On main: important\n$/);
  agree();
  await state.commands.get('gitCompass.stash.pop')(node);
  assert.match(errors()[0], /not in the list any more/);
  assert.match(r.git('stash', 'list'), /important/);
});

test('line history follows the line, not its number', async () => {
  const r = repo();
  r.write('f.txt', 'one\ntwo\nthree\n');
  r.commit('first');
  r.write('f.txt', 'one\ntwo\nTHREE\n');
  r.commit('change three');
  r.write('f.txt', 'new1\nnew2\none\ntwo\nTHREE\n');
  await open(r);
  const uri = vscode.Uri.file(path.join(r.root, 'f.txt'));
  const at = async (line, doc = {}) => {
    const document = { uri, isDirty: false, ...doc };
    vscode.workspace.textDocuments = [document];
    state.activeEditor = { document, selection: { start: { line: line - 1, character: 0 }, end: { line: line - 1, character: 0 } } };
    views.register(context());
    await new Promise((done) => setTimeout(done, 450));
    return (await treeOf('lineHistory').getChildren()).map((n) => n.commit.subject);
  };
  assert.deepEqual(await at(3), ['first']);
  assert.deepEqual(await at(5), ['change three', 'first']);
  assert.deepEqual(await at(1), []);
  assert.equal(state.trees.get('gitCompass.views.lineHistory').message, 'These lines are not committed yet.');
  // Edits that are not saved yet count too.
  assert.deepEqual(await at(4, { isDirty: true, getText: () => 'x\ny\nz\none\ntwo\nTHREE\n' }), ['first']);
});

test('headLines maps added, removed and changed lines', () => {
  const diff = '@@ -0,0 +1,2 @@\n+a\n+b\n@@ -4,2 +5,0 @@\n-c\n-d\n@@ -8 +8,2 @@\n-e\n+f\n+g\n';
  assert.equal(views.headLines(diff, 1, 2), undefined);
  assert.deepEqual(views.headLines(diff, 3, 3), { start: 1, end: 1 });
  assert.deepEqual(views.headLines(diff, 5, 6), { start: 3, end: 6 });
  assert.deepEqual(views.headLines(diff, 9, 9), { start: 8, end: 8 });
  assert.deepEqual(views.headLines(diff, 10, 10), { start: 9, end: 9 });
  assert.deepEqual(views.headLines('', 4, 6), { start: 4, end: 6 });
});

test('revision files are raw bytes, and HEAD reloads after a commit', async () => {
  const r = repo();
  const bytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff, 0xfe]);
  fs.writeFileSync(path.join(r.root, 'pic.png'), bytes);
  const sha = r.commit('picture');
  const head = g.refUri(r.root, 'a.txt', 'HEAD');
  const image = g.refUri(r.root, 'pic.png', sha);
  assert.deepEqual(Buffer.from(await g.revisionFs.readFile(image)), bytes);
  assert.equal((await g.revisionFs.stat(image)).size, bytes.length);
  assert.equal((await g.revisionFs.readFile(g.refUri(r.root, 'missing', sha))).length, 0);
  assert.throws(() => g.revisionFs.writeFile(head), /No permission/);

  const fired = [];
  const sub = g.revisionFs.onDidChangeFile((events) => fired.push(...events.map((e) => e.uri.toString())));
  const before = (await g.revisionFs.stat(head)).mtime;
  vscode.workspace.textDocuments = [{ uri: head }, { uri: image }];
  g.refreshRevisions();
  sub.dispose();
  assert.deepEqual(fired, [head.toString()]);
  assert.ok((await g.revisionFs.stat(head)).mtime > before);

  await g.openDiff(g.refUri(r.root, 'pic.png', ''), image, 'added');
  assert.deepEqual(state.executed.at(-1).slice(0, 1), ['vscode.open']);
});

test('the active repository stays put when a webview takes the focus', async () => {
  const [a, b] = [repo(), repo()];
  state.repos = [makeRepo(a.root), makeRepo(b.root)];
  await g.getGitApi();
  state.activeEditor = { document: { uri: vscode.Uri.file(path.join(b.root, 'a.txt')) } };
  assert.equal(g.activeRepo().rootUri.fsPath, b.root);
  state.activeEditor = undefined;
  assert.equal(g.activeRepo().rootUri.fsPath, b.root);
  state.repos = [makeRepo(a.root)];
  assert.equal(g.activeRepo().rootUri.fsPath, a.root);
});

test('switching identity keeps an SSH command somebody set themselves', async () => {
  const r = repo();
  const ssh = () => execFileSync('git', ['config', '--local', '--default', '', '--get', 'core.sshCommand'], { cwd: r.root, encoding: 'utf8' }).trim();
  const plain = { label: 'Work', name: 'W', email: 'w@example.com' };
  const keyed = { label: 'Home', name: 'H', email: 'h@example.com', sshKey: '/keys/home' };
  const apply = (i) => identities.applyIdentity(r.root, i, 'repository', { switchGithub: false });
  r.git('config', 'core.sshCommand', 'ssh -i ~/.ssh/client');
  assert.match((await apply(plain)).join(), /was kept/);
  assert.equal(ssh(), 'ssh -i ~/.ssh/client');
  await apply(keyed);
  assert.equal(ssh(), identities.sshCommandFor('/keys/home'));
  await apply(keyed);
  await apply(plain);
  assert.equal(ssh(), 'ssh -i ~/.ssh/client');

  // A key set by a version that did not record it is still recognised.
  r.git('config', 'core.sshCommand', identities.sshCommandFor('/keys/home'));
  state.config['gitCompass.identities'] = [keyed];
  await apply(plain);
  assert.equal(ssh(), '');
});

test('"All repositories" also changes the repository it is used in', async () => {
  const r = repo();
  const notes = await identities.applyIdentity(r.root, { label: 'N', name: 'New', email: 'new@example.com' }, 'global', { switchGithub: false });
  assert.equal(r.git('config', 'user.email').trim(), 'new@example.com');
  assert.match(notes.join(), /own name and email/);
});

test('pull requests from forks open in their own worktree, also the second time', async () => {
  const r = withRemote();
  r.git('push', '-q', 'origin', 'main:refs/pull/8/head');
  await open(r);
  views.register(context());
  repos.push(`${r.root}-pr-8`);
  const node = { root: r.root, pr: { number: 8, headRefName: 'main', isCrossRepository: true } };
  await state.commands.get('gitCompass.launchpad.openWorktree')(node);
  await state.commands.get('gitCompass.launchpad.openWorktree')(node);
  const said = state.messages.filter(([kind]) => kind === 'info').map(([, m]) => m);
  assert.deepEqual(errors(), []);
  // Compare folders, not text: Windows has more than one way to write the same path.
  for (const [i, start] of ['Worktree ready', 'Already checked out'].entries()) {
    const [, folder] = new RegExp(`^${start} for #8 at (.+?)\\. (?:Install|Commits) `).exec(said[i]);
    assert.ok(g.samePath(folder, `${r.root}-pr-8`), said[i]);
  }
});

test('a conflicting squash merge does not point to Continue', async () => {
  const r = repo();
  r.git('switch', '-q', '-c', 'side');
  r.write('a.txt', 'side\n');
  r.commit('side');
  r.git('switch', '-q', 'main');
  r.write('a.txt', 'main\n');
  r.commit('main');
  await open(r);
  assert.equal(await pr.mergeBranch(r.root, 'side', 'squash'), 'conflicts');
  const [, text] = state.messages.find(([kind]) => kind === 'warning');
  assert.match(text, /then commit the result/);
  assert.doesNotMatch(text, /Continue/);
});

test('a branch and a tag may share a name', async () => {
  const r = repo();
  r.git('switch', '-q', '-c', 'release');
  r.write('r.txt', 'r\n');
  r.commit('on the branch');
  r.git('switch', '-q', 'main');
  r.git('tag', 'release');
  await open(r);
  views.register(context());
  const node = (await treeOf('branches').getChildren()).find((n) => n.branch.name === 'release');
  assert.equal((await treeOf('branches').getChildren(node))[0].commit.subject, 'on the branch');
  pr.register(context());
  state.answers = [(items) => items.find((i) => i.id === 'ffonly')];
  await state.commands.get('gitCompass.branch.merge')(node);
  assert.deepEqual(errors(), []);
  assert.equal(r.git('log', '-1', '--format=%s').trim(), 'on the branch');
});

test('signatures: hidden from parsed logs, and kept when squashing', async () => {
  const r = repo();
  const key = path.join(home, 'signing');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
  for (const [k, v] of [['gpg.format', 'ssh'], ['user.signingkey', `${key}.pub`], ['commit.gpgsign', 'true'], ['log.showSignature', 'true']]) r.git('config', k, v);
  for (const n of ['one', 'two']) {
    r.write('a.txt', n);
    r.commit(n);
  }
  assert.deepEqual((await graph.readGraph(r.root, 'all', 10)).rows.map((x) => x.subject), ['two', 'one', 'init']);
  assert.equal((await recovery.readReflog(r.root))[0].message, 'two');
  agree();
  state.answers = ['both'];
  await recovery.squashFrom({ root: r.root, commit: (await g.logCommits(r.root, ['-1', '--skip=1']))[0] });
  assert.match(r.git('cat-file', 'commit', 'HEAD'), /^gpgsig /m);
  assert.match(r.git('cat-file', 'commit', 'HEAD'), /\nboth\n/);
});

test('AI: first commit, cut-off answers and whole files', async () => {
  const r = createRepo();
  repos.push(r.root);
  r.write('a.txt', '1\n');
  r.git('add', '-A');
  await open(r);
  ai.register(context());
  Object.assign(state.config, { 'gitCompass.ai.provider': 'cli', 'gitCompass.ai.cli.command': process.execPath, 'gitCompass.ai.cli.args': ['-e', 'console' + ".log('feat: first')"] });
  state.answers = ['Continue'];
  await state.commands.get('gitCompass.ai.generateCommitMessage')();
  assert.deepEqual(errors(), []);
  assert.equal(state.repos[0].inputBox.value, 'feat: first');

  assert.throws(() => providers.parseAnthropicResponse({ stop_reason: 'max_tokens', content: [{ type: 'text', text: 'half' }] }), providers.CutOffError);
  assert.equal(conflicts.fileFromAnswer('```js\na\n\nb\n```', 'old\n'), 'a\n\nb\n');
  assert.equal(conflicts.fileFromAnswer('a\nb', 'old\n'), 'a\nb\n');
  assert.equal(conflicts.fileFromAnswer('a\nb\n', 'old'), 'a\nb');
});

test('AI review reads GitLab merge requests with glab', async () => {
  const calls = [];
  forge.setRunners({
    glab: async (_cwd, args) => {
      calls.push(args.join(' '));
      if (args[1] === 'diff') return 'diff --git a/x b/x\n';
      return JSON.stringify({ title: 'Add x', description: 'why', source_branch: 'x', target_branch: 'main' });
    },
  });
  const r = await forge.readRequest('/repo', 5, 'gitlab');
  assert.deepEqual(calls.sort(), ['mr diff 5 --raw --color=never', 'mr view 5 --output json']);
  assert.deepEqual(r, { diff: 'diff --git a/x b/x\n', title: 'Add x', body: 'why', headRefName: 'x', baseRefName: 'main' });
});

// ---- What is checked is what is pushed --------------------------------------------------

const KEY_LINE = `key = ${AWS}`;
const kinds = (result) => result.findings.map((f) => f.kind);

function withKeyIn(r, branch) {
  r.git('switch', '-q', '-c', branch);
  r.write('k.txt', `${KEY_LINE}\n`);
  r.commit(`key on ${branch}`);
}

test('the pushed branch is checked, whatever is checked out by then', async () => {
  const r = withRemote();
  r.git('branch', 'clean');
  withKeyIn(r, 'dirty');
  await open(r, 'dirty');
  const { remoteSha } = g;
  g.remoteSha = async (...args) => {
    const sha = await remoteSha(...args);
    r.git('switch', '-q', 'clean');
    return sha;
  };
  try {
    const asked = [];
    vscode.window.showWarningMessage = async (message, options) => void asked.push(`${message} ${options?.detail}`);
    assert.equal(await pr.pushCurrentBranch(r.root), false);
    assert.match(asked[0], /AWS access key in k\.txt:1/);
  } finally {
    g.remoteSha = remoteSha;
  }
});

test('commits made while the push is being confirmed are not pushed unchecked', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.write('f.txt', 'f\n');
  r.commit('checked');
  await open(r, 'feature');
  agree(() => {
    r.write('late.txt', `${KEY_LINE}\n`);
    r.commit('late');
  });
  await assert.rejects(pr.pushCurrentBranch(r.root), /changed after it was checked/);
  assert.equal(r.git('ls-remote', r.remote, 'refs/heads/feature'), '');
});

test('a secret on another remote still counts for the one you push to', async () => {
  const r = withRemote();
  r.git('remote', 'add', 'private', bare('private'));
  withKeyIn(r, 'feature');
  r.write('k.txt', 'gone\n');
  r.commit('remove key');
  r.git('push', '-q', 'private', 'feature');
  const result = await prePush.runChecks(r.root, 'feature');
  assert.deepEqual(kinds(result), ['secret']);
  assert.equal(result.commits, 2);
});

test('a secret already on origin still counts when pushing to a fork', async () => {
  const r = withRemote();
  const fork = bare('fork');
  withKeyIn(r, 'feature');
  r.git('push', '-q', '-u', 'origin', 'feature');
  r.git('config', 'branch.feature.pushRemote', fork);
  await open(r, 'feature');
  const asked = agree();
  await pr.pushCurrentBranch(r.root);
  assert.match(asked[0], /AWS access key in k\.txt:1/);
});

test('a base branch that is not on the remote is part of what is pushed', async () => {
  const r = repo();
  r.git('remote', 'add', 'origin', bare());
  r.write('k.txt', `${KEY_LINE}\n`);
  r.write('old.js', `${LOG}1);\n`);
  r.commit('key on main');
  r.git('switch', '-q', '-c', 'feature');
  r.write('f.txt', 'f\n');
  r.commit('feature');
  // The secret is reported; debug code that is on main already is not new in this branch.
  assert.deepEqual(kinds(await prePush.runChecks(r.root, 'feature')), ['secret']);
});

test('a secret that came in with a merge commit is found', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'side');
  r.write('s.txt', 's\n');
  r.commit('side');
  r.git('switch', '-q', '-c', 'feature', 'main');
  r.write('f.txt', 'f\n');
  r.commit('feature');
  r.git('merge', '-q', '--no-commit', '--no-ff', 'side');
  r.write('s.txt', `s\n${KEY_LINE}\n`);
  r.commit('merge side');
  r.write('s.txt', 's\n');
  r.commit('remove key');
  const { findings } = await prePush.runChecks(r.root, 'feature');
  assert.equal(findings.length, 1);
  assert.match(findings[0].text, /AWS access key in s\.txt, added in commit/);
});

test('a branch is pushed to the remote it tracks, like git push', async () => {
  const r = withRemote('alpha');
  const beta = bare('beta');
  r.git('remote', 'add', 'beta', beta);
  r.git('switch', '-q', '-c', 'work');
  r.git('push', '-q', '-u', 'beta', 'work');
  r.write('w.txt', 'w\n');
  r.commit('more work');
  r.git('switch', '-q', 'main');
  await g.remoteName(r.root);
  r.git('switch', '-q', 'work');
  await open(r, 'work');
  agree();
  assert.equal(await pr.pushCurrentBranch(r.root), true);
  assert.equal(r.git('rev-parse', '--abbrev-ref', 'work@{u}').trim(), 'beta/work');
  assert.equal(r.git('--git-dir', beta, 'log', '-1', '--format=%s', 'work').trim(), 'more work');
  assert.equal(r.git('ls-remote', r.remote, 'refs/heads/work'), '');
  // A branch that only started from another remote's main is still a branch of its own.
  r.git('config', 'branch.work.merge', 'refs/heads/main');
  assert.deepEqual([(await pr.pushTarget(r.root, 'work')).remote, (await pr.pushTarget(r.root, 'work')).ref], ['alpha', 'work']);
});

test('push targets: protected names, renamed fork branches and pull request heads', async () => {
  const r = withRemote();
  r.git('remote', 'add', 'upstream', bare('upstream'));
  r.git('switch', '-q', '-c', 'hot/main');
  for (const key of ['remote', 'pushRemote']) r.git('config', `branch.hot/main.${key}`, 'upstream');
  r.git('config', 'branch.hot/main.merge', 'refs/heads/main');
  await open(r, 'hot/main');
  await assert.rejects(pr.pushCurrentBranch(r.root), /main is a protected branch/);

  const url = 'https://github.com/ann/app.git';
  r.git('switch', '-q', '-c', 'review-ann');
  for (const key of ['remote', 'pushRemote']) r.git('config', `branch.review-ann.${key}`, url);
  r.git('config', 'branch.review-ann.merge', 'refs/heads/patch-1');
  const target = await pr.pushTarget(r.root, 'review-ann');
  assert.equal(target.ref, 'patch-1');
  assert.equal(await pr.headFor(r.root, target), 'ann:patch-1');
  assert.equal(await pr.headFor(r.root, { remote: 'origin', ref: 'x' }), 'x');
});

test('a fork that is already a remote becomes the push target after checking out its pull request', async () => {
  const r = withRemote();
  const ann = bare('ann');
  r.git('remote', 'add', 'ann', ann);
  r.git('push', '-q', 'ann', 'main:patch-1');
  r.git('fetch', '-q', 'ann');
  await open(r);
  pr.setGhRunner(async () => r.git('switch', '-q', '-c', 'patch-1', '--track', 'ann/patch-1'));
  agree();
  vscode.window.showInformationMessage = async () => undefined;
  await pr.resolvePrConflicts({ root: r.root, pr: { number: 3, headRefName: 'patch-1', baseRefName: 'main', isCrossRepository: true, forge: 'github' } });
  assert.equal((await pr.pushTarget(r.root, 'patch-1')).remote, 'ann');
});

test('"All repositories" drops an SSH key that belonged to the previous identity', async () => {
  const r = repo();
  const ssh = () => execFileSync('git', ['config', '--local', '--default', '', '--get', 'core.sshCommand'], { cwd: r.root, encoding: 'utf8' }).trim();
  const keyed = { label: 'Home', name: 'H', email: 'h@example.com', sshKey: '/keys/home' };
  const plain = { label: 'Work', name: 'W', email: 'w@example.com' };
  const apply = (i, scope = 'repository') => identities.applyIdentity(r.root, i, scope, { switchGithub: false });
  await apply(keyed);
  await apply(plain, 'global');
  assert.equal(ssh(), '');
  r.git('config', 'core.sshCommand', 'ssh -i mine');
  await apply(plain, 'global');
  assert.equal(ssh(), 'ssh -i mine');
  // Removed by hand while an identity with a key was active: it must not come back later.
  await apply(keyed);
  r.git('config', '--unset', 'core.sshCommand');
  for (const i of [plain, keyed, plain]) await apply(i);
  assert.equal(ssh(), '');
});

test('untracked stash files are listed once with stash.showIncludeUntracked', async () => {
  const r = repo();
  r.git('config', 'stash.showIncludeUntracked', 'true');
  r.write('a.txt', '2\n');
  r.write('new.txt', 'n\n');
  r.git('stash', 'push', '-q', '-u', '-m', 's');
  await open(r);
  views.register(context());
  const [node] = await treeOf('stashes').getChildren();
  assert.deepEqual((await treeOf('stashes').getChildren(node)).map((f) => f.change.path), ['a.txt', 'new.txt']);
});

test('a repository change reloads open HEAD documents', async () => {
  const r = repo();
  const repository = makeRepo(r.root);
  const changed = new vscode.EventEmitter();
  repository.state.onDidChange = changed.event;
  state.repos = [repository];
  await require('../extension').activate(context());
  const head = g.refUri(r.root, 'a.txt', 'HEAD');
  vscode.workspace.textDocuments = [{ uri: head }];
  const fired = new Promise((resolve) => g.revisionFs.onDidChangeFile(resolve));
  changed.fire();
  assert.equal((await fired)[0].uri.toString(), head.toString());
});

test('review requests come from the right CLI', async () => {
  const seen = [];
  forge.setRunners({ gh: async (_c, a) => (seen.push(a.slice(0, 4).join(' ')), '[{"number":1}]'), glab: async (_c, a) => (a[0] === 'api' ? '{"username":"me"}' : a.includes('--reviewer') ? '[{"iid":7,"title":"t"}]' : '[]') });
  state.config['gitCompass.launchpad.provider'] = 'github';
  assert.deepEqual(await forge.listReviewRequests('/r', 'number'), [{ number: 1 }]);
  assert.deepEqual(seen, ['pr list --search review-requested:@me']);
  state.config['gitCompass.launchpad.provider'] = 'gitlab';
  assert.equal((await forge.listReviewRequests('/r', 'number'))[0].number, 7);
});

test('secrets in files git treats as binary are found', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.git('config', 'diff.hide.textconv', 'echo hidden');
  r.write('.gitattributes', '*.pem -diff\n*.conv diff=hide\n');
  r.write('k.pem', `${KEY_LINE}\n`);
  r.write('k.conv', `${KEY_LINE.replace(AWS, AWS.replace('ABC', 'BBC'))}\n`);
  r.write('k.bin', `\0\n${KEY_LINE.replace(AWS, AWS.replace('ABC', 'CBC'))}\0\n`);
  r.commit('keys');
  const { findings } = await prePush.runChecks(r.root, 'feature');
  assert.deepEqual(findings.map((f) => f.file).sort(), ['k.bin', 'k.conv', 'k.pem']);
  assert.ok(findings.every((f) => /in k\.(bin|conv|pem):\d$/.test(f.text)));
});

test('a secret that is still there is reported at its line', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.git('config', 'grep.column', 'true');
  r.git('config', 'color.grep', 'always');
  r.write('win.txt', `one\r\n${KEY_LINE}\r\n`);
  r.commit('windows line endings');
  assert.deepEqual((await prePush.runChecks(r.root, 'feature')).findings.map((f) => f.text), ['Possible AWS access key in win.txt:2']);
});

test('diff prefix settings do not hide findings', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'feature');
  r.write('b/first.js', 'ok();\n');
  r.commit('first');
  r.git('push', '-q', '-u', 'origin', 'feature');
  r.write('b/app.js', `${LOG}1);\n`);
  r.commit('debug');
  for (const [key, value] of [['diff.noprefix', 'true'], ['diff.dstPrefix', 'new/']]) {
    r.git('config', key, value);
    assert.deepEqual((await prePush.runChecks(r.root, 'feature')).findings.map((f) => f.file), ['b/app.js'], key);
    r.git('config', '--unset', key);
  }
});

test('"All repositories" keeps the SSH key of the identity being chosen', async () => {
  const r = repo();
  const keyed = { label: 'Home', name: 'H', email: 'h@example.com', sshKey: '/keys/home' };
  await identities.applyIdentity(r.root, keyed, 'repository', { switchGithub: false });
  await identities.applyIdentity(r.root, keyed, 'global', { switchGithub: false });
  assert.equal(r.git('config', '--local', 'core.sshCommand').trim(), identities.sshCommandFor('/keys/home'));
});

test('your own remote stays protected when it is written as an address', async () => {
  const r = withRemote();
  r.git('switch', '-q', '-c', 'work');
  for (const key of ['remote', 'pushRemote']) r.git('config', `branch.work.${key}`, r.remote);
  r.git('config', 'branch.work.merge', 'refs/heads/main');
  await assert.rejects(pr.pushTarget(r.root, 'work'), /main is a protected branch/);
});

test('the AI pull request looks for the branch where it was pushed', { skip: process.platform === 'win32' }, async () => {
  const r = withRemote('upstream');
  const mine = bare('mine');
  r.git('remote', 'add', 'zmine', mine);
  r.git('switch', '-q', '-c', 'feature');
  r.write('f.txt', 'f\n');
  r.commit('feature');
  r.git('config', 'branch.feature.pushRemote', 'zmine');
  r.git('push', '-q', 'zmine', 'feature');
  await open(r, 'feature');
  const bin = fs.mkdtempSync(path.join(home, 'bin-'));
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\necho "$@" > "${bin}/args"\necho https://example.com/pull/1\n`, { mode: 0o755 });
  const PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${PATH}`;
  try {
    ai.register(context());
    Object.assign(state.config, { 'gitCompass.ai.provider': 'cli', 'gitCompass.ai.cli.command': process.execPath, 'gitCompass.ai.cli.args': ['-e', 'console' + ".log('# Title')"] });
    agree();
    vscode.window.showInformationMessage = async (_m, ...buttons) => buttons.find((b) => ['Continue', 'Create PR with gh'].includes(b));
    await state.commands.get('gitCompass.ai.generatePullRequest')();
    assert.deepEqual(errors(), []);
    assert.match(fs.readFileSync(path.join(bin, 'args'), 'utf8'), /pr create --base main --head \S*feature /);
  } finally {
    process.env.PATH = PATH;
  }
});
