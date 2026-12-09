/**
 * Alertmanager routing, read from the running configuration
 * (`/api/v2/status` → config.original): the route tree, the receivers with
 * their credentials masked, and which receiver(s) an alert with given labels
 * reaches — using Alertmanager's own rules (children in order; the first
 * matching child takes the alert unless it sets `continue`; a node whose
 * children all miss keeps it).
 *
 * Alertmanager already prints secret fields as <secret>; this masks again
 * anyway: URLs are reduced to scheme and host, and any key that looks like a
 * credential is hidden. Nothing here is written back.
 */
import { load } from 'js-yaml';

export type MatchOp = '=' | '!=' | '=~' | '!~';
export interface Matcher { name: string; op: MatchOp; value: string }

export interface RouteNode {
  receiver: string;
  matchers: Matcher[];
  continue: boolean;
  groupBy: string[];
  timing: { groupWait?: string; groupInterval?: string; repeatInterval?: string };
  muteTimeIntervals: string[];
  activeTimeIntervals: string[];
  routes: RouteNode[];
  /** Index path from the root, e.g. [1, 0]. */
  path: number[];
}

export interface Integration { type: string; target: string; sendResolved?: boolean }
export interface Receiver { name: string; integrations: Integration[] }

export interface RoutingConfig { route: RouteNode; receivers: Receiver[]; inhibitRules: number }

/** `severity=~"critical|warning"` and friends, as Alertmanager parses them. */
export function parseMatcher(s: string): Matcher | null {
  const m = s.trim().match(/^\{?\s*([A-Za-z_][A-Za-z0-9_]*|"[^"]+")\s*(=~|!~|!=|=)\s*(.*?)\s*\}?$/);
  if (!m) return null;
  let value = m[3];
  if (/^".*"$/.test(value)) value = value.slice(1, -1).replace(/\\"/g, '"');
  return { name: m[1].replace(/^"|"$/g, ''), op: m[2] as MatchOp, value };
}

type Raw = Record<string, unknown>;
const arr = <T>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
const s = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function node(raw: Raw, parentReceiver: string, path: number[]): RouteNode {
  const receiver = s(raw.receiver) ?? parentReceiver;
  const matchers: Matcher[] = [
    ...Object.entries((raw.match ?? {}) as Record<string, string>).map(([name, value]) => ({ name, op: '=' as MatchOp, value: String(value) })),
    ...Object.entries((raw.match_re ?? {}) as Record<string, string>).map(([name, value]) => ({ name, op: '=~' as MatchOp, value: String(value) })),
    ...arr<string>(raw.matchers).map(parseMatcher).filter((m): m is Matcher => !!m),
  ];
  return {
    receiver,
    matchers,
    continue: raw.continue === true,
    groupBy: arr<string>(raw.group_by),
    timing: { groupWait: s(raw.group_wait), groupInterval: s(raw.group_interval), repeatInterval: s(raw.repeat_interval) },
    muteTimeIntervals: arr<string>(raw.mute_time_intervals),
    activeTimeIntervals: arr<string>(raw.active_time_intervals),
    routes: arr<Raw>(raw.routes).map((r, i) => node(r, receiver, [...path, i])),
    path,
  };
}

const CRED_KEY = /(password|passwd|token|secret|api_?key|routing_key|service_key|auth|credentials?|bearer)/i;
const URL_KEY = /(url|webhook)$/i;

/** A URL reduced to scheme and host; anything else unchanged. */
export function maskUrl(v: string): string {
  if (v === '<secret>') return '<secret>';
  try {
    const u = new URL(v);
    return `${u.protocol}//${u.host}/…`;
  } catch {
    return '<hidden>';
  }
}

function target(type: string, cfg: Raw): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(cfg)) {
    if (typeof v !== 'string' || CRED_KEY.test(k)) continue;
    if (URL_KEY.test(k)) parts.push(maskUrl(v));
    else if (['channel', 'to', 'room_id', 'chat_id', 'responders'].includes(k)) parts.push(`${k} ${v}`);
  }
  return parts.join(' · ') || type;
}

function receivers(raw: unknown): Receiver[] {
  return arr<Raw>(raw).map((r) => ({
    name: s(r.name) ?? '(unnamed)',
    integrations: Object.entries(r).filter(([k]) => k.endsWith('_configs')).flatMap(([k, v]) => {
      const type = k.replace(/_configs$/, '');
      return arr<Raw>(v).map((cfg) => ({ type, target: target(type, cfg), ...(typeof cfg.send_resolved === 'boolean' ? { sendResolved: cfg.send_resolved } : {}) }));
    }),
  }));
}

export function parseRoutingConfig(original: string): RoutingConfig {
  const doc = load(original) as Raw | null;
  if (!doc || typeof doc !== 'object' || !doc.route) throw new Error('The Alertmanager configuration has no route');
  const route = node(doc.route as Raw, s((doc.route as Raw).receiver) ?? '', []);
  return { route, receivers: receivers(doc.receivers), inhibitRules: arr(doc.inhibit_rules).length };
}

function anchored(re: string): RegExp | null {
  try {
    return new RegExp(`^(?:${re})$`);
  } catch {
    return null;
  }
}

export function matches(m: Matcher, labels: Record<string, string>): boolean {
  const v = labels[m.name] ?? '';
  if (m.op === '=') return v === m.value;
  if (m.op === '!=') return v !== m.value;
  const re = anchored(m.value);
  if (!re) return false;
  return m.op === '=~' ? re.test(v) : !re.test(v);
}

/** The routes an alert with these labels ends at, in the order Alertmanager notifies them. */
export function routeAlert(root: RouteNode, labels: Record<string, string>): RouteNode[] {
  const walk = (n: RouteNode): RouteNode[] => {
    const out: RouteNode[] = [];
    for (const c of n.routes) {
      if (!c.matchers.every((m) => matches(m, labels))) continue;
      out.push(...walk(c));
      if (!c.continue) break;
    }
    return out.length ? out : [n];
  };
  return walk(root);
}

/** `alertname=Foo, severity=critical` or one per line. */
export function parseLabels(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of text.split(/[,\n]/)) {
    const m = part.trim().match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*"?([^"]*)"?$/);
    if (m) out[m[1]] = m[2];
  }
  return out;
}
