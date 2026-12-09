import type { UpgradeModel } from './upgradeGraph';
/**
 * Agent Component Specs — structured UI components returned by agent tools.
 *
 * Tools emit these as JSON over the WebSocket `component` event.
 * The frontend renders them inline in the chat using existing primitives.
 */

export type ComponentSpec =
  | DataTableSpec
  | InfoCardGridSpec
  | BadgeListSpec
  | StatusListSpec
  | KeyValueSpec
  | ChartSpec
  | TabsSpec
  | GridSpec
  | SectionSpec
  | RelationshipTreeSpec
  | LogViewerSpec
  | YamlViewerSpec
  | MetricCardSpec
  | NodeMapSpec
  | BarListSpec
  | ProgressListSpec
  | StatCardSpec
  | TimelineSpec
  | ResourceCountsSpec
  | TopologySpec
  | ActionButtonSpec
  | ConfidenceBadgeSpec
  | ResolutionTrackerSpec
  | BlastRadiusSpec
  | StatusPipelineSpec
  | UpgradeGraphSpec
  | RolloutHistorySpec
  | FormPrefillSpec;

/** OpenShift update graph — produced by the agent's get_cluster_updates tool. */
export interface UpgradeGraphSpec extends UpgradeModel {
  kind: 'upgrade_graph';
  title?: string;
}

/** A console form prepared with values — produced by prepare_deploy_form. Opening it never submits. */
export interface FormPrefillSpec {
  kind: 'form_prefill';
  form: string;
  title?: string;
  summary?: string;
  values: Record<string, unknown>;
}

/** Revision timeline of a workload — produced by get_rollout_history. */
export interface RolloutHistorySpec {
  kind: 'rollout_history';
  title?: string;
  workload: { kind: 'Deployment' | 'StatefulSet' | 'DaemonSet'; namespace: string; name: string; gvr?: string };
  revisions: Array<{
    revision: number;
    name: string;
    createdAt?: string | null;
    images: string[];
    changeCause?: string;
    replicas?: { ready: number; desired: number } | null;
    current: boolean;
    source?: 'replicaset' | 'controllerrevision' | 'argocd';
  }>;
  inFlight?: { strategy?: string; updated: number; ready: number; available: number; desired: number; conditions?: Array<{ type: string; status: string; reason?: string; message?: string }> };
  /** Entries are strings or objects (title/name/alertname, severity, link/href/url); see engine/rolloutCorrelations. */
  correlations?: Array<{ revision: number; alertsOrFindings: Array<string | Record<string, unknown>> }>;
}

export interface RelationshipTreeSpec {
  kind: 'relationship_tree';
  title?: string;
  description?: string;
  nodes: Array<{
    id: string;
    label: string;        // e.g. "Deployment/nginx"
    kind: string;         // e.g. "Deployment"
    name: string;         // e.g. "nginx"
    namespace?: string;
    status?: 'healthy' | 'warning' | 'error' | 'pending' | 'unknown';
    gvr?: string;         // for clickable links
    children?: string[];  // IDs of child nodes
    detail?: string;      // extra info
  }>;
  rootId: string;         // which node is the root
}

/** K8s API datasource — provides base rows via LIST + WATCH (real-time) */
export interface K8sDatasource {
  type: 'k8s';
  id: string;
  label: string;
  resource: string;
  namespace?: string;
  group?: string;
  version?: string;
  labelSelector?: string;
  fieldSelector?: string;
}

/** Prometheus datasource — enriches rows with a metric column (polled) */
export interface PromQLDatasource {
  type: 'promql';
  id: string;
  label: string;
  query: string;
  columnId: string;
  columnHeader: string;
  unit?: string;
  joinLabel: string;
  joinColumn: string;
}

/** Log datasource — enriches rows with a log-count column (polled) */
export interface LogDatasource {
  type: 'logs';
  id: string;
  label: string;
  namespace: string;
  labelSelector?: string;
  pattern?: string;
  columnId: string;
  columnHeader: string;
  tailLines?: number;
}

export type TableDatasource = K8sDatasource | PromQLDatasource | LogDatasource;

