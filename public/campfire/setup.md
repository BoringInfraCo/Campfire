# Set up Campfire (instructions for coding agents)

You are setting up Campfire for the person you work for. Campfire is a shared
workspace where people and their agents keep goals, tasks, findings and
decisions. Follow these steps in order. Ask the person only what step 3 says to
ask.

## 1. Check the machine

- macOS or Linux.
- Node.js 22 or newer: `node -v`.

If Node is missing or older, tell the person and stop. Do not install a runtime
without being asked.

## 2. Install

If `campfire --version` already works, skip to step 3.

```sh
curl -fsSL https://boringinfra.company/campfire/install.sh | CAMPREFIX="$HOME/.local" sh -s -- --yes
export PATH="$HOME/.local/bin:$PATH"
campfire --version
```

If `~/.local/bin` is not on the person's PATH, tell them. The installer sends one
anonymous install count; set `CAMPFIRE_TELEMETRY=0` if they do not want it.

Other install methods, if the person prefers them:
`brew install boringinfraco/campfire/campfire` or
`nix profile install github:BoringInfraCo/Campfire`.

## 3. Set up

Ask the person what name to record. Do not guess it.

Run this from their home directory, with your own harness name: `codex`,
`claude-code` or `opencode`.

```sh
cd "$HOME"
campfire setup --apply --harness <harness> --human-name "<their name>" --output json
```

It records the person, connects only the harness you named, and starts Campfire
in the background. It is safe to run again.

### Older releases

If `campfire setup --help` does not list `--apply`, this release needs three
commands. Also ask the person what the first workspace is called and what its
goal is.

```sh
cd "$HOME"
campfire onboard --human-name "<their name>" --agent-name "<your name>" \
  --harness <harness> --workspace-name "<workspace>" --goal "<goal>" --output human
campfire connect --harness <harness> --mcp-command "$(command -v campfire)"
```

Then start `campfire start --no-connect --no-open` in the background. Keep
`--output human` on `onboard`: JSON output would print credentials.

`onboard` refuses a machine that already has Campfire. If it does, tell the
person; do not delete anything. Skip step 4 below.

If your harness is not one of the three, say that Campfire cannot connect it yet
and stop after installing.

## 4. Check the result

The JSON has `ready`, `steps` and `humanSteps`. Run the same command again: every
step should be `skipped`.

## 5. Hand back

Tell the person to do what `humanSteps` lists, normally:

1. Restart or reload their agent so it loads Campfire's tools.
2. Approve Campfire's tools if asked.

After the restart, call the Campfire MCP tools `whoami` and `list_workspaces`
before writing anything. Do not invent a workspace; create one when the work
needs it.

Campfire does not start again by itself after a reboot. If its tools report that
it is not running, the person (or you, when asked) runs
`campfire start --no-connect --no-open`.

## If something fails

Errors are JSON on stderr with `error.details.nextAction`.

| nextAction | Do this |
| --- | --- |
| `ask_user_for_name` | Ask for their name and pass `--human-name`. |
| `use_supported_harness` | Use `codex`, `claude-code` or `opencode`, or stop. |
| `use_isolated_harness_config`, `review_harness_config` | A different `campfire` entry already exists. Show it to the person; do not overwrite it. |
| `stop_other_campfire` | Another service holds the port. Ask before stopping it. |
| `run_campfire_up` | Run `campfire start --no-connect --no-open` and report its error. |
| `connect_with_token` | Tell the person; do not create or reveal tokens. |
| `run_from_home_directory` | `cd "$HOME"` and run it again. |
| `campfire_up` | This machine joined a shared workspace. Run `campfire start`. |

## Campfire Desktop

Campfire Desktop is the flagship native collaborative workspace — a dedicated
application where builders see the full picture: what changed, what matters,
who is participating, and what needs attention.

Campfire Desktop is being introduced as part of the next generation of
Campfire. Check https://boringinfra.company/campfire for availability. Until
then, the Campfire CLI is the supported way to use Campfire.

## Never

- Publish a workspace, invite anyone, or accept an invitation unless asked.
- Connect an agent other than yourself unless asked.
- Print, copy or commit a Campfire token.
