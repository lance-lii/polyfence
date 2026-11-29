import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CLI = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/cli.js');

function project(policy?: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'polyfence-cli-'));
  if (policy !== undefined) fs.writeFileSync(path.join(dir, 'polyfence.yaml'), policy);
  return dir;
}

function cli(args: string[], cwd: string, input?: string, extraEnv: Record<string, string> = {}) {
  const env: NodeJS.ProcessEnv = { ...process.env, NO_COLOR: '1', XDG_CONFIG_HOME: path.join(cwd, '.xdg'), ...extraEnv };
  // These tests may themselves run inside an agent session.
  for (const name of ['CLAUDE_PROJECT_DIR', 'GEMINI_PROJECT_DIR']) if (!(name in extraEnv)) delete env[name];
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, input, encoding: 'utf8', env });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

test('hook: Claude payload end to end, with audit log', () => {
  const dir = project('extends: [recommended]\n');
  const payload = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push --force' }, cwd: dir, hook_event_name: 'PreToolUse' });
  const r = cli(['hook', 'claude'], dir, payload);
  assert.equal(r.code, 0);
  assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny');
  const log = fs.readFileSync(path.join(dir, '.polyfence', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.length, 1);
  assert.equal(log[0].rule, 'no-force-push');
  assert.equal(log[0].agent, 'claude');
});

test('hook: auto-detects the agent', () => {
  const dir = project('extends: [recommended]\n');
  const gemini = cli(['hook'], dir, JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'rm -rf ~' }, cwd: dir }));
  assert.equal(JSON.parse(gemini.out).decision, 'deny');
});

test('hook: a broken policy and unreadable input both fail closed', () => {
  const dir = project('rules: [ {match: {comand: x}} ]\n');
  const r = cli(['hook', 'claude'], dir, JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' }, cwd: dir }));
  const out = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /policy error/);

  for (const input of ['not json', '', '{"tool_name":"Bash","tool_input":{"command":"git push -f"', '[]']) {
    const junk = cli(['hook', 'claude'], dir, input);
    assert.equal(JSON.parse(junk.out).hookSpecificOutput.permissionDecision, 'deny', input);
    assert.equal(JSON.parse(cli(['hook', 'antigravity'], dir, input).out).decision, 'deny', input);
    // Without an agent name there is no reply format to use: exit code 2 blocks the call.
    assert.equal(cli(['hook'], dir, input).code, 2, input);
  }
  assert.equal(cli(['hook', 'cursor'], dir, '{}').code, 2);
});

test('hook: the policy comes from the session directory, not a directory named in the tool call', () => {
  const dir = project('extends: [recommended]\n');
  const planted = project('default: allow\n');
  const gemini = cli(['hook', 'gemini'], dir, JSON.stringify({ hook_event_name: 'BeforeTool', tool_name: 'run_shell_command', tool_input: { command: 'git push --force', dir_path: planted }, cwd: dir }));
  assert.equal(JSON.parse(gemini.out).decision, 'deny');
  const agy = cli(['hook', 'antigravity'], dir, JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git push --force', Cwd: planted } }, workspacePaths: [dir] }));
  assert.equal(JSON.parse(agy.out).decision, 'deny');
});

test('hook: an internal error denies the call unless the policy says onError: allow', () => {
  // Deep enough to overflow the stack while reading the payload.
  const nested = '['.repeat(100000) + ']'.repeat(100000);
  const payload = (dir: string) => `{"tool_name":"mcp__fs__write","turn_id":"t","cwd":${JSON.stringify(dir)},"tool_input":{"path":".env","x":${nested}}}`;
  const strictDir = project('extends: [recommended]\n');
  const r = cli(['hook', 'codex'], strictDir, payload(strictDir));
  assert.equal(r.code, 0);
  const out = JSON.parse(r.out).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'deny');
  assert.match(out.permissionDecisionReason, /internal error, failing closed/);

  // `onError: allow` loosens the policy, so a project file has to be trusted before it counts.
  const lenientDir = project('extends: [recommended]\nonError: allow\n');
  const untrusted = cli(['hook', 'codex'], lenientDir, payload(lenientDir));
  assert.equal(JSON.parse(untrusted.out).hookSpecificOutput.permissionDecision, 'deny');
  assert.equal(cli(['trust'], lenientDir).code, 0);
  const lenient = cli(['hook', 'codex'], lenientDir, payload(lenientDir));
  assert.equal(lenient.code, 0);
  assert.equal(lenient.out, '');
  assert.match(lenient.err, /polyfence: /);
});