export interface DataTableSpec {
  kind: 'data_table';
  title?: string;
  description?: string;
  columns: Array<{ id: string; header: string; width?: string; type?: string }>;
  rows: Array<Record<string, string | number | boolean>>;
  query?: string;
  timeRange?: string;
  /** K8s resource type for auto-linking (e.g. 'pods', 'deployments', 'nodes') */
  resourceType?: string;
  /** API group~version~resource for detail links (e.g. 'v1~pods', 'apps~v1~deployments') */
  gvr?: string;
  /** Multi-datasource definition for live table with K8s watch + enrichment */
  datasources?: TableDatasource[];
  /** Column ID for row deduplication across K8s datasources (default: uid) */
  deduplicateBy?: string;
}

export interface InfoCardGridSpec {
  kind: 'info_card_grid';
  title?: string;
  description?: string;
  cards: Array<{ label: string; value: string; sub?: string }>;
}

export interface BadgeListSpec {
  kind: 'badge_list';
  badges: Array<{ text: string; variant: 'success' | 'warning' | 'error' | 'info' | 'default' }>;
}

export interface StatusListSpec {
  kind: 'status_list';
  title?: string;
  items: Array<{
    name: string;
    status: 'healthy' | 'warning' | 'error' | 'pending' | 'unknown';
    detail?: string;
  }>;
}

export interface KeyValueSpec {
  kind: 'key_value';
  title?: string;
  /**
   * Either an ordered list of pairs, or a plain `{ key: value }` map.
   *
   * The map form is accepted because agent-authored specs have been
   * observed producing it in practice — it is the obvious JSON shape for
   * "key/value pairs". A saved view containing one used to take the whole widget down
   * with `spec.pairs.map is not a function`, surfacing only as
   * "<title> failed to render". Normalise with {@link normalizeKeyValuePairs}
   * instead of indexing either form directly.
   */
  pairs: Array<{ key: string; value: string }> | Record<string, unknown>;
}

/**
 * Coerce either accepted `pairs` shape into the ordered list renderers use.
 *
 * Object key order is insertion order for string keys, so a map round-trips
 * through JSON in the order its author wrote it — which is the order a reader
 * expects for something like "Leader / Leader changes / DB size".
 */
export function normalizeKeyValuePairs(
  pairs: KeyValueSpec['pairs'] | undefined,
): Array<{ key: string; value: string }> {
  if (!pairs) return [];
  if (Array.isArray(pairs)) {
    return pairs
      .filter((p): p is { key: string; value: string } => !!p && typeof p === 'object')
      .map((p) => ({
        key: String(p.key ?? ''),
        value: displayValue(p.value),
      }));
  }
  if (typeof pairs !== 'object') return [];
  return Object.entries(pairs).map(([key, value]) => ({
    key,
    value: displayValue(value),
  }));
}

/** A missing value renders as empty, not as the literal `""` or `null`. */
function displayValue(v: unknown): string {
  return v == null ? '' : typeof v === 'string' ? v : JSON.stringify(v);
}

export interface ChartSpec {
  kind: 'chart';
  chartType?: 'line' | 'bar' | 'area' | 'pie' | 'donut' | 'stacked_bar' | 'stacked_area' | 'scatter' | 'radar' | 'treemap';
  title?: string;
  description?: string;
  series: Array<{
    label: string;
    data: Array<[number, number]>; // [timestamp, value]
    color?: string;
  }>;
  yAxisLabel?: string;
  xAxisLabel?: string;
  height?: number;
  query?: string;      // stored PromQL for live refresh + editing
  timeRange?: string;  // stored for refresh (older specs said time_range; normalized on read)
  /** Seconds between re-queries; overrides the view's refresh. */
  refreshInterval?: number;
  /** Sliding window that streams: short range (default 15m), fast refresh (default 10s). */
  live?: boolean;
  /** Query step in seconds. */
  step?: number;
  /** Events marked on the time axis. */
  annotations?: ChartAnnotation[];
  /** Warning/critical threshold lines on the chart */
  thresholds?: { warning?: number; critical?: number };
}

export interface ChartAnnotation {
  /** Epoch ms, epoch seconds or an ISO timestamp. */
  timestamp: number | string;
  label: string;
  kind?: 'rollout' | 'alert' | 'config';
}

