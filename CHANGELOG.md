# Changelog

## 0.1.0 (unreleased)

First release.

- One `polyfence.yaml` policy enforced through hooks in Claude Code, Codex CLI, Gemini CLI and Antigravity (experimental).
- Shell parser that sees through `&&`, pipes, `$(...)`, backticks, `bash -c`, `eval`, `sudo`, `env`, `VAR=1`, `timeout`, `xargs`, `git -C` and heredocs.
- Path rules that apply to file tools *and* to paths inside shell commands. `writePath` and `outsideWorkspace` cover modifications only.
- `recommended` and `strict` presets.
- Policy tests (`polyfence test`) for CI.
- Native static layers: Codex `prefix_rule` files and Gemini policy-engine TOML.
- Audit log (`polyfence log`), `check --explain`, `doctor`, `install --dry-run`, `uninstall`.
- Claude Code plugin and marketplace manifest.
- Zero runtime dependencies (single bundled file).

Hardening before the first release:

- Policies are layered: the user-level policy keeps applying under a project policy, and a policy nearer to the working directory adds to the project's instead of replacing it.
- A project policy's `allow` rules, `default: allow` and `onError: allow` are ignored until `polyfence trust` records the file's content.
- The policy is looked up from the directory the session started in (`CLAUDE_PROJECT_DIR`, `GEMINI_PROJECT_DIR`), so changing directory can't swap it.
- Unreadable hook input and an unknown agent name fail closed.
- New `script` match key: shell code with quoted text, comments and heredoc data blanked. `ask-sudo`, `no-pipe-to-shell` and `no-husky-bypass` use it, so mentioning `sudo` or `curl | sh` in a commit message no longer matches.
- `command` patterns see an argument that contains whitespace as `<text>`, so `git commit -m "support -json output"` is no longer read as `git commit -n`.
- New `readPath` match key. `protect-secrets` blocks reads only; the new `ask-write-secrets` asks before a secrets file is created, overwritten or deleted. `ls .env`, `cp .env.example .env` and `--env-file .env` are no longer denied.
- New rules: `no-guardrail-tampering`, `ask-agent-bypass`, `ask-hooks-path-config`.
- More wrappers are seen through: `time -p`, `caffeinate`, `setsid`, `flock`, `strace`, `busybox`, `arch`, `watch`, `ssh`, `su -c`, `npx -c`.
- Claude Code: `Grep` globs, the `PowerShell` tool and paths nested inside MCP arguments are checked.
- Audit entries carry the session id, subagent id and type, tool-use id and permission mode. Credentials in commands are redacted, and the log rotates at 5 MB.
- With no user-level policy, an untrusted project policy can't leave out, disable or replace rules of the built-in `recommended` preset: the preset stays on underneath until `polyfence trust`.
- A `$(...)` or backtick inside `$((...))` arithmetic, and `$((cmd) )`, which bash runs as a command substitution, are checked instead of skipped.
- `install` and `doctor` with only a user-level policy use the project directory, not `~/.config/polyfence`.
- `command` patterns are also tried against commands a segment wraps, so `op run -- git push -f`, `docker exec app rm -rf /` and `find -exec` are caught without listing every wrapper. Quoted text, the arguments of `echo`/`grep`/`man` and the subcommand of tools such as `git` are skipped.
- Windows: path rules handle drive letters, backslashes, Git Bash paths and `~`; `git.exe` is `git`; the `PowerShell` tool is parsed with `\` as a path separator. CI runs Node 20 and, without gating, Windows.
- Hook events that carry no tool call get a neutral reply instead of a verdict.
- Loaded and layered policies are cached within a process and refreshed as soon as a policy file or `trusted.json` changes.
- `polyfence log -n 0` prints nothing, and an `-n` that isn't a non-negative integer is an error instead of printing the whole log.
- `install` and `uninstall` remove only polyfence's hooks from a hook entry, so your own hooks in the same entry are kept. `install` refuses a settings file whose `hooks` value isn't an object instead of rewriting it.
- `install` also refuses a settings file whose `PreToolUse` or `BeforeTool` value isn't a list, instead of replacing it and losing what was there. `uninstall` leaves such a file as it is.
- `polyfence --help` lists every flag the commands accept, including `--policy`, `init --force`, `uninstall --dry-run`, `check --json`/`--cwd`/`--agent`/`-v`, `log --outcome`, `-h` and `-V`.
- A file or directory whose name starts with two dots, such as `..data`, counts as inside the workspace: `outsideWorkspace` no longer flags writes to it, and relative path patterns can match it.
- `polyfence log` skips a line that is valid JSON but not an audit entry, such as `null` or `{}`, instead of crashing.
- `polyfence log --outcome` takes only `deny`, `ask`, `allow` or `defer`. Any other value (`DENY` gets a hint) or a missing value is an error, instead of printing no entries or an unfiltered log.
- An unknown top-level key in a policy, such as `rule:` or `defualt:`, is an error that names the key, suggests the nearest valid one and lists the rest, instead of being ignored along with what it held.
- The audit log also redacts URL passwords (`https://user:[redacted]@host`), curl's `-u`/`--user` and `-U`/`--proxy-user` passwords, and the value of `--password`-style flags given with a space or `=`. The user name is kept, and policy rules still see the command as sent.
- An unknown key inside a rule or a policy test, such as `decison:`, `reasn:` or a test's `tool:`, is an error that names the key, suggests the nearest valid one and lists the rest, instead of being ignored. A misspelt `decision` used to leave the rule at `deny`.
- The audit log also redacts curl's `-u key:` (an API key sent as the user with no password, as Stripe takes it), Stripe `sk_`/`rk_` secret keys, the MySQL clients' `-ppass`, `sshpass -p`, the password in httpie's and xh's `-a`/`--auth`, and the password in smbclient's `-U user%pass`. Each flag is redacted only in its own program's command, so `ssh -p 2222`, `mkdir -p` and `mysql -p db` are logged as they are.
- An unknown key inside a rule's `match:`, such as `comand:` or `paths:`, gets the same "did you mean" hint as other policy keys. The rest of the message is unchanged.
- The audit log also redacts httpie's and xh's bearer token: all of the `-a`/`--auth` value when the command's last `-A`/`--auth-type` is `bearer`. It also redacts `-ppass` in `mariadb-dump`, `mariadb-admin`, `mariadb-import`, `mariadb-show`, `mariadb-check`, `mysqlimport`, `mysqlshow`, `mysqlcheck`, `mysqlpump`, `mysqlbinlog` and `mysqlsh`, and the password in `-U user%pass` for `rpcclient`, `smbcacls`, `smbcquotas`, `smbtree`, `smbget` and `net rpc`/`ads`/`rap`. As before, each is redacted only in its own program's command.