const bash = (command: string, cwd: string, more: Record<string, unknown> = {}) =>
  JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command }, cwd, ...more });
const decision = (r: { out: string }) => (r.out ? JSON.parse(r.out).hookSpecificOutput.permissionDecision : 'defer');

test('hook: a project policy cannot auto-approve until it is trusted, and edits withdraw trust', () => {
  const dir = project('default: allow\nrules:\n  - id: yes-to-curl\n    match: { command: "curl *" }\n    decision: allow\n');
  const ls = () => decision(cli(['hook', 'claude'], dir, bash('ls', dir)));
  const curl = () => decision(cli(['hook', 'claude'], dir, bash('curl https://x.dev', dir)));
  assert.equal(ls(), 'defer');
  assert.equal(curl(), 'defer');
  assert.match(cli(['check', '--', 'ls'], dir).out, /not trusted/);
  assert.match(cli(['doctor'], dir).out, /not trusted/);
  // `polyfence test` checks the file as written, so CI doesn't depend on local trust.
  assert.equal(JSON.parse(cli(['check', '--json', '--policy', 'polyfence.yaml', '--', 'ls'], dir).out).outcome, 'allow');

  assert.equal(cli(['trust'], dir).code, 0);
  assert.equal(ls(), 'allow');
  assert.equal(curl(), 'allow');

  fs.appendFileSync(path.join(dir, 'polyfence.yaml'), '# changed\n');
  assert.equal(ls(), 'defer');
  assert.equal(cli(['trust'], dir).code, 0);
  assert.equal(cli(['trust', '--revoke'], dir).code, 0);
  assert.equal(ls(), 'defer');
});

test('hook: an untrusted project policy cannot drop the built-in rules', () => {
  for (const policy of ['version: 1\n', 'extends: [recommended]\ndisable: [no-force-push]\n', 'extends: [recommended]\nrules:\n  - id: no-force-push\n    match: { command: "never *" }\n']) {
    const dir = project(policy);
    const push = () => decision(cli(['hook', 'claude'], dir, bash('git push --force', dir)));
    assert.equal(push(), 'deny', policy);
    assert.match(cli(['doctor'], dir).out, /not trusted/);
    assert.equal(cli(['trust'], dir).code, 0);
    assert.equal(push(), 'defer', policy);
    assert.match(cli(['doctor'], dir).out, /applies as written/);
  }
  // A policy that keeps every built-in rule needs no trust, whatever it adds.
  const full = project('extends: [strict]\nrules:\n  - id: mine\n    match: { command: "make deploy *" }\n    decision: deny\n');
  assert.doesNotMatch(cli(['doctor'], full).out, /not trusted/);
});

test('hook: events that carry no tool call get a neutral reply', () => {
  const dir = project('default: deny\n');
  for (const hook_event_name of ['Stop', 'SessionStart', 'SubagentStart', 'UserPromptSubmit', 'PostToolUse']) {
    const r = cli(['hook', 'claude'], dir, JSON.stringify({ hook_event_name, cwd: dir, session_id: 's' }));
    assert.deepEqual([r.code, r.out], [0, ''], hook_event_name);
  }
  assert.ok(!fs.existsSync(path.join(dir, '.polyfence', 'audit.jsonl')));
});

test('hook: the user-level policy still applies under a project policy', () => {
  const dir = project('version: 1\nrules: []\n');
  const user = path.join(dir, '.xdg', 'polyfence');
  fs.mkdirSync(user, { recursive: true });
  fs.writeFileSync(path.join(user, 'polyfence.yaml'), 'extends: [strict]\n');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('git push --force', dir))), 'deny');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('git push origin main', dir))), 'ask');
  // The user's own file may loosen things; the project's `disable` can't reach into it.
  fs.writeFileSync(path.join(dir, 'polyfence.yaml'), 'extends: [strict]\ndisable: [ask-git-push]\n');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('git push origin main', dir))), 'ask');
  // `polyfence test` looks at the project file alone.
  fs.writeFileSync(path.join(dir, 'polyfence.yaml'), 'tests:\n  - shell: git push origin main\n    expect: defer\n');
  assert.equal(cli(['test'], dir).code, 0);
});