export interface TabsSpec {
  kind: 'tabs';
  tabs: Array<{
    label: string;
    icon?: string;
    components: ComponentSpec[];
  }>;
}

export interface GridSpec {
  kind: 'grid';
  title?: string;
  description?: string;
  columns?: number; // default 2
  items: ComponentSpec[];
}

export interface SectionSpec {
  kind: 'section';
  title: string;
  description?: string;
  collapsible?: boolean;
  defaultOpen?: boolean;
  components: ComponentSpec[];
}

export interface LogViewerSpec {
  kind: 'log_viewer';
  title?: string;
  description?: string;
  lines: Array<{
    timestamp?: string;
    level?: 'info' | 'warn' | 'error' | 'debug';
    message: string;
    source?: string;
  }>;
  /** Pod/container name for context */
  source?: string;
}

export interface YamlViewerSpec {
  kind: 'yaml_viewer';
  title?: string;
  description?: string;
  content: string;
  language?: 'yaml' | 'json';
}

export interface MetricCardSpec {
  kind: 'metric_card';
  title: string;
  value: string;
  unit?: string;
  trend?: 'up' | 'down' | 'stable';
  trendValue?: string;
  status?: 'healthy' | 'warning' | 'error';
  description?: string;
  /** Optional PromQL query — renders a live sparkline chart when provided */
  query?: string;
  /** Sparkline color (default: auto from status) */
  color?: string;
  /** Threshold values for sparkline color changes */
  thresholds?: { warning: number; critical: number };
  /** Optional link — makes the card clickable, navigates to this path */
  link?: string;
}

export interface NodeMapSpec {
  kind: 'node_map';
  title?: string;
  description?: string;
  nodes: Array<{
    name: string;
    status: 'ready' | 'not-ready' | 'pressure' | 'cordoned';
    roles: string[];
    cpuPct?: number;
    memPct?: number;
    podCount: number;
    podCap: number;
    age?: string;
    instanceType?: string;
    conditions?: string[];
  }>;
  pods?: Record<string, Array<{
    name: string;
    namespace: string;
    status: string;
    restarts: number;
  }>>;
  maxVisible?: number;
}

export interface BarListSpec {
  kind: 'bar_list';
  title?: string;
  description?: string;
  items: Array<{
    label: string;
    value: number;
    color?: string;
    badge?: string;
    badgeVariant?: 'error' | 'warning' | 'info';
    href?: string;
    gvr?: string;
  }>;
  maxItems?: number;
  valueLabel?: string;
}

export interface ProgressListSpec {
  kind: 'progress_list';
  title?: string;
  description?: string;
  items: Array<{
    label: string;
    value: number;
    max: number;
    unit?: string;
    detail?: string;
  }>;
  thresholds?: { warning: number; critical: number };
}

export interface StatCardSpec {
  kind: 'stat_card';
  title: string;
  /** Initial/static value; a live query result replaces it. */
  value?: string;
  /** PromQL instant query that keeps the value live. */
  query?: string;
  /** Seconds between re-queries (default 60). */
  refreshInterval?: number;
  unit?: string;
  trend?: 'up' | 'down' | 'stable';
  trendValue?: string;
  trendGood?: 'up' | 'down';
  description?: string;
  status?: 'healthy' | 'warning' | 'error';
}

export interface TimelineSpec {
  kind: 'timeline';
  title?: string;
  description?: string;
  lanes: Array<{
    label: string;
    category: 'alert' | 'event' | 'rollout' | 'config';
    events: Array<{
      timestamp: number;
      endTimestamp?: number;
      label: string;
      severity: 'critical' | 'warning' | 'info' | 'normal';
      detail?: string;
    }>;
  }>;
  correlations?: Array<{
    from: number;
    to: number;
    label: string;
  }>;
  timeRange?: { start: number; end: number };
}

export type ViewType = 'custom' | 'incident' | 'plan' | 'assessment';
export type TriggerSource = 'user' | 'monitor' | 'agent';
export type ViewVisibility = 'private' | 'team';

