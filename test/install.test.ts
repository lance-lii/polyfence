import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentFiles, install, isInstalled, uninstall } from '../src/install.js';
import { builtinPolicy } from '../src/policy.js';
import { AGENTS } from '../src/types.js';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'polyfence-'));
}

const read = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('install merges into existing Claude settings and is idempotent', () => {
  const root = tmp();
  const settings = path.join(root, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  const other = { matcher: 'Bash', hooks: [{ type: 'command', command: './lint.sh' }] };
  fs.writeFileSync(settings, JSON.stringify({ permissions: { allow: ['Bash(npm test:*)'] }, hooks: { PreToolUse: [other] } }));

  const opts = { scope: 'project' as const, root, command: 'polyfence hook', dryRun: false, policy: builtinPolicy(root) };
  install('claude', opts);
  const second = install('claude', opts);
  assert.equal(second[0].action, 'unchanged');

  const data = read(settings);
  assert.deepEqual(data.permissions, { allow: ['Bash(npm test:*)'] });
  assert.equal(data.hooks.PreToolUse.length, 2);
  assert.deepEqual(data.hooks.PreToolUse[0], other);
  assert.equal(data.hooks.PreToolUse[1].hooks[0].command, 'polyfence hook claude');
  assert.equal(data.hooks.PreToolUse[1].hooks[0].onFailure, 'block', 'a missing, crashing or stalled hook must block the call');
  assert.ok(isInstalled('claude', 'project', root));

  uninstall('claude', { scope: 'project', root, dryRun: false });
  const after = read(settings);
  assert.deepEqual(after.hooks.PreToolUse, [other]);
  assert.ok(!isInstalled('claude', 'project', root));
});

test('the Claude Code plugin hook fails closed too', () => {
  const plugin = read(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../hooks/hooks.json'));
  for (const entry of plugin.hooks.PreToolUse) for (const hook of entry.hooks) assert.equal(hook.onFailure, 'block');
});

test('install wires every agent and writes native rules', () => {
  const root = tmp();
  const policy = builtinPolicy(root);
  for (const agent of AGENTS) install(agent, { scope: 'project', root, command: 'npx --no polyfence hook', dryRun: false, policy });

  assert.equal(read(path.join(root, '.codex/hooks.json')).hooks.PreToolUse[0].hooks[0].command, 'npx --no polyfence hook codex');
  assert.equal(read(path.join(root, '.gemini/settings.json')).hooks.BeforeTool[0].hooks[0].command, 'npx --no polyfence hook gemini');
  const agyMatchers = read(path.join(root, '.agents/hooks.json')).polyfence.PreToolUse.map((e: any) => e.matcher);
  for (const tool of ['run_command', 'view_file', 'grep_search']) assert.ok(agyMatchers.includes(tool), tool);
  assert.match(fs.readFileSync(path.join(root, '.codex/rules/polyfence.rules'), 'utf8'), /prefix_rule\(/);
  assert.match(fs.readFileSync(path.join(root, '.gemini/policies/polyfence.toml'), 'utf8'), /\[\[rule\]\]/);
  for (const agent of AGENTS) assert.ok(isInstalled(agent, 'project', root), agent);

  for (const agent of AGENTS) uninstall(agent, { scope: 'project', root, dryRun: false });
  for (const agent of AGENTS) assert.ok(!isInstalled(agent, 'project', root), agent);
  assert.ok(!fs.existsSync(path.join(root, '.codex/rules/polyfence.rules')));
});

test('dry run writes nothing; invalid JSON is never overwritten', () => {
  const root = tmp();
  const policy = builtinPolicy(root);
  const changes = install('codex', { scope: 'project', root, command: 'polyfence hook', dryRun: true, policy });
  assert.ok(changes.every((c) => c.action === 'create'));
  assert.ok(!fs.existsSync(path.join(root, '.codex')));

  const settings = agentFiles('claude', 'project', root).hooks;
  fs.mkdirSync(path.dirname(settings), { recursive: true });
  fs.writeFileSync(settings, '{ "oops": ');
  assert.throws(() => install('claude', { scope: 'project', root, command: 'polyfence hook', dryRun: false, policy }), /refusing to overwrite/);
  assert.equal(fs.readFileSync(settings, 'utf8'), '{ "oops": ');
});

test('install and uninstall keep hooks that share an entry with polyfence', () => {
  for (const agent of ['claude', 'codex', 'gemini'] as const) {
    const root = tmp();
    const file = agentFiles(agent, 'project', root).hooks;
    const event = agent === 'gemini' ? 'BeforeTool' : 'PreToolUse';
    const lint = { type: 'command', command: './lint.sh' };
    const shared = { matcher: 'Bash', hooks: [lint, { type: 'command', command: `polyfence hook ${agent}` }] };
    const onlyOurs = { matcher: '*', hooks: [{ type: 'command', command: `npx --no polyfence hook ${agent}` }] };
    const original = JSON.stringify({ hooks: { [event]: [shared, onlyOurs] } });
    fs.mkdirSync(path.dirname(file), { recursive: true });

    fs.writeFileSync(file, original);
    const opts = { scope: 'project' as const, root, command: 'polyfence hook', dryRun: false, policy: builtinPolicy(root) };
    install(agent, opts);
    const list = read(file).hooks[event];
    assert.deepEqual(list[0], { matcher: 'Bash', hooks: [lint] }, agent);
    assert.equal(list.length, 2, agent);
    assert.equal(list[1].hooks[0].command, `polyfence hook ${agent}`, agent);
    assert.equal(install(agent, opts)[0].action, 'unchanged', agent);

    fs.writeFileSync(file, original);
    uninstall(agent, { scope: 'project', root, dryRun: false });
    assert.deepEqual(read(file).hooks, { [event]: [{ matcher: 'Bash', hooks: [lint] }] }, agent);
  }
});

test('install refuses a "hooks" value that is not an object', () => {
  for (const agent of ['claude', 'codex', 'gemini'] as const) {
    for (const hooks of [[], 'oops', 3, true]) {
      const root = tmp();
      const file = agentFiles(agent, 'project', root).hooks;
      const text = JSON.stringify({ hooks });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      const label = `${agent} ${text}`;
      assert.throws(() => install(agent, { scope: 'project', root, command: 'polyfence hook', dryRun: false, policy: builtinPolicy(root) }), /"hooks" value that is not an object/, label);
      assert.equal(fs.readFileSync(file, 'utf8'), text, label);
    }
  }
});

test('install refuses an event value that is not an array, and uninstall leaves the file alone', () => {
  for (const agent of ['claude', 'codex', 'gemini'] as const) {
    const event = agent === 'gemini' ? 'BeforeTool' : 'PreToolUse';
    // A single entry written without its list is the likely mistake.
    for (const value of [{ matcher: 'Bash', hooks: [{ type: 'command', command: './lint.sh' }] }, {}, 'oops', 3, true]) {
      const root = tmp();
      const file = agentFiles(agent, 'project', root).hooks;
      const text = JSON.stringify({ hooks: { [event]: value } });
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      const label = `${agent} ${text}`;
      const opts = { scope: 'project' as const, root, command: 'polyfence hook', dryRun: false, policy: builtinPolicy(root) };
      assert.throws(() => install(agent, opts), new RegExp(`"hooks\\.${event}" value that is not an array; refusing to overwrite it`), label);
      assert.equal(fs.readFileSync(file, 'utf8'), text, label);
      assert.ok(!isInstalled(agent, 'project', root), label);

      const removed = uninstall(agent, { scope: 'project', root, dryRun: false });
      assert.equal(removed[0].action, 'unchanged', label);
      assert.equal(fs.readFileSync(file, 'utf8'), text, label);
    }
  }
});
