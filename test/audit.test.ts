import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '../src/audit.js';

// Stripe keys are put together at run time: GitHub's push protection rejects key-shaped literals, even fake ones.
const stripeKey = (prefix: string) => `${prefix}_s3cret51HxYzAbCdEfGhIjKl`;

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
  // curl -u with an empty password: the user is an API key, as Stripe takes it.
  ['curl -u key_s3cret: https://api.x', 'curl -u [redacted]: https://api.x'],
  ['curl -u "key_s3cret:" https://api.x', 'curl -u "[redacted]:" https://api.x'],
  ['curl --user=key_s3cret: -U proxy_s3cret: https://api.x', 'curl --user=[redacted]: -U [redacted]: https://api.x'],
  // Stripe secret and restricted keys, wherever they appear.
  [`curl https://api.stripe.com/v1/charges -u ${stripeKey('sk_test')}:`, 'curl https://api.stripe.com/v1/charges -u [redacted]:'],
  [`stripe listen --api-key ${stripeKey('sk_live')}`, 'stripe listen --api-key [redacted]'],
  [`export STRIPE_KEY=${stripeKey('rk_live')}`, 'export STRIPE_KEY=[redacted]'],
  [`deploy ${stripeKey('rk_test')}`, 'deploy [redacted]'],
  // The MySQL clients' -ppass.
  ['mysql -uroot -ps3cret app', 'mysql -uroot -p[redacted] app'],
  ["mysql -h db -P3306 -u root -p's3cret two' app", 'mysql -h db -P3306 -u root -p[redacted] app'],
  ['mysqldump -uroot -ps3cret app | gzip > app.sql.gz', 'mysqldump -uroot -p[redacted] app | gzip > app.sql.gz'],
  ['mysqladmin -uroot -p"s3cret" status', 'mysqladmin -uroot -p[redacted] status'],
  ['docker exec -i db mariadb -uroot -ps3cret app < dump.sql', 'docker exec -i db mariadb -uroot -p[redacted] app < dump.sql'],
  ['/usr/bin/mysql -ps3cret app', '/usr/bin/mysql -p[redacted] app'],
  // The other MySQL and MariaDB clients, and MySQL Shell, take -ppass the same way.
  ['mariadb-dump -uroot -ps3cret --all-databases > all.sql', 'mariadb-dump -uroot -p[redacted] --all-databases > all.sql'],
  ['mariadb-admin -uroot -p"s3cret" ping', 'mariadb-admin -uroot -p[redacted] ping'],
  ['mariadb-import -uroot -ps3cret --local app users.csv', 'mariadb-import -uroot -p[redacted] --local app users.csv'],
  ['mariadb-show -uroot -ps3cret app', 'mariadb-show -uroot -p[redacted] app'],
  ['mariadb-check -uroot -ps3cret --all-databases', 'mariadb-check -uroot -p[redacted] --all-databases'],
  ['mysqlimport -uroot -ps3cret --local app users.csv', 'mysqlimport -uroot -p[redacted] --local app users.csv'],
  ['mysqlshow -uroot -ps3cret app', 'mysqlshow -uroot -p[redacted] app'],
  ['mysqlcheck -uroot -ps3cret --auto-repair app', 'mysqlcheck -uroot -p[redacted] --auto-repair app'],
  ['mysqlpump -uroot -ps3cret app > app.sql', 'mysqlpump -uroot -p[redacted] app > app.sql'],
  ['mysqlbinlog -R -h db -uroot -ps3cret binlog.000042', 'mysqlbinlog -R -h db -uroot -p[redacted] binlog.000042'],
  ["mysqlsh -uroot -p's3cret two' -h db --sql -e 'select 1'", "mysqlsh -uroot -p[redacted] -h db --sql -e 'select 1'"],
  // sshpass's -p, but not the -p of the command it runs.
  ['sshpass -p s3cret ssh -p 2222 deploy@host', 'sshpass -p [redacted] ssh -p 2222 deploy@host'],
  ['sshpass -ps3cret scp -P 2222 f deploy@host:', 'sshpass -p[redacted] scp -P 2222 f deploy@host:'],
  ["sshpass -v -P 'assword:' -p 's3cret two' ssh host", "sshpass -v -P 'assword:' -p [redacted] ssh host"],
  // httpie and xh: -a and --auth.
  ['http -a alice:s3cret https://api.x', 'http -a alice:[redacted] https://api.x'],
  ['http --auth=alice:s3cret POST api.x name=x', 'http --auth=alice:[redacted] POST api.x name=x'],
  ['https -A digest --auth "alice:two s3cret" api.x', 'https -A digest --auth "alice:[redacted]" api.x'],
  ['xh -aalice:s3cret api.x', 'xh -aalice:[redacted] api.x'],
  ['http -a key_s3cret: api.x', 'http -a [redacted]: api.x'],
  // With -A bearer, -a holds a token, colon or not, and all of it goes. The last -A counts.
  ['http -A bearer -a s3cretT0ken https://api.x', 'http -A bearer -a [redacted] https://api.x'],
  ['http --auth-type=bearer --auth s3cretT0ken api.x', 'http --auth-type=bearer --auth [redacted] api.x'],
  ['xh --auth-type bearer --auth=s3cretT0ken api.x', 'xh --auth-type bearer --auth=[redacted] api.x'],
  ['xh -a s3cretT0ken -Abearer api.x', 'xh -a [redacted] -Abearer api.x'],
  ["https -A 'bearer' -a 'abc:s3cret' api.x", "https -A 'bearer' -a '[redacted]' api.x"],
  ['http -A basic -A bearer -a "s3cretT0ken" api.x', 'http -A basic -A bearer -a "[redacted]" api.x'],
  ['http -a alice:s3cret a.x; xh -A=bearer -a s3cretT0ken b.x', 'http -a alice:[redacted] a.x; xh -A=bearer -a [redacted] b.x'],
  // A token of letters only is not taken for an auth type.
  ['xh -A bearer -a abcdefTOKEN api.x', 'xh -A bearer -a [redacted] api.x'],
  // smbclient: what follows the %.
  ['smbclient //files/share -U alice%s3cret -c ls', 'smbclient //files/share -U alice%[redacted] -c ls'],
  ['smbclient //files/share -Ualice%s3cret', 'smbclient //files/share -Ualice%[redacted]'],
  ["smbclient -U 'CORP\\alice%two s3cret' //files/share", "smbclient -U 'CORP\\alice%[redacted]' //files/share"],
  ['smbclient --user=alice%s3cret //files/share', 'smbclient --user=alice%[redacted] //files/share'],
  ['smbclient --user alice%s3cret //files/share', 'smbclient --user alice%[redacted] //files/share'],
  // The other Samba clients, and net with its rpc, ads or rap method, take -U user%pass the same way.
  ['rpcclient -U alice%s3cret -c enumdomusers dc1', 'rpcclient -U alice%[redacted] -c enumdomusers dc1'],
  ["rpcclient -U 'CORP\\alice%two s3cret' dc1", "rpcclient -U 'CORP\\alice%[redacted]' dc1"],
  ['smbcacls //files/share dir/report.txt -U alice%s3cret', 'smbcacls //files/share dir/report.txt -U alice%[redacted]'],
  ['smbcacls --user=CORP/alice%s3cret //files/share f.txt', 'smbcacls --user=CORP/alice%[redacted] //files/share f.txt'],
  ['smbget -U alice%s3cret smb://files/share/report.pdf', 'smbget -U alice%[redacted] smb://files/share/report.pdf'],
  ['smbget -R --user alice%s3cret smb://files/share/dir', 'smbget -R --user alice%[redacted] smb://files/share/dir'],
  ['smbtree -Ualice%s3cret', 'smbtree -Ualice%[redacted]'],
  ['smbcquotas //files/share -u bob -U alice%s3cret -L', 'smbcquotas //files/share -u bob -U alice%[redacted] -L'],
  ['net rpc user list -S dc1 -U admin%s3cret', 'net rpc user list -S dc1 -U admin%[redacted]'],
  ['sudo net ads join -U administrator%s3cret', 'sudo net ads join -U administrator%[redacted]'],
  ['net rap share -S files --user=admin%s3cret', 'net rap share -S files --user=admin%[redacted]'],
  ["bash -c 'sshpass -p s3cret ssh host; mysql -ps3cret app'", "bash -c 'sshpass -p [redacted] ssh host; mysql -p[redacted] app'"],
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
  // -p is a port, a parent directory, a PID or a patch to other programs; `mysql -p db` asks for the password.
  'mysql -u root -p app',
  'mysql -h db -P3306 -P 3306 -uroot -p',
  'mkdir -p build/out && cp -p a b',
  'docker run -p 3306:3306 -d mysql:8',
  'docker compose -f mysql.yml -pproj up',
  'lsof -p 1234',
  'git add -p',
  'npx next dev -p 3000',
  'sshpass -f ~/.pw ssh -p 2222 deploy@host',
  'sshpass -e ssh -p2222 deploy@host',
  // -a and -U to other programs, and the forms that carry no password.
  'npx http-server -a 0.0.0.0 -p 8080',
  'python -m http.server 8000',
  'wget http://example.com/f -a wget.log',
  'http -a alice https://api.x',
  'smbclient -L //files -U alice',
  'smbclient -L //files -U alice%',
  'sort -u names.txt',
  // -a is user[:pass] unless the last -A of the same command is bearer; -A is something else to wget.
  'http -A bearer -A basic -a alice api.x',
  'http -A digest -a alice api.x',
  'xh -A bearer a.x && http -a alice b.x',
  'wget -r -A bearer -a wget.log https://x/',
  // -p followed by a space asks for the password; `mysqlsh.yml` is not mysqlsh.
  'mysqlsh -uroot -p -h db --sql',
  'mariadb-dump -u root -p app > app.sql',
  'mysqlbinlog -R -h db -u root -p binlog.000042',
  'docker compose -f mysqlsh.yml -pproj up',
  // No password after -U, -U% (no user), smbget's -u (--update) and smbcquotas' -u (whose quota).
  'rpcclient -U% -c srvinfo files',
  'smbcquotas //files/share -U alice -u bob',
  'smbget -u -R smb://files/share/My%20Docs',
  'net rpc share -S files -U alice',
  // Publishable keys are public, and these are not keys.
  'echo pk_test_4eC39HqLyjWDarjtT1zdp7dc',
  'pytest tests/test_sk_test_helpers.py -k sk_test_short',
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
