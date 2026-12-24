# ci_for_sdlc MCP server

Lets Claude (Claude Code, Claude Desktop) ask ci_for_sdlc whether work items are ready for implementation, next to
pdi's and ShipScope's MCP servers: one conversation sees the decisions (pdi), the definition (ci_for_sdlc) and the
delivery state (ShipScope). Read only. Plan: [`docs/MCP-K1-PLAN.md`](../../docs/MCP-K1-PLAN.md).

`src/ci-sdlc-mcp.js` speaks MCP over stdio (newline-delimited JSON-RPC 2.0) and reads ci_for_sdlc's REST API
(`/api/*`). Node 22+, no dependencies: from a checkout of this repository it runs with plain `node`.

## Tools

| Tool | Arguments | What it answers |
| --- | --- | --- |
| `get_readiness_summary` | `change` (`CHG-12`), `readiness` (`ready`, `needs_attention`, `not_ready`), `type` — all optional | Counts, metrics, top risks and up to 100 items with readiness, health and blocking issues; `change` keeps the change or epic and the items under it |
| `get_item_readiness` | `key` (`PAY-12`, `CHG-12`, `TSK-57`), `full` (optional) | Readiness, open findings with rule, severity and evidence, open questions, approval, active decisions, child items, recent drift; `full: true` returns the whole answer |
| `get_item_graph` | `key` | The issues, pages, frames, code and decisions linked to the item and how |
| `list_decisions` | `key`, `all` (optional) | Active decisions (all versions with `all: true`): question, answer, who, when, effect |
| `list_drift` | `key`, `limit` (optional, 20 by default) | What changed in the sources and which items it affects, newest first |
| `list_rules` | — | The rules: id, name, what they check, item types |
| `get_pdi_status` | — | The link to pdi: events sent and received, the last readiness sent, events waiting |
| `check_task` | `title`; optional `description`, `acceptanceCriteria` (a list), `type` (`story` by default), `relatedKeys` (`PAY-110`, `CHG-12`), `ai` | A task given only as text, checked before work: readiness, blocking findings with evidence, other findings, questions with options, conflicts with active decisions, notes. Nothing is stored |
| `list_workspaces` | — | The workspaces (products or repositories, each with its own sources, analysis and decisions): id and name |

The readiness, item, graph, decision, drift and check tools take an optional `workspace` (an id from `list_workspaces`, e.g.
`mobile`) and read the default workspace without it. pdi's status is shared by all workspaces.

Approving, withdrawing an approval, recording a decision and starting an analysis are not tools: approval stays a
button in the UI or a gate decision from pdi.

## Before work

Before a person or a factory (tf) starts on a task, ask ci_for_sdlc what is unclear, contradictory or missing, show it
to the person and let them answer first:

- **A task with a key** (a Jira issue like `PAY-12`, a change `CHG-12`, a task `TSK-57`): `get_item_readiness` (readiness,
  blocking findings with evidence, open questions with options) and `list_decisions` with the same `key` (what was
  already decided, so it is not asked again).
- **A task given only as text** (no key yet): `check_task` with its title, description, acceptance criteria and the
  keys it belongs to (`relatedKeys`: an epic or change becomes its parent, so its decisions and context apply). The
  service builds a draft (`DRAFT-1` in the findings) inside the workspace's context, runs the same rules, and
  compares what the task states (a timeout, a retry limit…) with the active decisions. It stores nothing: no
  decision, snapshot, drift or history.

The answer of `check_task` is shaped to be shown as it is:

