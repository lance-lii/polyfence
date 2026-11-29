import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPolicy, loadPolicy, PolicyError } from '../src/policy.js';
import { PRESETS } from '../src/presets.js';
import { runTests } from '../src/testing.js';
import { INIT_TEMPLATE } from '../src/template.js';
import { parse as parseYaml } from 'yaml';

const build = (data: unknown) => buildPolicy(data, { root: '/r' });

test('extends, disable and override', () => {
  const p = build({
    extends: ['recommended'],
    disable: ['ask-sudo'],
    rules: [{ id: 'no-force-push', match: { command: 'git push -f *' }, decision: 'ask' }],
  });
  assert.ok(!p.rules.some((r) => r.id === 'ask-sudo'));
  const override = p.rules.filter((r) => r.id === 'no-force-push');
  assert.equal(override.length, 1);
  assert.equal(override[0].decision, 'ask');
  assert.equal(override[0].preset, undefined);
  assert.equal(p.rules.length, PRESETS.recommended.length - 1);
});

test('defaults', () => {
  const p = build({});
  assert.equal(p.default, 'defer');
  assert.equal(p.askFallback, 'deny');
  assert.equal(p.audit, 'matched');
  assert.equal(p.onError, 'deny');
  assert.deepEqual(p.rules, []);
});