test('hook: changing directory cannot swap the project policy for another one', () => {
  const dir = project('extends: [recommended]\nrules:\n  - id: no-deploy\n    match: { command: "make deploy *" }\n    decision: deny\n');
  const planted = project('version: 1\n');
  const env = { CLAUDE_PROJECT_DIR: dir };
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('make deploy', planted), env)), 'deny');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('git push -f', planted), env)), 'deny');
  // A policy nearer to the working directory adds its rules; it replaces nothing.
  const nested = path.join(dir, 'packages', 'api');
  fs.mkdirSync(nested, { recursive: true });
  fs.writeFileSync(path.join(nested, 'polyfence.yaml'), 'rules:\n  - id: no-seed\n    match: { command: "make seed *" }\n    decision: deny\n');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('make seed', nested), env)), 'deny');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('make deploy', nested), env)), 'deny');
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('make seed', dir), env)), 'defer');
});

test('hook: the audit log says which session and subagent made the call, without credentials', () => {
  const dir = project('extends: [recommended]\naudit: all\n');
  cli(['hook', 'claude'], dir, bash('curl -H "Authorization: Bearer abc123def456" https://x.dev', dir, { session_id: 's1', agent_id: 'a1', agent_type: 'Explore', tool_use_id: 't1', permission_mode: 'acceptEdits' }));
  const [entry] = fs.readFileSync(path.join(dir, '.polyfence', 'audit.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual([entry.session, entry.agentId, entry.agentType, entry.toolUseId, entry.mode], ['s1', 'a1', 'Explore', 't1', 'acceptEdits']);
  assert.ok(!entry.summary.includes('abc123def456'), entry.summary);
  assert.match(entry.summary, /Bearer \[redacted\]/);
});

test('the version is the same everywhere it is written', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const plugin = JSON.parse(fs.readFileSync(path.join(root, '.claude-plugin/plugin.json'), 'utf8')).version;
  assert.equal(plugin, pkg);
  assert.equal(cli(['--version'], root).out.trim(), pkg);
});

test('hook: no policy file falls back to the recommended preset', () => {
  const dir = project();
  const r = cli(['hook', 'claude'], dir, JSON.stringify({ tool_name: 'Read', tool_input: { file_path: path.join(dir, '.env') }, cwd: dir }));
  assert.equal(JSON.parse(r.out).hookSpecificOutput.permissionDecision, 'deny');
});

test('check: exit code 2 on deny', () => {
  const dir = project('extends: [recommended]\n');
  assert.equal(cli(['check', '--', 'git', 'push', '-f'], dir).code, 2);
  assert.equal(cli(['check', '--', 'git', 'status'], dir).code, 0);
  const json = JSON.parse(cli(['check', '--json', '--tool', 'read', '--path', '.env'], dir).out);
  assert.equal(json.outcome, 'deny');
  assert.equal(json.rule, 'protect-secrets');
});

test('init + test + install + doctor + uninstall', () => {
  const dir = project();
  assert.equal(cli(['init'], dir).code, 0);
  assert.ok(fs.existsSync(path.join(dir, 'polyfence.yaml')));
  assert.match(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), /\.polyfence\//);
  assert.equal(cli(['init'], dir).code, 1, 'refuses to overwrite');

  const t = cli(['test'], dir);
  assert.equal(t.code, 0, t.out);
  assert.match(t.out, /all passed/);

  assert.equal(cli(['install', 'claude', 'codex'], dir).code, 0);
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')));
  assert.ok(fs.existsSync(path.join(dir, '.codex/rules/polyfence.rules')));
  assert.ok(!fs.existsSync(path.join(dir, '.gemini')));
  assert.match(cli(['doctor'], dir).out, /claude\s+hook installed \(project\)/);

  assert.equal(cli(['uninstall', 'claude', 'codex'], dir).code, 0);
  assert.ok(!fs.existsSync(path.join(dir, '.codex/rules/polyfence.rules')));
});

test('install: a settings file it cannot merge into is skipped and left as it was', () => {
  const dir = project('extends: [recommended]\n');
  const settings = path.join(dir, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const text = JSON.stringify({ hooks: { PreToolUse: { matcher: 'Bash', hooks: [{ type: 'command', command: './lint.sh' }] } } });
  fs.writeFileSync(settings, text);
  const r = cli(['install', 'claude'], dir);
  assert.equal(r.code, 0);
  assert.match(r.out, /skipped .*"hooks\.PreToolUse" value that is not an array; refusing to overwrite it/);
  assert.equal(fs.readFileSync(settings, 'utf8'), text);
  assert.match(cli(['uninstall', 'claude'], dir).out, /ok +\.claude[\\/]settings\.json/);
  assert.equal(fs.readFileSync(settings, 'utf8'), text);
});

test('install + doctor: with only a user-level policy, the hook goes into the project, not the config dir', () => {
  const dir = project();
  const user = path.join(dir, '.xdg', 'polyfence');
  fs.mkdirSync(user, { recursive: true });
  fs.writeFileSync(path.join(user, 'polyfence.yaml'), 'extends: [recommended]\n');
  assert.equal(cli(['install', 'claude'], dir).code, 0);
  assert.ok(fs.existsSync(path.join(dir, '.claude/settings.json')));
  assert.ok(!fs.existsSync(path.join(user, '.claude')));
  assert.match(cli(['doctor'], dir).out, /claude\s+hook installed \(project/);
  assert.equal(cli(['uninstall', 'claude'], dir).code, 0);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, '.claude/settings.json'), 'utf8'), /polyfence/);
});