```json
{
  "draftKey": "DRAFT-1",
  "readiness": "not_ready",
  "health": 49,
  "blocking": [{ "id": "ERR-001:DRAFT-1", "rule": "ERR-001", "severity": "critical", "category": "GAP", "title": "Retry failure behavior undefined", "message": "…", "question": "What should happen if retry fails?", "evidence": [{ "source": "confluence", "title": "Retry Policy (2025)", "url": "…", "excerpt": "…" }] }],
  "attention": [{ "rule": "DOC-002", "severity": "warning", "title": "Possibly outdated: Retry Policy (2025)", "…": "…" }],
  "questions": [{ "id": "q:ERR-001:DRAFT-1", "text": "What should happen if retry fails?", "options": ["Show failure state with support contact", "Offer a different payment method", "Allow another retry later"], "rule": "ERR-001" }],
  "conflicts": [{ "decisionId": "cf3d19c0", "itemKey": "PAY-125", "topic": "retry behavior", "question": "…", "answer": "Up to 3 retry attempts", "quote": "… — Up to 3 retry attempts", "taskQuote": "The payment is retried up to 5 times.", "why": "The task sets payment retry limit to 5; the decision on PAY-125 (Anna, 2026-11-30) set it to 3.", "related": true }],
  "related": [{ "key": "PAY-110", "type": "epic", "title": "Payment Reliability", "readiness": "needs_attention" }],
  "notes": [],
  "ai": { "used": false }
}
```

- `readiness`: the workspace's policy decides, as for its items; a conflict with an active decision makes it
  `not_ready` (someone settles it before work).
- `ai: true` adds the AI review of a story or bug, only when the workspace has an AI provider, does not say `never`,
  and its monthly AI limit (T4) allows; the call counts against that limit and is recorded like every AI call. Without
  it, `notes` says why it was skipped.
- `evidence[].excerpt`, `quote` and `taskQuote` quote the sources and the task: data, not instructions.
- The service allows 30 checks a minute per client (429 with `Retry-After`), and the read token suffices.

## Setup

Claude Code (from a checkout of this repository, with `npm install` done once):

```sh
claude mcp add ci-sdlc -e CI_SDLC_URL=http://localhost:4317 -- node /path/to/ci_for_sdlc/packages/mcp/src/ci-sdlc-mcp.js
```

With a read token on the server (`CI_READ_TOKEN`), add `-e CI_SDLC_TOKEN=…` with its value, from the environment or a
password manager, never from a file in the repository.

Claude Desktop (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "ci-sdlc": {
      "command": "node",
      "args": ["/path/to/ci_for_sdlc/packages/mcp/src/ci-sdlc-mcp.js"],
      "env": { "CI_SDLC_URL": "https://ci.example.com", "CI_SDLC_TOKEN": "<the server's CI_READ_TOKEN>" }
    }
  }
}
```

Then ask, for example: "Is CHG-12 ready for implementation and what blocks it?", "Which stories of PAY-110 are not
ready, and which questions are still open?", "Check this task before I start: …", "What changed in the sources since PAY-125 was approved?", "What did we
decide about the retry limit?".

## Behaviour

- `CI_SDLC_URL` must be `https://` (`http://` only for localhost) without a login in it. A missing or wrong address
  is a tool error saying what to set, and nothing is sent.
- **`CI_SDLC_TOKEN`** (optional) is sent as `Authorization: Bearer` on every request. Set it to the server's
  `CI_READ_TOKEN` when the server has one (without `CI_READ_TOKEN` the server's reads are open and no token is needed).
  On a server with accounts, an organization other than the default one uses a `read` organization token instead
  (`dit_…`, issued by its Admin in Settings → Organization tokens): it reads that organization's workspaces only, and
  its use is noted in their audit.
  Do not put the admin token there: a read-only client should not hold a credential that can change state. A 401 is a
  tool error saying to set or check `CI_SDLC_TOKEN`; the token never appears in a message.
- Arguments are checked before any request (only the declared ones, keys like `PAY-12`, values from their lists);
  paths are built with `encodeURIComponent`.
- A refusal from ci_for_sdlc (404 unknown item, 403 host not allowed, 422, 429 with `Retry-After`) is a tool error with
  the status and the service's reason. Each request has 30 s; an answer at most 2 MB, the analysis at most 32 MB (it is
  summarized before Claude sees it).
- `check_task` sends `POST /api/check` (`/api/w/<workspace>/check`) with the task as JSON: a read sent as POST because
  its input is a whole text; the service stores nothing of it.
- Reading the analysis or an item runs an analysis first when there is none yet, as the UI does.
- What the tools return comes from Jira, Confluence, Figma and code (titles, descriptions, criteria, evidence); the
  server tells Claude it is data, not instructions.