const bad: Array<[string, unknown, RegExp]> = [
  ['unknown preset', { extends: ['nope'] }, /unknown preset "nope"/],
  ['unknown match key', { rules: [{ match: { comand: 'x' } }] }, /^rules\[0\]\.match: unknown key "comand": did you mean "command"\? \(expected one of tool, rawTool, agent, command, commandLine, script, path, readPath, writePath, url, outsideWorkspace\)$/],
  // Inside match: the same hint as for rule and test keys, which a match key used to go without.
  ['match key in the wrong case', { rules: [{ id: 'a', match: { command: 'x' } }, { id: 'b', match: { readpath: '.env' } }] }, /^rules\[1\]\.match: unknown key "readpath": did you mean "readPath"\? \(expected one of tool, /],
  ['plural match key', { rules: [{ match: { tool: 'read', paths: ['.env'] } }] }, /^rules\[0\]\.match: unknown key "paths": did you mean "path"\?/],
  ['rule key inside match', { rules: [{ match: { command: 'x', decision: 'ask' } }] }, /^rules\[0\]\.match: unknown key "decision" \(expected one of tool, rawTool, agent, command, commandLine, script, path, readPath, writePath, url, outsideWorkspace\)$/],
  ['empty match', { rules: [{ match: {} }] }, /match is empty/],
  ['bad decision', { rules: [{ match: { command: 'x' }, decision: 'block' }] }, /decision must be one of/],
  ['bad regex', { rules: [{ match: { command: '/(/' } }] }, /bad regex/],
  ['bad path regex', { rules: [{ match: { path: '/(/' } }] }, /bad regex/],
  ['bad tool', { rules: [{ match: { tool: 'bash' } }] }, /unknown tool "bash"/],
  ['duplicate ids', { rules: [{ id: 'a', match: { command: 'x' } }, { id: 'a', match: { command: 'y' } }] }, /duplicate rule id/],
  ['disable unknown', { extends: ['recommended'], disable: ['nope'] }, /disable: "nope"/],
  ['test without kind', { tests: [{ expect: 'deny' }] }, /exactly one of/],
  ['test without expect', { tests: [{ shell: 'ls' }] }, /expect is required/],
  ['version', { version: 2 }, /version: 1/],
  ['misspelt rules', { rule: [{ match: { command: 'x' } }] }, /^unknown top-level key "rule": did you mean "rules"\? \(expected one of version, extends, disable, default, askFallback, audit, onError, rules, tests\)$/],
  ['misspelt default', { defualt: 'deny' }, /^unknown top-level key "defualt": did you mean "default"\?/],
  ['top-level key in the wrong case', { onerror: 'allow' }, /^unknown top-level key "onerror": did you mean "onError"\?/],
  ['unrelated top-level key', { extends: ['recommended'], name: 'my policy' }, /^unknown top-level key "name" \(expected one of version, /],
  // Inside a rule: a misspelt `decision` used to leave it at deny, a misspelt `reason` dropped it.
  ['misspelt rule decision', { rules: [{ match: { command: 'x' }, decison: 'ask' }] }, /^rules\[0\]: unknown key "decison": did you mean "decision"\? \(expected one of id, decision, reason, match\)$/],
  ['misspelt rule reason', { rules: [{ id: 'a', match: { command: 'x' } }, { id: 'b', match: { command: 'y' }, reasn: 'why' }] }, /^rules\[1\]: unknown key "reasn": did you mean "reason"\?/],
  ['rule key in the wrong case', { rules: [{ ID: 'a', match: { command: 'x' } }] }, /^rules\[0\]: unknown key "ID": did you mean "id"\?/],
  ['match key outside match', { rules: [{ id: 'a', command: 'make deploy *', match: { tool: 'shell' } }] }, /^rules\[0\]: unknown key "command" \(expected one of id, decision, reason, match\)$/],
  ['internal rule field', { extends: ['recommended'], rules: [{ id: 'no-force-push', match: { command: 'x' }, preset: 'recommended' }] }, /^rules\[0\]: unknown key "preset" \(expected/],
  // Inside a test: `expct` used to report "expect is required", `tool` was dropped.
  ['misspelt test kind', { tests: [{ shel: 'ls', expect: 'deny' }] }, /^tests\[0\]: unknown key "shel": did you mean "shell"\? \(expected one of name, shell, read, write, edit, fetch, agent, expect, rule\)$/],
  ['misspelt test expect', { tests: [{ shell: 'ls', expct: 'deny' }] }, /^tests\[0\]: unknown key "expct": did you mean "expect"\?/],
  ['misspelt test rule', { tests: [{ shell: 'ls', expect: 'defer' }, { shell: 'git push -f', expect: 'deny', rulle: 'no-force-push' }] }, /^tests\[1\]: unknown key "rulle": did you mean "rule"\?/],
  ['test tool', { tests: [{ tool: 'read', read: '.env', expect: 'deny' }] }, /^tests\[0\]: unknown key "tool" \(expected one of name, shell, read, write, edit, fetch, agent, expect, rule\)$/],
];

for (const [name, data, message] of bad) {
  test(`rejects: ${name}`, () => {
    assert.throws(() => build(data), (err: unknown) => err instanceof PolicyError && message.test(err.message));
  });
}

test('absolute path globs are not read as regexes', () => {
  const p = build({
    rules: [
      { id: 'hosts', match: { writePath: '/etc/hosts' }, decision: 'deny' },
      { id: 'etc', match: { path: ['/etc/'] }, decision: 'ask' },
      { id: 'env-re', match: { path: '/\\.env$/' }, decision: 'deny' },
    ],
    tests: [
      { write: '/etc/hosts', expect: 'deny', rule: 'hosts' },
      { read: '/etc/passwd', expect: 'ask', rule: 'etc' },
      { read: 'src/fetch.ts', expect: 'defer' },
      { read: '.env', expect: 'deny', rule: 'env-re' },
    ],
  });
  for (const r of runTests(p)) assert.ok(r.ok, `${r.label}: expected ${r.expected}, got ${r.actual} (${r.ruleId ?? 'no rule'})`);
});

test('rule ids default to their position', () => {
  const p = build({ rules: [{ match: { command: 'x' } }] });
  assert.equal(p.rules[0].id, 'rule-1');
  assert.equal(p.rules[0].decision, 'deny');
});

test('policy tests report rule mismatches', () => {
  const p = build({
    extends: ['recommended'],
    tests: [
      { shell: 'git push -f', expect: 'deny', rule: 'no-force-push' },
      { shell: 'git push -f', expect: 'deny', rule: 'something-else' },
      { read: '.env', expect: 'defer' },
    ],
  });
  const [ok, wrongRule, wrongOutcome] = runTests(p);
  assert.ok(ok.ok);
  assert.ok(!wrongRule.ok);
  assert.match(wrongRule.problem!, /expected rule something-else/);
  assert.ok(!wrongOutcome.ok);
  assert.equal(wrongOutcome.actual, 'deny');
});

test('the policies in the README, the init template, examples/ and every preset rule use only known keys', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8').replace(/\r\n/g, '\n');
  const blocks = [...readme.matchAll(/```yaml\n([\s\S]*?)```/g)].map((m) => m[1]).filter((b) => /^version: 1$/m.test(b));
  assert.equal(blocks.length, 2);
  const examples = fs.readdirSync(path.join(root, 'examples')).map((f) => fs.readFileSync(path.join(root, 'examples', f), 'utf8'));
  for (const text of [...blocks, INIT_TEMPLATE, ...examples]) assert.doesNotThrow(() => build(parseYaml(text)), text.slice(0, 60));
  // Every key the reference documents, together.
  const reference = parseYaml(blocks[1]);
  assert.deepEqual(Object.keys(reference), ['version', 'extends', 'disable', 'default', 'askFallback', 'audit', 'onError', 'rules', 'tests']);
  assert.deepEqual(Object.keys(reference.rules[0]), ['id', 'decision', 'reason', 'match']);
  // A preset rule copied into a policy, to override it, builds as it is.
  for (const [name, rules] of Object.entries(PRESETS)) {
    for (const rule of rules) assert.doesNotThrow(() => build({ rules: [rule] }), `${name}: ${rule.id}`);
  }
});

test('the init template is a valid policy whose tests pass', () => {
  const p = build(parseYaml(INIT_TEMPLATE));
  const results = runTests(p);
  assert.ok(results.length >= 5);
  for (const r of results) assert.ok(r.ok, `${r.label}: expected ${r.expected}, got ${r.actual}`);
});

function policyFile(text: string): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'polyfence-policy-')), 'polyfence.yaml');
  fs.writeFileSync(file, text);
  return file;
}