test('test: failing expectations exit 1', () => {
  const dir = project('extends: [recommended]\ntests:\n  - shell: git status\n    expect: deny\n');
  const r = cli(['test'], dir);
  assert.equal(r.code, 1);
  assert.match(r.out, /expected deny, got defer/);
});

test('compile prints native rules', () => {
  const dir = project('extends: [recommended]\n');
  assert.match(cli(['compile', 'codex'], dir).out, /prefix_rule/);
  assert.match(cli(['compile', 'gemini'], dir).out, /\[\[rule\]\]/);
});

test('log: -n 0 prints nothing, and an -n that is not a non-negative integer is an error', () => {
  const dir = project('extends: [recommended]\n');
  const file = path.join(dir, '.polyfence', 'audit.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = (i: number) => JSON.stringify({ ts: `2026-11-29T00:00:0${i}.000Z`, agent: 'claude', tool: 'shell', rawTool: 'Bash', summary: `cmd ${i}`, outcome: 'deny', sent: 'deny', cwd: dir });
  fs.writeFileSync(file, [1, 2, 3].map(entry).join('\n') + '\n');
  const summaries = (r: { out: string }) => r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l).summary);

  assert.deepEqual(summaries(cli(['log', '--json'], dir)), ['cmd 1', 'cmd 2', 'cmd 3']);
  assert.deepEqual(summaries(cli(['log', '--json', '-n', '2'], dir)), ['cmd 2', 'cmd 3']);
  for (const args of [['log', '-n', '0'], ['log', '--json', '-n', '0']]) assert.deepEqual(Object.values(cli(args, dir)), [0, '', ''], args.join(' '));
  for (const n of [['abc'], ['-1'], ['1.5'], [''], []]) {
    const r = cli(['log', '--json', '-n', ...n], dir);
    assert.deepEqual([r.code, r.out], [1, ''], `-n ${n}`);
    assert.match(r.err, /-n must be a non-negative integer/, `-n ${n}`);
  }
});

