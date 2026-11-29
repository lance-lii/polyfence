import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/audit.js';

// [as run, as logged]
const redacted: Array<[string, string]> = [
  // A password in a URL goes; the user stays.
  ['git clone https://alice:s3cret@github.com/org/repo.git', 'git clone https://alice:[redacted]@github.com/org/repo.git'],
  ['psql postgres://app:p%40ss@db.internal:5432/app', 'psql postgres://app:[redacted]@db.internal:5432/app'],
  ['redis-cli -u redis://:s3cret@cache:6379', 'redis-cli -u redis://:[redacted]@cache:6379'],
  ['curl "https://me@example.com:p@ss@host/x?y=1"', 'curl "https://me@example.com:[redacted]@host/x?y=1"'],
  ['pip install --index-url https://bot:s3cret@pypi.example.com/simple pkg', 'pip install --index-url https://bot:[redacted]@pypi.example.com/simple pkg'],
  // curl's -u and --user, and the proxy forms -U and --proxy-user.
  ['curl -u alice:s3cret https://api.x', 'curl -u alice:[redacted] https://api.x'],
  ['curl -ualice:s3cret https://api.x', 'curl -ualice:[redacted] https://api.x'],
  ['curl -fsSu alice:s3cret https://api.x', 'curl -fsSu alice:[redacted] https://api.x'],
  ['curl --user alice:s3cret https://api.x', 'curl --user alice:[redacted] https://api.x'],
  ['curl --user=alice:s3cret https://api.x', 'curl --user=alice:[redacted] https://api.x'],
  ['curl -s -u "alice:two words" https://api.x', 'curl -s -u "alice:[redacted]" https://api.x'],
  ["curl --user 'alice:s3cret' https://api.x", "curl --user 'alice:[redacted]' https://api.x"],
  ['curl -u :s3cret https://api.x', 'curl -u :[redacted] https://api.x'],
  ['curl -U proxy:s3cret --proxy-user=p2:s3cret https://x', 'curl -U proxy:[redacted] --proxy-user=p2:[redacted] https://x'],
  ['curl -s \\\n  -u alice:s3cret \\\n  https://api.x', 'curl -s \\\n  -u alice:[redacted] \\\n  https://api.x'],
  ['curl "https://api.x/?a=1&b=2" -u alice:s3cret', 'curl "https://api.x/?a=1&b=2" -u alice:[redacted]'],
  ['sudo /usr/bin/curl -u alice:s3cret https://api.x', 'sudo /usr/bin/curl -u alice:[redacted] https://api.x'],
  ['curl.exe -u alice:s3cret https://api.x', 'curl.exe -u alice:[redacted] https://api.x'],
  ["bash -c 'curl -u alice:s3cret https://api.x'", "bash -c 'curl -u alice:[redacted] https://api.x'"],
  ['curl -u alice:s3cret https://a.x; curl -u bob:s3cret https://b.x', 'curl -u alice:[redacted] https://a.x; curl -u bob:[redacted] https://b.x'],
  // --password and similar flags, with a space or `=`.
  ['docker login --password s3cret -u bob registry.x', 'docker login --password [redacted] -u bob registry.x'],
  ['mysql --password=s3cret app', 'mysql --password=[redacted] app'],
  ['mysql --password="two words" app', 'mysql --password=[redacted] app'],
  ["svn checkout --password 'two words' svn://x/repo", 'svn checkout --password [redacted] svn://x/repo'],
  ['svn checkout --passwd s3cret svn://x/repo', 'svn checkout --passwd [redacted] svn://x/repo'],
  ['wget --http-password s3cret https://x/f', 'wget --http-password [redacted] https://x/f'],
  ['app --db-password s3cret', 'app --db-password [redacted]'],
  ['app -password s3cret', 'app -password [redacted]'],
];

const untouched = [
  // No password in the URL, or no userinfo at all.
  'curl https://alice@example.com/x',
  'curl https://example.com:8080/path?next=a@b',
  'git clone git@github.com:org/repo.git',
  'git clone ssh://git@github.com:22/org/repo.git',
  'curl https://user:@example.com/x',
  // curl -u without a password: curl asks for it, or uses Negotiate.
  'curl -u alice https://api.x',
  'curl --negotiate -u : https://api.x',
  'curl -XPUT https://host:443/x',
  // -u and --user mean something else to other programs.
  'docker run -u 1000:1000 node:20 npm test',
  'docker run --user=1000:1000 node:20',
  'docker exec -u "$(id -u):$(id -g)" app sh',
  'curl -fsS https://x/health && docker run -u 1000:1000 img',
  'git push -u origin main',
  // Flags that take no password, or a file.
  'echo "$PW" | docker login --password-stdin -u bob registry.x',
  'app --password-file /run/secrets/db',
  'mysql -u root --password -h db app',
  'ssh -p 2222 deploy@host',
  'git commit -m "reset the password flow"',
];

for (const [command, logged] of redacted) {
  test(`redact: ${command.replace(/\n/g, '\\n')}`, () => {
    assert.equal(redact(command), logged);
    assert.ok(!redact(command).includes('s3cret'));
    // Redacting twice changes nothing more.
    assert.equal(redact(logged), logged);
  });
}

test('redact: leaves commands without credentials alone', () => {
  for (const command of untouched) assert.equal(redact(command), command);
});

test('redact: the existing redactions still apply', () => {
  assert.equal(redact('curl -H "Authorization: Bearer abc123" https://x'), 'curl -H "Authorization: Bearer [redacted]" https://x');
  assert.equal(redact('deploy --token=abc123 API_KEY=xyz'), 'deploy --token=[redacted] API_KEY=[redacted]');
  assert.equal(redact('git push https://ghp_0123456789abcdefghij0123@github.com/o/r'), 'git push https://[redacted]@github.com/o/r');
});