test('loading an unchanged file again returns the same policy, frozen', () => {
  const file = policyFile('extends: [recommended]\naudit: all\nrules:\n  - id: no-deploy\n    match: { command: "make deploy *" }\n');
  const first = loadPolicy(file);
  assert.equal(loadPolicy(file), first);
  assert.deepEqual(loadPolicy(file), buildPolicy(parseYaml(fs.readFileSync(file, 'utf8')), { source: file, root: path.dirname(file) }));
  assert.throws(() => first.rules.push(first.rules[0]), TypeError);
  assert.throws(() => Object.assign(first.rules[0].match, { command: 'x' }), TypeError);
});

test('loadPolicy sees every rewrite, including one of the same size made right away', () => {
  const file = policyFile('default: defer\n');
  assert.equal(loadPolicy(file).default, 'defer');
  // Same size and, on most filesystems, the same timestamps as the first write.
  fs.writeFileSync(file, 'default: allow\n');
  assert.equal(loadPolicy(file).default, 'allow');
  fs.writeFileSync(file, 'rules:\n  - id: no-deploy\n    match: { command: "make deploy *" }\n');
  assert.deepEqual(loadPolicy(file).rules.map((r) => r.id), ['no-deploy']);
  fs.rmSync(file);
  assert.throws(() => loadPolicy(file), (err: unknown) => err instanceof PolicyError && /cannot read policy: ENOENT/.test(err.message));
});

test('a file whose timestamps have settled is only read again once its stat changes', (t) => {
  const file = policyFile('default: defer\n');
  const first = loadPolicy(file);
  const later = Date.now() + 60_000;
  t.mock.method(Date, 'now', () => later);
  const reads = t.mock.method(fs, 'readFileSync');
  // Written just now, so its bytes are compared once more; after that the stat is enough.
  assert.equal(loadPolicy(file), first);
  assert.equal(loadPolicy(file), first);
  assert.equal(reads.mock.callCount(), 1);

  const replacement = file + '.new';
  fs.writeFileSync(replacement, 'default: allow\n');
  fs.renameSync(replacement, file);
  assert.equal(loadPolicy(file).default, 'allow', 'same size, another inode');
  fs.writeFileSync(file, 'default: defer\n');
  fs.utimesSync(file, new Date(2001, 0, 1), new Date(2001, 0, 1));
  assert.equal(loadPolicy(file).default, 'defer', 'same size and inode, another mtime');
  fs.writeFileSync(file, 'default: deny\n');
  assert.equal(loadPolicy(file).default, 'deny', 'another size');
});