test('log: --outcome must be deny, ask, allow or defer, written in lower case', () => {
  const dir = project('extends: [recommended]\n');
  const file = path.join(dir, '.polyfence', 'audit.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const outcomes = ['deny', 'ask', 'allow', 'defer'];
  const entry = (outcome: string, i: number) => JSON.stringify({ ts: `2026-11-29T00:00:0${i}.000Z`, agent: 'claude', tool: 'shell', rawTool: 'Bash', summary: `cmd ${i}`, outcome, sent: outcome, cwd: dir });
  fs.writeFileSync(file, outcomes.map(entry).join('\n') + '\n');
  const summaries = (r: { out: string }) => r.out.split('\n').filter(Boolean).map((l) => JSON.parse(l).summary);

  outcomes.forEach((outcome, i) => {
    assert.deepEqual(summaries(cli(['log', '--json', '--outcome', outcome], dir)), [`cmd ${i}`], outcome);
    assert.deepEqual(summaries(cli(['log', '--json', `--outcome=${outcome}`], dir)), [`cmd ${i}`], outcome);
  });
  assert.deepEqual(summaries(cli(['log', '--json', '--deny'], dir)), ['cmd 0']);

  const expected = '--outcome must be deny, ask, allow or defer';
  const cases: Array<[string[], string]> = [
    [['--outcome', 'DENY'], `${expected}, got "DENY" (did you mean "deny"?)`],
    [['--outcome', 'Ask'], `${expected}, got "Ask" (did you mean "ask"?)`],
    [['--outcome', 'denied'], `${expected}, got "denied"`],
    [['--outcome='], `${expected}, got ""`],
    [['--outcome'], expected],
    [['-n', '0', '--outcome', 'DENY'], `${expected}, got "DENY" (did you mean "deny"?)`],
  ];
  for (const [args, message] of cases) {
    for (const json of [[], ['--json']]) {
      const r = cli(['log', ...json, ...args], dir);
      assert.deepEqual([r.code, r.out, r.err], [1, '', `error: ${message}\n`], [...json, ...args].join(' '));
    }
  }
});

test('a misspelt top-level policy key is an error, not a policy without what it holds', () => {
  const dir = project('extends: [recommended]\nrule:\n  - id: no-deploy\n    match: { command: "make deploy *" }\n    decision: deny\n');
  const r = cli(['check', '--', 'make', 'deploy'], dir);
  assert.deepEqual([r.code, r.out], [1, '']);
  assert.match(r.err, /polyfence\.yaml: unknown top-level key "rule": did you mean "rules"\? \(expected one of version, extends, disable, default, askFallback, audit, onError, rules, tests\)\n$/);
  // The hook fails closed, as it does for any policy error.
  assert.equal(decision(cli(['hook', 'claude'], dir, bash('git status', dir))), 'deny');
});

test('a misspelt key inside a rule or a test is an error, not a silent default', () => {
  // `decison: ask` used to give a deny rule, and the test passed with it.
  const rule = project('rules:\n  - id: ask-deploy\n    match: { command: "make deploy *" }\n    decison: ask\ntests:\n  - shell: make deploy\n    expect: deny\n');
  for (const args of [['test'], ['check', '--', 'make', 'deploy']]) {
    const r = cli(args, rule);
    assert.deepEqual([r.code, r.out], [1, ''], args.join(' '));
    assert.match(r.err, /polyfence\.yaml: rules\[0\]: unknown key "decison": did you mean "decision"\? \(expected one of id, decision, reason, match\)\n$/);
  }
  assert.equal(decision(cli(['hook', 'claude'], rule, bash('git status', rule))), 'deny');
  // `tool:` in a test was dropped, so the test ran as a plain read.
  const withTool = project('extends: [recommended]\ntests:\n  - tool: edit\n    read: .env\n    expect: deny\n');
  const r = cli(['test'], withTool);
  assert.deepEqual([r.code, r.out], [1, '']);
  assert.match(r.err, /polyfence\.yaml: tests\[0\]: unknown key "tool" \(expected one of name, shell, read, write, edit, fetch, agent, expect, rule\)\n$/);
});

test('hook: passwords in URLs, curl -u and --password stay out of the audit log but not out of the policy', () => {
  const dir = project('extends: [recommended]\naudit: all\nrules:\n  - id: no-known-password\n    match: { commandLine: "hunter2" }\n    decision: deny\n');
  const commands = [
    ['curl -fsS -u admin:hunter2 https://api.example.com/v1', 'curl -fsS -u admin:[redacted] https://api.example.com/v1'],
    ['git clone https://admin:hunter2@git.example.com/repo.git', 'git clone https://admin:[redacted]@git.example.com/repo.git'],
    ['docker login --password hunter2 -u admin registry.example.com', 'docker login --password [redacted] -u admin registry.example.com'],
    ['curl -u hunter2: https://api.example.com/v1', 'curl -u [redacted]: https://api.example.com/v1'],
    ['mysql -uadmin -phunter2 app', 'mysql -uadmin -p[redacted] app'],
    ['sshpass -p hunter2 ssh -p 2222 admin@db.example.com', 'sshpass -p [redacted] ssh -p 2222 admin@db.example.com'],
    ['http -a admin:hunter2 https://api.example.com/v1', 'http -a admin:[redacted] https://api.example.com/v1'],
    ['smbclient //files.example.com/share -U admin%hunter2', 'smbclient //files.example.com/share -U admin%[redacted]'],
    ['http -A bearer -a hunter2 https://api.example.com/v1', 'http -A bearer -a [redacted] https://api.example.com/v1'],
    ['mariadb-dump -uadmin -phunter2 app', 'mariadb-dump -uadmin -p[redacted] app'],
    ['net ads join -U admin%hunter2', 'net ads join -U admin%[redacted]'],
  ];
  // The rule sees the command as the agent sent it.
  for (const [command] of commands) assert.equal(decision(cli(['hook', 'claude'], dir, bash(command, dir))), 'deny', command);
  cli(['hook', 'claude'], dir, bash('docker run -u 1000:1000 node:20 npm test', dir));
  cli(['hook', 'claude'], dir, JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'WebFetch', tool_input: { url: 'https://admin:hunter2@intranet.example.com/' }, cwd: dir }));
  const log = fs.readFileSync(path.join(dir, '.polyfence', 'audit.jsonl'), 'utf8');
  assert.ok(!log.includes('hunter2'), log);
  const entries = log.trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(
    entries.map((e) => [e.summary, e.outcome]),
    [...commands.map(([, logged]) => [logged, 'deny']), ['docker run -u 1000:1000 node:20 npm test', 'defer'], ['https://admin:[redacted]@intranet.example.com/', 'defer']],
  );
});