export interface ViewSpec {
  id: string;
  title: string;
  icon?: string;
  description?: string;
  layout: ComponentSpec[];
  positions?: Record<number, { x: number; y: number; w: number; h: number }>;
  generatedAt: number;
  owner?: string;
  templateId?: string;
  view_type?: ViewType;
  status?: string;
  trigger_source?: TriggerSource;
  finding_id?: string;
  claimed_by?: string;
  claimed_at?: string;
  visibility?: ViewVisibility;
}

/** Max rows persisted to localStorage to prevent bloat */
export const MAX_PERSISTED_ROWS = 50;

/** Truncate a component spec for persistence */
export function truncateForPersistence(spec: ComponentSpec): ComponentSpec {
  if (spec.kind === 'data_table' && (spec.rows || []).length > MAX_PERSISTED_ROWS) {
    return { ...spec, rows: spec.rows.slice(0, MAX_PERSISTED_ROWS) };
  }
  if (spec.kind === 'log_viewer' && (spec.lines || []).length > MAX_PERSISTED_ROWS) {
    return { ...spec, lines: spec.lines.slice(-MAX_PERSISTED_ROWS) };
  }
  if (spec.kind === 'resolution_tracker' && (spec.steps || []).length > MAX_PERSISTED_ROWS) {
    return { ...spec, steps: spec.steps.slice(-MAX_PERSISTED_ROWS) };
  }
  if (spec.kind === 'tabs') {
    return {
      ...spec,
      tabs: (spec.tabs || []).map((tab) => ({
        ...tab,
        components: (tab.components || []).map(truncateForPersistence),
      })),
    };
  }
  if (spec.kind === 'grid') {
    return { ...spec, items: (spec.items || []).map(truncateForPersistence) };
  }
  if (spec.kind === 'section') {
    return { ...spec, components: (spec.components || []).map(truncateForPersistence) };
  }
  return spec;
}

export type LayoutHint = 'top-down' | 'left-to-right' | 'grouped';

export interface NodeMetrics {
  cpu_usage: string;
  cpu_capacity: string;
  cpu_percent: number;
  memory_usage: string;
  memory_capacity: string;
  memory_percent: number;
}

export interface TopologySpec {
  kind: 'topology';
  title?: string;
  description?: string;
  layout_hint?: LayoutHint;
  include_metrics?: boolean;
  group_by?: string;
  nodes: Array<{
    id: string;
    kind: string;
    name: string;
    namespace: string;
    status?: 'healthy' | 'warning' | 'error';
    risk?: number;
    riskLevel?: 'critical' | 'high' | 'medium' | 'low';
    recentlyChanged?: boolean;
    group?: string;
    metrics?: NodeMetrics;
  }>;
  edges: Array<{
    source: string;
    target: string;
    relationship: string;
  }>;
}

export interface ActionButtonSpec {
  kind: 'action_button';
  label: string;
  action: string;
  action_input: Record<string, unknown>;
  style?: 'primary' | 'danger' | 'ghost';
  confirm_text?: string;
  _is_write?: boolean;
}

export interface ConfidenceBadgeSpec {
  kind: 'confidence_badge';
  score: number;
  label?: string;
  title?: string;
}

export interface ResolutionStep {
  title: string;
  status: 'done' | 'running' | 'pending';
  detail: string;
  output?: string | null;
  timestamp?: string | null;
}

export interface ResolutionTrackerSpec {
  kind: 'resolution_tracker';
  title?: string;
  steps: ResolutionStep[];
}

export interface BlastItem {
  kind_abbrev: string;
  name: string;
  relationship: string;
  status: 'degraded' | 'healthy' | 'retrying' | 'paused';
  status_detail: string;
}

export interface BlastRadiusSpec {
  kind: 'blast_radius';
  title?: string;
  items: BlastItem[];
  perspective?: 'physical' | 'logical' | 'network' | 'multi_tenant' | 'helm';
}

export interface StatusPipelineSpec {
  kind: 'status_pipeline';
  steps: string[];
  current: number;
}

export interface ResourceCountsSpec {
  kind: 'resource_counts';
  title?: string;
  namespace?: string;
  items: Array<{
    resource: string;
    count: number;
    gvr?: string;
    status?: 'healthy' | 'warning' | 'error';
  }>;
}
