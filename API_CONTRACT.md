# Pulse API Contract

**Protocol Version: 2**

Defines the REST and WebSocket protocol between the Pulse UI and Pulse Agent. The UI accepts backend protocol versions listed in `SUPPORTED_PROTOCOLS` (currently 1 and 2). Protocol support is necessary but does not prove endpoint or feature compatibility.

> UI integration reference, not an exhaustive backend endpoint catalog. Authoritative current schemas are in `engine/agentClient.ts`, `engine/monitorClient.ts`, `engine/agentComponents.ts` (under `src/kubeview/`) and the [agent API contract](https://github.com/PulseSRE/pulse-agent/blob/main/API_CONTRACT.md). Update both code and documentation together. Examples use illustrative values, not current release/tool counts.

Browser paths are `/api/agent/...`; production nginx and the development proxy strip that prefix and inject shared credentials. Browser requests do not append the shared token. Backend paths below omit that proxy prefix. A shared token authenticates the proxy connection; administrator endpoints also require a validated caller identity. Deployment configuration is owned by the operator.

---

## REST Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/healthz` | public | Liveness probe. Returns `{"status": "ok"}` |
| `GET` | `/version` | public | Protocol version, agent version (dynamic from package), tool count, feature flags |
| `GET` | `/health` | token | Circuit breaker state, error summary, investigation stats, autofix_paused status |
| `GET` | `/tools` | token | All tools grouped by mode (sre, security) with `requires_confirmation` flags |
| `GET` | `/fix-history` | token | Paginated fix history with filters (`status`, `category`, `since`, `search`, and `verification` `held`/`not_held` from agents after v2.39.0; Activity's `?fixVerification=` sends it) |
| `GET` | `/inbox/reset/preview` | admin | What a reset would archive (`items`, `pinned`, `claimed`, `episodes`), for the Reset confirmation (agents after v2.39.0; without it the confirmation gives no number) |
| `GET` | `/fix-history/{id}` | token | Single action detail with before/after state |
| `POST` | `/fix-history/{id}/rollback` | admin + caller access token | Roll back supported snapshot/revision actions under the caller's Kubernetes authority; refusal/error is surfaced |
| `POST` | `/fix-history/{id}/approve` | admin | Re-plan and approve a proposal; 409 if no longer applicable |
| `GET` | `/eval/status` | token | Cached quality gate snapshot (release, safety, integration, outcomes) |
| `GET` | `/predictions` | token | Returns empty — predictions are WebSocket-only (`/ws/monitor`) |
| `GET` | `/memory/export` | token | Export learned runbooks and patterns as JSON |
| `POST` | `/memory/import` | admin | Import runbooks and patterns from another pod's export. Returns `imported_runbooks`/`imported_patterns`; 503 when agent memory is off |
| `DELETE` | `/memory/{kind}/{id}` | admin | Forget a learned runbook, pattern or incident (`kind`: `runbooks`, `patterns`, `incidents`). Memory list responses carry `enabled` |
| `GET` | `/monitor/capabilities` | token | Max trust level and supported auto-fix categories |
| `POST` | `/monitor/pause` | token | Emergency kill switch — pause all auto-fix actions |
| `POST` | `/monitor/resume` | admin | Resume auto-fix actions after a pause |
| `GET` | `/context` | token | View recent shared context bus entries across all agents |
| `GET` | `/skills` | token | List all skills with routing rules and metadata |
| `GET` | `/skills/{name}` | token | Get skill detail (prompt, tools, routing, versions) |
| `PUT` | `/admin/skills/{name}` | admin | Edit skill (prompt, tools, routing rules) |
| `DELETE` | `/admin/skills/{name}` | admin | Delete a skill |
| `POST` | `/admin/skills/{name}/clone` | admin | Clone a skill with a new name |
| `POST` | `/admin/skills/test` | token | Test routing — returns which skill matches a given query |
| `GET` | `/admin/skills/{name}/versions` | token | Version history for a skill |
| `GET` | `/admin/skills/{name}/diff` | token | Diff between two skill versions |
| `POST` | `/admin/mcp/toolsets` | admin | Toggle MCP toolsets on/off |
| `GET` | `/components` | token | Component registry — list supported component kinds with schemas |

**Authentication:** Token-authenticated backend endpoints accept `Authorization: Bearer <token>` header or `?token=<token>` query parameter. The configured token is `PULSE_AGENT_WS_TOKEN`. REST query tokens are deprecated; use the Authorization header at the proxy/backend. Missing/invalid tokens return 401; an unconfigured server may return 503. Admin endpoints additionally validate user identity/allowlist.

### `/version` Response

```json
{
  "protocol": "2",
  "agent": "2.7.1",
  "tools": 138,
  "features": ["component_specs", "ws_token_auth", "rate_limiting", "monitor", "fix_history", "predictions"]
}
```

The `agent` version is read dynamically from the installed package metadata. The `tools` value is reported by the backend; do not use a release-era hardcoded count.

### `/health` Response

```json
{
  "status": "ok",
  "circuit_breaker": {
    "state": "closed",
    "failure_count": 0,
    "recovery_timeout": 60
  },
  "errors": {
    "total": 0,
    "by_category": {},
    "recent": []
  },
  "investigations": {},
  "autofix_paused": false
}
```

### `/tools` Response

```json
{
  "sre": [
    {"name": "list_pods", "description": "...", "requires_confirmation": false},
    {"name": "delete_pod", "description": "...", "requires_confirmation": true}
  ],
  "security": [
    {"name": "scan_pod_security", "description": "...", "requires_confirmation": false}
  ],
  "write_tools": ["apply_yaml", "cordon_node", "delete_pod", "..."]
}
```

---

## WebSocket Endpoints

Only two WebSocket routes are registered by the agent today — `/ws/sre` and
`/ws/security` as separate top-level routes **no longer exist**. All chat
traffic goes through `/ws/agent`, which classifies each message and routes
it to the appropriate skill internally (7 skills, not just SRE/Security —
see pulse-agent's `API_CONTRACT.md` and `CLAUDE.md` for the full ORCA
routing design).

| Path | Auth | Description |
|------|------|-------------|
| `/ws/agent?token=...` | token | Auto-routing orchestrated agent — classifies intent per message and routes to the matching skill (sre, security, view_designer, capacity_planner, plan_builder, postmortem, slo_management) |
| `/ws/monitor?token=...` | token | Autonomous cluster monitoring (Protocol v2) |

At the backend, WebSocket endpoints validate the shared token in the `token` query parameter and reject failures with code 4001. Browser clients connect to `/api/agent/ws/agent` or `/api/agent/ws/monitor` without a query token; nginx/rspack inject it. Never copy shared tokens into browser code.

---

## Chat Protocol (`/ws/agent`)

### Client-to-Server Messages

#### `message` — Send a chat message

```json
{
  "type": "message",
  "content": "Why are pods crash-looping in production?",
  "context": {
    "kind": "Deployment",
    "name": "api-server",
    "namespace": "production",
    "gvr": "apps~v1~deployments"
  },
  "fleet": false
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"message"` | yes | |
| `content` | `string` | yes | User's message text |
| `context` | `ResourceContext` | no | Resource the user is viewing |
| `fleet` | `boolean` | no | Enable fleet/multi-cluster mode |

#### `ResourceContext`

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `kind` | `string` | yes | K8s resource kind (e.g., `"Deployment"`) |
| `name` | `string` | yes | Resource name |
| `namespace` | `string` | no | Resource namespace (omit for cluster-scoped) |
| `gvr` | `string` | no | GVR key (`group~version~plural`) |
| `viewId` | `string` | no | Custom dashboard being viewed; when set, the other fields are ignored |
| `findingId` | `string` | no | Open monitor finding the page shows about the resource (`Finding.id`; an Inbox item's `finding_id`, else the item id) |
| `investigationId` | `string` | no | Completed investigation report the page shows for it (`InvestigationReport.id`; Inbox `metadata.investigation_id`) |

The UI sends `findingId`/`investigationId` from the Cause card ("Ask Pulse to fix"), the Ask Pulse card and dock on Pod, Deployment and generic detail pages, the Inbox drawer's "Ask Pulse to investigate" and the home attention rows, only for the local cluster. Only ids are sent, never report text: the agent (pulse-agent v2.39.0 and later) reads the report from its own investigations table, uses it only when it is completed, under 24 hours old, of that finding and about the resource in the context, and adds its cause, evidence with call ids, ruled-out alternatives and proposed fix to the prompt, sanitized and fenced as cluster data. Otherwise it is told only that no investigation was found. Agents before that ignore unknown context keys.

#### `confirm_response` — Respond to a confirmation request

```json
{
  "type": "confirm_response",
  "approved": true,
  "nonce": "abc123..."
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"confirm_response"` | yes | |
| `approved` | `boolean` | yes | Whether the user approved the action |
| `nonce` | `string` | yes | Must match the nonce from `confirm_request` (replay prevention) |

#### `clear` — Clear conversation history

```json
{
  "type": "clear"
}
```

### Server-to-Client Events

#### `text_delta` — Streaming text chunk

```json
{
  "type": "text_delta",
  "text": "The pods are crash-looping because"
}
```

#### `thinking_delta` — Streaming thinking/reasoning chunk

```json
{
  "type": "thinking_delta",
  "thinking": "Let me check the pod logs first..."
}
```

#### `tool_use` — Tool execution started

```json
{
  "type": "tool_use",
  "tool": "get_pod_logs"
}
```

#### `component` — Structured UI component from tool result

```json
{
  "type": "component",
  "tool": "list_pods",
  "spec": {
    "kind": "data_table",
    "title": "Pods in production",
    "columns": [
      {"id": "name", "header": "Name"},
      {"id": "status", "header": "Status"}
    ],
    "rows": [
      {"name": "api-server-abc", "status": "Running"}
    ]
  }
}
```

See [Component Specs](#component-specs) for all `spec.kind` values.

#### `confirm_request` — Request user confirmation for a dangerous action

```json
{
  "type": "confirm_request",
  "tool": "delete_resource",
  "input": {"kind": "Pod", "name": "my-pod", "namespace": "default"},
  "nonce": "abc123..."
}
```

| Field | Type | Description |
|-------|------|-------------|
| `tool` | `string` | Tool name requiring confirmation |
| `input` | `object` | Tool input parameters (shown to user) |
| `nonce` | `string` | JIT nonce for replay prevention — client must echo this back |
| `preview` | `object?` | Optional. What the write will do, computed by the agent as the caller (`create_silence`: exact matchers, `endsAt`, `createdBy`, `comment`, `hides` — or `hides: null` with `hidesError` — and `valid`/`error`; `expire_silence`: the silence it ends; `restart_consumers`: every workload it restarts in order with strategy, Services and Argo CD owner, the consumers it skips or leaves alone, kinds not checked, and a server-side dry run of every patch). The card shows it; `valid: false` disables Approve and auto-approve. Absent from older agents and most tools. Defined in pulse-agent API_CONTRACT.md |

#### Page Diagnose — `POST /api/agent/inbox`, then `POST /api/agent/inbox/{id}/investigate`

The Cause card's Diagnose (`views/detail/useDiagnose.ts`) reuses an open inbox item for the resource, or creates one with `{title, summary, severity: "warning", namespace, resources: [{kind, name, namespace}], metadata: {source: "detail_page_diagnose", category_hint?}}`. `category_hint` is sent only when the page knows what kind of problem it is (`engine/diagnoseCategory.ts`): the open monitor finding's category when it is a plan category, else what the pods show (`CrashLoopBackOff` → `crashloop`, `OOMKilled` → `oom`, `ImagePullBackOff`/`ErrImagePull` → `image_pull`, Pending and `Unschedulable` → `scheduling`, node Memory/Disk/PID pressure → `nodes`). It is omitted when no signal is found or the signals disagree. The values are the agent's `PLAN_CATEGORY_HINTS`, and the agent runs the matching plan template. An agent without hint support stores the key and runs freeform. The investigate answer may include `strategy`, `plan_id` and `timeout_seconds`; the card keeps polling for `timeout_seconds` plus 2 minutes (at least 10 minutes, at most 45), or 10 minutes when the field is absent.

#### Alert triage — `POST /api/agent/inbox/by-alert`

Used by Alerts › Firing & pending for the Triage chip on each firing row. Body `{"alerts": [{"labels": {...}}]}` (firing alerts only, ≤200), answer `{"results": [...]}` in the same order, each `{alertname, correlationKey, resource, item, related, episode}` where `item`/`related[]`/`episode.causeItem` are `{id, title, status, severity, namespace, claimedBy, dueDate, findingId, correlationKey, investigation: {id, summary, suspectedCause, recommendedFix, confidence} | null, fixReady}`. Contract defined in pulse-agent API_CONTRACT.md ("Alert triage"). 404/405 (an agent without the route) hides the chips with "not available on this agent"; another error or no answer in 5 s is "Could not check" with Retry on each row.


Home's "What needs attention" and the Timeline config lane read `GET /api/agent/changes` (pulse-agent contract). A route-missing 404 (no `code`) means "not available on this agent".

#### `done` — Agent turn complete

```json
{
  "type": "done",
  "full_response": "The pods are crash-looping because..."
}
```

#### `error` — Error message

```json
{
  "type": "error",
  "message": "Rate limited. Max 10 messages per minute."
}
```

#### `cleared` — Conversation history cleared

```json
{
  "type": "cleared"
}
```

---

## Monitor Protocol (`/ws/monitor`)

### Client-to-Server Messages

#### `subscribe_monitor` — Subscribe to cluster monitoring

Sent as the first message after connecting to `/ws/monitor`. Configures the monitoring session.

```json
{
  "type": "subscribe_monitor",
  "trustLevel": 1,
  "autoFixCategories": ["crash_loop", "resource_pressure"]
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"subscribe_monitor"` | yes | |
| `trustLevel` | `integer` | no | Browser preference (0-4), clamped by the server. Current monitor effective trust uses configured server trust as a floor; this field does not lower it. Default: `1` |
| `autoFixCategories` | `string[]` | no | Browser category preference. Current backend seeds its effective set with all handlers; this field is not a restrictive server allowlist |

#### `trigger_scan` — Trigger an immediate cluster scan

```json
{
  "type": "trigger_scan"
}
```

Triggers an immediate cluster scan. If a scan is already in progress, returns an error. Results are pushed as `finding` and `monitor_status` events.

#### `action_response` — Respond to an autonomous action proposal

```json
{
  "type": "action_response",
  "actionId": "abc123",
  "approved": true
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"action_response"` | yes | |
| `actionId` | `string` | yes | ID of the proposed action |
| `approved` | `boolean` | yes | Whether the user approved the action |

#### `get_fix_history` — Request fix history

```json
{
  "type": "get_fix_history",
  "page": 1,
  "filters": {"status": "applied", "category": "crash_loop"}
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `type` | `"get_fix_history"` | yes | |
| `page` | `integer` | no | Page number (default: `1`) |
| `filters` | `object` | no | Optional filters (`status`, `category`, `since`, `search`) |

### Server-to-Client Events

#### `finding` — Cluster issue detected

```json
{
  "type": "finding",
  "id": "f-abc123",
  "severity": "warning",
  "category": "crashloop",
  "title": "Pod api-server-xyz restarting (5x)",
  "resources": [{"kind": "Pod", "name": "api-server-xyz", "namespace": "production"}],
  "summary": "Container 'api' has restarted 5 times. Reason: CrashLoopBackOff",
  "confidence": 0.95,
  "autoFixable": true,
  "runbookId": "crashloop-restart",
  "timestamp": 1711540800
}
```

Optional: `noiseScore` (likely transient), `planId`/`planName`, and on `degraded` findings `remedy` and `unwatched`. A `finding` whose `id` is already known is an update. Shape: `Finding` in `monitorClient.ts`.

#### `prediction` — Predicted future issue

```json
{
  "type": "prediction",
  "id": "p-abc123",
  "category": "resource_pressure",
  "title": "Node memory pressure predicted",
  "resources": [{"kind": "Node", "name": "worker-03"}],
  "detail": "Node memory predicted to exceed 90% within 2 hours",
  "confidence": 0.87,
  "eta": "2h",
  "recommendedAction": "Add a worker node or reduce requests",
  "timestamp": 1711540800
}
```

#### `action_report` — Result of an autonomous or approved action

```json
{
  "type": "action_report",
  "id": "a-abc123",
  "findingId": "f-abc123",
  "tool": "restart_deployment",
  "input": {"namespace": "production", "name": "api-server"},
  "status": "completed",
  "beforeState": "replicas=3, ready=1",
  "afterState": "replicas=3, ready=3",
  "reasoning": "Pod was crash-looping; restart cleared the bad in-memory state",
  "durationMs": 842,
  "confidence": 0.8,
  "rollbackAvailable": true,
  "timestamp": 1711540800
}
```

`status`: `proposed` | `executing` | `completed` | `failed` | `rolled_back` | `expired` (nobody answered in time; the fix never ran). An approval made over REST (`POST /fix-history/{id}/approve`) is also announced as an `action_report`, so every open UI clears it from its pending list.

`action_report` may include optional verification fields once post-fix verification completes:
- `verificationStatus`: `"pending"` | `"verified"` | `"still_failing"` | `"improved"` | `"unverifiable"` | `"verified_then_recurred"`
- `verificationEvidence`: `string`
- `verificationTimestamp`: `number`

#### `investigation_report` — Proactive root-cause analysis for critical findings

```json
{
  "type": "investigation_report",
  "id": "i-abc123",
  "findingId": "f-abc123",
  "category": "crashloop",
  "status": "completed",
  "summary": "Crashloop due to missing ConfigMap key",
  "suspectedCause": "ConfigMap key removed in recent rollout",
  "recommendedFix": "Restore key and restart deployment",
  "confidence": 0.82,
  "evidence": ["Pod logs show KeyError on startup"],
  "evidenceDetail": [
    {"observation": "Pod logs show KeyError on startup", "kind": "log", "source": "get_pod_logs", "stance": "supports", "confidence": 0.9, "call_ref": "c2", "call_input": "namespace=shop, pod_name=api-7f"},
    {"observation": "Restarts began before the rollout", "kind": "event", "source": "get_events", "stance": "contradicts", "confidence": 0.6, "call_ref": "c1", "call_input": "namespace=shop"}
  ],
  "alternativesConsidered": ["Image pull failure ruled out"],
  "planId": "crashloop-resolution-v1",
  "timestamp": 1711540800
}
```

`InvestigationCard` renders `evidenceDetail` with each item's stance (supports / contradicts / context) and source, falling back to the prose `evidence` list. The source is the tool call the item cites, shown with its arguments (`get_pod_logs(namespace=shop, pod_name=api-7f)`, `call_ref` as the tooltip); an item whose cited call failed or never ran has no `source` and shows its `unverified_source` as not read. A `confidence` of 0 means nothing supported the cause and is shown, not hidden. The UI ignores `planId`. `src/kubeview/__fixtures__/agent-contract/investigation.json` holds the exact payload pulse-agent generates.

#### `verification_report` — Next-scan validation after a fix action

```json
{
  "type": "verification_report",
  "id": "v-abc123",
  "actionId": "a-abc123",
  "findingId": "f-abc123",
  "status": "verified",
  "evidence": "No active crashloop findings; current workload generation converged and all required containers are ready",
  "timestamp": 1711540800
}
```

Verification reports also support `still_failing`, `improved`, `unverifiable`, and `verified_then_recurred`. Absence of a finding alone does not establish recovery. A recurrence report retains the original `actionId` and carries the new `findingId`; the UI must downgrade the earlier verdict rather than present continued success.

#### `findings_snapshot` — Active findings reconciliation

Sent after each scan cycle. Contains the IDs of all currently active findings. The UI removes any locally-held findings whose IDs are not in `activeIds`, preventing stale entries from accumulating after issues are resolved.

```json
{
  "type": "findings_snapshot",
  "activeIds": ["f-abc123", "f-def456"],
  "timestamp": 1711540800
}
```

| Field | Type | Description |
|-------|------|-------------|
| `activeIds` | `string[]` | IDs of all findings that are still active |
| `timestamp` | `number` | Unix timestamp of the snapshot |

#### `monitor_status` — Scan cycle status update

```json
{
  "type": "monitor_status",
  "activeWatches": ["crashloop", "pending", "workloads", "nodes", "cert_expiry", "alerts", "oom", "image_pull", "operators", "daemonsets", "hpa"],
  "lastScan": 1711540800,
  "findingsCount": 3,
  "nextScan": 1711540860
}
```

#### `inbox_item_created` / `inbox_item_updated` / `inbox_item_claimed` / `inbox_item_resolved` — Ops Inbox changes

Relayed by the agent so the inbox updates live; the store refreshes the inbox on each.

```json
{"type": "inbox_item_created", "id": "inb-1a2b3c", "title": "Pod api crashlooping", "severity": "critical", "item_type": "finding", "timestamp": 1711540800000}
{"type": "inbox_item_claimed", "id": "inb-1a2b3c", "claimed_by": "alice", "claimed_at": 1711540802, "timestamp": 1711540802000}
```

#### `skill_activity` — The skill a monitor investigation is running

Sent as each plan phase starts (`status: "running"`), and with an empty `skill_name` and `status: "idle"` when the plan finishes.

```json
{"type": "skill_activity", "skill_name": "sre", "status": "running", "timestamp": 1711540800000}
```

`resolution`, `scan_report` and `investigation_progress` are also sent; see the agent API contract and the `MonitorEvent` union in `monitorClient.ts`.

#### `fix_history` — Response to `get_fix_history`

```json
{
  "type": "fix_history",
  "items": [],
  "total": 0,
  "page": 1,
  "pageSize": 20
}
```

#### `error` — Rate limit or other errors

```json
{
  "type": "error",
  "message": "Rate limited. Max 10 messages per minute."
}
```

---

## Routing (`/ws/agent` internals)

`/ws/agent` is the only chat endpoint (see note above — `/ws/sre`/`/ws/security` were removed). Each incoming `message` is classified by the ORCA skill selector and routed internally to one of 7 skills (sre, security, view_designer, capacity_planner, plan_builder, postmortem, slo_management) with that skill's own system prompt and tool set. This routing is entirely server-side and transparent to the message/event schema documented above — the UI does not need to know which skill handled a given turn.

---

## Component Specs

Structured UI components returned by agent tools via the `component` event. The UI renders these inline in the chat.

`GET /components` returns the current registry with schemas. The table below summarizes integration shapes; use that response and the backend component registry for authoritative fields rather than assuming a fixed component count.

| `kind` | Description | Key Fields |
|--------|-------------|------------|
| `data_table` | Sortable table | `columns[]`, `rows[]` |
| `info_card_grid` | Metric cards | `cards[]{label, value, sub?}` |
| `badge_list` | Colored badges | `badges[]{text, variant}` |
| `status_list` | Health status items | `items[]{name, status, detail?}` |
| `key_value` | Key-value pairs | `pairs[]{key, value}` |
| `chart` | Time-series chart | `series[]{label, data[][], color?}` |
| `tabs` | Tabbed content | `tabs[]{label, content: ComponentSpec}` |
| `grid` | Grid layout | `columns`, `items: ComponentSpec[]` |
| `section` | Titled section | `title`, `content: ComponentSpec` |
| `relationship_tree` | Resource ownership tree | `nodes[]`, `rootId` |
| `log_viewer` | Searchable log lines | `lines[]{message, level?, timestamp?}` |
| `yaml_viewer` | Read-only YAML display | `content`, `language?` |
| `metric_card` | Single KPI with optional sparkline | `title`, `value`, `query?`, `thresholds?` |
| `node_map` | Cluster node health map | `nodes[]`, `pods?` |
| `bar_list` | Ranked horizontal bars | `items[]{label, value}` |
| `progress_list` | Utilization progress bars | `items[]{label, value, max}` |
| `stat_card` | Single big stat with trend | `title`, `value`, `trend?` |
| `timeline` | Correlated event lanes | `lanes[]`, `correlations?` |
| `resource_counts` | Clickable namespace resource summary | `items[]{resource, count, gvr?}` |
| `topology` | Dependency graph visualization | `nodes[]`, `edges[]`, `perspective` |
| `action_button` | Executes a tool from a component | `label`, `tool`, `input` |
| `confidence_badge` | Confidence score indicator | `score`, `label?` |
| `resolution_tracker` | Fix verification progress | `status`, `steps[]` |
| `blast_radius` | Impact-scope visualization | `resources[]`, `severity` |
| `status_pipeline` | Multi-stage status indicator | `stages[]{label, status}` |

### Badge Variants

`success` | `warning` | `error` | `info` | `default`

### Status Values

`healthy` | `warning` | `error` | `pending` | `unknown`

---

## Constraints

| Constraint | Value | Enforced By |
|------------|-------|-------------|
| Max message size | 1 MB | Agent |
| Rate limit | 10 messages/minute per connection | Agent |
| Confirmation timeout | 120 seconds | Agent |
| Pending confirmation TTL | 5 minutes | Agent |
| Context field validation | `^[a-zA-Z0-9\-._/: ]{0,253}$` | Agent |
| Chat reconnect intent | five retries with linear delay + jitter; explicit disconnect cancels retries | UI |
| Monitor reconnect | indefinite exponential backoff; hidden-tab delay | UI |

---

## Version Compatibility

The UI sends a `GET /version` request before connecting. If the agent's `protocol` field is outside the UI's `SUPPORTED_PROTOCOLS` (`1`, `2`), the UI shows a warning but still connects (graceful degradation).

### Protocol Version History

| Version | Changes | UI Version | Agent Version |
|---------|---------|------------|---------------|
| `2` | `/ws/monitor` for autonomous scanning, `/ws/agent` for auto-routing orchestration, `subscribe_monitor` / `trigger_scan` / `action_response` / `get_fix_history` client messages, `finding` / `prediction` / `action_report` / `investigation_report` / `verification_report` / `findings_snapshot` / `monitor_status` server events, fix history / predictions / memory / context REST endpoints, monitor pause/resume, nonce-based confirmation replay prevention | v5.12.0+ | v1.4.0+ |
| `1` | Initial protocol: text/thinking streaming, tool use, components, confirmations | v5.0.0+ | v1.0.0+ |

### Historical Release Compatibility Matrix

These entries record older releases; they are not current compatibility guarantees. Check `/version`, capabilities, and end-to-end contract tests for the revisions being deployed.

> Starting with the org move to PulseSRE and the rename to `pulse-ui`, the UI's version numbering was reset from the `v6.x` line to a fresh `v2.x` line. Both repos now share the same version number for each release.

| UI Version | Agent Version | Protocol | Status |
|------------|--------------|----------|--------|
| v2.7.1 | v2.7.1 | 2 | Historical |
| v6.2.0 | v2.3.0 | 2 | Compatible (pre versioning reset) |
| v6.1.0 | v2.2.0 | 2 | Compatible |
| v6.0.0 | v2.0.0 | 2 | Compatible |
| v5.21.0 | v1.16.0 | 2 | Compatible |
| v5.13.0 | v1.5.0 | 2 | Compatible |
| v5.12.0 | v1.4.0 | 2 | Compatible |
| v5.11.0 | v1.3.0 | 1 | Compatible |
| v5.10.0 | v1.3.0 | 1 | Compatible |
| v5.8.0 | v1.2.0 | 1 | Compatible |
| v5.0.0-v5.7.0 | v1.0.0-v1.1.0 | 1 | Compatible |

> Both repos should tag releases together when protocol changes occur. A shared protocol number alone does not guarantee endpoint, capability, or semantic compatibility; validate the pair being deployed.

## Additional current surfaces

REST helpers also cover inbox/episode lifecycle, topology/blast radius, analytics, plans, custom view persistence/sharing, skill governance, MCP connections, memory, and SLOs. See their modules under `src/kubeview/engine/` and the backend route inventory rather than assuming the overview table above is exhaustive. Monitor events include resolution, scan reports, investigation progress, inbox lifecycle and skill activity; chat includes feedback acknowledgements, view updates, session expiry, multi-skill events, and `view_validation_warning` (`{errors[], warnings?, deduped_count?}`, shown as a warning toast). The monitor client also sends `set_disabled_scanners`. Canonical discriminated unions are in the two client modules.

Action status can include `expired`; verification can include `pending` and `verified_then_recurred`. Do not render an expired proposal as executed or a recurred fix as lasting success. REST rollback and approve helpers parse backend refusal messages, including conditions no longer applicable.


### Installation readiness diagnostic

`GET /api/agent/readiness` proxies the authenticated agent `/readiness` endpoint. The onboarding/readiness page presents its read-only installation observations separately from the existing cluster checklist. HTTP 401/403, unavailable endpoints and malformed/incomplete reports establish no readiness; the panel shows an actionable error and a re-check button.

The response has `status` (`healthy`, `degraded`, `unknown`), `checked_at` (UTC ISO timestamp), `scope`, `checks`, and `limitations`. Each check has `id`, `status` (`healthy`, `unhealthy`, `unknown`), `message`, `remediation` (possibly empty), and `source`. Required IDs are `provider_configuration`, `provider_connectivity`, `database`, `kubernetes_pods`, `kubernetes_deployments`, `kubernetes_nodes`, `kubernetes_events`, `kubernetes_logs`, and `monitor`. Overall degraded means at least one unhealthy check; otherwise any unknown check makes overall status unknown.

The agent caches observations for 60 seconds, retaining the original timestamp. Provider connectivity is currently unknown because this diagnostic sends no model request. Kubernetes checks use installation credentials and do not establish a browser user's authority. List/permission probes, database health and a running monitor do not establish full scanner, inference, schema or incident-recovery readiness. A failed refresh labels retained data as a previous report.

### RBAC change history

`GET /api/agent/rbac/changes` (agent `GET /rbac/changes`, pulse-agent#235; needs the forwarded user token) returns the agent's observed history of Roles, ClusterRoles, RoleBindings, ClusterRoleBindings, SecurityContextConstraints and admission webhook configurations: `{"history": {"since", "last_observed_at", "last_error", "kinds", "unwatched": [{"kind", "reason"}], "retention_days", "source": "observed"}, "changes": [{"id", "kind", "namespace", "name", "change": "created|updated|deleted", "observed_at", "manager", "operation", "manager_time", "actor": {"name", "source", "at", "ledger_id", "reason"} | null, "previous_id", "before", "after"}], "ledger": […], "hidden", "system_hidden"}`. Identity › Access review shows it with a diff and "Restore previous". The query key is `['rbac-history', clusterId, includeSystem]`, and it is only asked on the local cluster (the agent's). A 404 means an agent without the history: the page labels the creation-time list it falls back to. Any other failure is an error, never "no changes".

Restore is a Kubernetes write as the user (PUT with the live `resourceVersion`, or POST when the object is gone; `dryRun=All` first). Afterwards the UI posts `POST /api/agent/rbac/ledger` with `{"verb", "kind", "namespace", "name", "resource_version", "reason", "before", "after"}` (`resource_version` from the write's response; for a delete, the version deleted). The agent checks the caller may make that write and takes the actor from the caller's token; a change is credited to the entry only when its resourceVersion matches (`actor.verified` false when the agent could only use the login proxy's user). A 404 or failure there is reported in the row, and the restore itself is not undone.

### Readiness gate waivers

`GET /api/agent/readiness/waivers` lists the active waivers the agent keeps for the cluster Pulse is deployed on (`{"waivers": [{"gate_id", "reason", "waived_by", "created_at", "expires_at"}]}`, ISO 8601 times, expired waivers omitted). `PUT /api/agent/readiness/waivers/{gate_id}` with `{"reason", "expires_at"}` waives a gate; `DELETE` lifts it (`{"deleted": true|false}`, never 404). Writes require Pulse administrator access if configured (agent `require_admin`, as for fix approval: a signed-in user, restricted to `PULSE_AGENT_ADMIN_USERS` when that is set); the agent records its authenticated user as `waived_by` and the UI sends no author. The query key is `['readiness-waivers', LOCAL_CLUSTER_ID]`.

The readiness page uses these endpoints when the list answers 200. A 404 on the list means an agent without waiver support: waivers are then kept in this browser per cluster (`openshiftpulse-onboarding`), and the page and the waiver dialog say so. A 403 on a write tells the user an administrator must waive or remove it and keeps the dialog open; any other failure is shown and nothing is stored in the browser instead. A failed list is shown with Retry and waivers are not counted meanwhile. A waiver on a gate that now passes is not counted but is shown on the card ("no longer needed") with Remove waiver, since it would apply again if the gate failed. When the list loads, browser copies of waivers the cluster already has are removed, so a waiver lifted later is never re-offered from a stale browser. When the agent has the endpoint and this browser holds waivers for gates the cluster has none for, the page offers "Save these N browser-only waivers to the cluster" and does nothing until asked; saved ones are removed from the browser, and the original author and date are kept in the reason.