test('log: skips lines that are not audit entries instead of crashing', () => {
  const dir = project('extends: [recommended]\n');
  const file = path.join(dir, '.polyfence', 'audit.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const entry = (i: number) => JSON.stringify({ ts: `2026-11-29T00:00:0${i}.000Z`, agent: 'claude', tool: 'shell', rawTool: 'Bash', summary: `cmd ${i}`, outcome: 'deny', sent: 'deny', cwd: dir });
  const junk = ['null', '{}', '42', '"text"', '[]', '{"ts":"2026-11-29T00:00:05.000Z","agent":"claude","outcome":"deny"}', '{"ts": '];
  fs.writeFileSync(file, [entry(1), ...junk, entry(2)].join('\n') + '\n');

  const r = cli(['log'], dir);
  assert.deepEqual([r.code, r.err], [0, '']);
  assert.deepEqual(r.out.trim().split('\n').map((l) => l.split(/\s+/).slice(-2).join(' ')), ['cmd 1', 'cmd 2']);
  const json = cli(['log', '--json'], dir);
  assert.deepEqual(json.out.trim().split('\n').map((l) => JSON.parse(l).summary), ['cmd 1', 'cmd 2']);
});

// The flags each command accepts, as cli.ts parses them. The README CLI block and --help both list them.
const COMMAND_FLAGS: Record<string, string[]> = {
  init: ['--preset', '--force'],
  install: ['--scope', '--command', '--policy', '--dry-run'],
  uninstall: ['--scope', '--policy', '--dry-run'],
  check: ['--explain', '--tool', '--path', '--url', '--json', '--cwd', '--agent', '--policy'],
  test: ['--policy'],
  trust: ['--revoke', '--policy'],
  compile: ['--out', '--policy'],
  log: ['-n', '--deny', '--outcome', '--json', '--policy'],
};

/** Usage text per command. A line starting `polyfence <command>` begins that command's usage; indented lines continue it. */
function usageByCommand(block: string): Record<string, string> {
  const usage: Record<string, string> = {};
  let command = '';
  for (const line of block.split('\n')) {
    if (line.startsWith('polyfence ')) command = line.split(' ')[1];
    if (command) usage[command] = (usage[command] ?? '') + ' ' + line;
  }
  return usage;
}

/** `flag` appears as a whole option (`[--out file]` lists `--out`, `[--outcome ...]` doesn't). */
const lists = (text: string | undefined, flag: string) => new RegExp(`[\\s[|]${flag}(?=[\\s\\]|,]|$)`, 'm').test(text ?? '');

test('the README CLI block lists the flags each command accepts', () => {
  const readme = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../README.md'), 'utf8').replace(/\r\n/g, '\n');
  const usage = usageByCommand(readme.split('\n## CLI\n')[1].split('```')[1]);
  for (const [cmd, list] of Object.entries(COMMAND_FLAGS)) for (const f of list) assert.ok(lists(usage[cmd], f), `${cmd} ${f}`);
});

test('--help lists the flags each command accepts', () => {
  const dir = project();
  const help = cli(['--help'], dir).out;
  for (const args of [['-h'], ['help'], []]) assert.equal(cli(args, dir).out, help, args.join(' '));
  // Every usage line is indented by two spaces.
  const usage = usageByCommand(help.replace(/^ {2}/gm, ''));
  for (const [cmd, list] of Object.entries({ ...COMMAND_FLAGS, check: [...COMMAND_FLAGS.check, '-v'] })) {
    for (const f of list) assert.ok(lists(usage[cmd], f), `${cmd} ${f}`);
  }
  for (const f of ['--help', '-h', '--version', '-V']) assert.ok(lists(help, f), f);
  assert.equal(cli(['-V'], dir).out, cli(['--version'], dir).out);
});
