/**
 * Canonical registry of all navigable views.
 * CommandPalette, ResourceBrowser, WelcomeView, and TabBar all derive from this.
 */

import { AI_ACCENT } from '../components/agent/aiTokens';

export interface NavItem {
  id: string;
  label: string;
  icon: string;
  path: string;
  group: 'cluster' | 'operations' | 'administration' | 'agent';
  subtitle?: string;
  keywords?: string[];
  color?: string;
}

const GROUP_LABELS: Record<NavItem['group'], string> = {
  cluster: 'CLUSTER',
  operations: 'OPERATIONS',
  administration: 'ADMINISTRATION',
  agent: 'AGENT',
};

const GROUP_ORDER: NavItem['group'][] = ['cluster', 'operations', 'administration', 'agent'];

export const NAV_ITEMS: NavItem[] = [
  // Cluster
  { id: 'pulse', label: 'Cluster Pulse', icon: 'Activity', path: '/pulse', group: 'cluster', subtitle: 'Cluster health verdict and attention items', keywords: ['health', 'overview', 'pulse', 'dashboard', 'status'], color: 'text-emerald-400' },
  { id: 'workloads', label: 'Workloads', icon: 'Package', path: '/workloads', group: 'cluster', subtitle: 'Pods, deployments, statefulsets, jobs, builds', keywords: ['pods', 'deployments', 'statefulsets', 'daemonsets', 'jobs', 'builds', 'replicasets'], color: 'text-blue-400' },
  { id: 'networking', label: 'Networking', icon: 'Globe', path: '/networking', group: 'cluster', subtitle: 'Services, ingresses, routes, network policies', keywords: ['services', 'routes', 'ingresses', 'network', 'dns', 'endpoints'], color: 'text-cyan-400' },
  { id: 'compute', label: 'Compute', icon: 'Server', path: '/compute', group: 'cluster', subtitle: 'Nodes, machines, machine sets, autoscaling', keywords: ['nodes', 'machines', 'capacity', 'autoscaling', 'cluster'], color: 'text-blue-400' },
  { id: 'storage', label: 'Storage', icon: 'HardDrive', path: '/storage', group: 'cluster', subtitle: 'PVCs, storage classes, CSI drivers', keywords: ['pvs', 'pvcs', 'storageclasses', 'csi', 'persistent', 'volumes'], color: 'text-orange-400' },

  // Operations
  { id: 'inbox', label: 'Inbox', icon: 'Inbox', path: '/inbox', group: 'operations', subtitle: 'Unified SRE worklist — findings, tasks, alerts, assessments', keywords: ['inbox', 'incidents', 'tasks', 'alerts', 'findings', 'queue', 'triage'], color: 'text-blue-400' },
  { id: 'alerts', label: 'Alerts', icon: 'Bell', path: '/alerts', group: 'operations', subtitle: 'Firing alerts, alert rules, silences', keywords: ['alerts', 'alertmanager', 'silences', 'rules', 'firing', 'prometheus'], color: 'text-red-400' },
  { id: 'timeline', label: 'Timeline', icon: 'Clock', path: '/timeline', group: 'operations', subtitle: 'Cluster event timeline — correlate changes, alerts, incidents', keywords: ['timeline', 'events', 'history', 'changes', 'audit', 'correlation'], color: 'text-amber-400' },
  { id: 'topology', label: 'Topology', icon: 'Network', path: '/topology', group: 'operations', subtitle: 'Dependency graph and impact (blast radius)', keywords: ['topology', 'graph', 'dependencies', 'blast', 'radius', 'impact'], color: 'text-cyan-400' },
  { id: 'gitops', label: 'GitOps', icon: 'GitBranch', path: '/gitops', group: 'operations', subtitle: 'ArgoCD applications, sync status, rollouts', keywords: ['argocd', 'sync', 'drift', 'detection', 'rollouts', 'git'], color: 'text-green-400' },
  { id: 'fleet', label: 'Fleet', icon: 'Layers', path: '/fleet', group: 'operations', subtitle: 'Multi-cluster management, compare, drift detection', keywords: ['multi-cluster', 'fleet', 'comparison', 'health', 'scores'], color: 'text-indigo-400' },
  { id: 'slo', label: 'Service Levels', icon: 'Activity', path: '/slo', group: 'operations', subtitle: 'SLO burn rates and service health targets', keywords: ['slo', 'service level', 'burn rate', 'error budget', 'availability'], color: 'text-teal-400' },

  // Administration
  { id: 'software', label: 'Software', icon: 'Package', path: '/software', group: 'administration', subtitle: 'Installed software, Deploy an app, Helm charts, templates, Import YAML', keywords: ['software', 'create', 'deploy', 'install', 'helm', 'templates', 'import', 'yaml', 'new'], color: 'text-blue-400' },
  { id: 'operators', label: 'Operators', icon: 'Puzzle', path: '/operators', group: 'administration', subtitle: 'OperatorHub — browse, install, manage add-on operators', keywords: ['operators', 'operatorhub', 'install', 'olm', 'catalog', 'subscriptions'], color: 'text-indigo-400' },
  { id: 'admin', label: 'Administration', icon: 'Settings', path: '/admin', group: 'administration', subtitle: 'Config, updates, snapshots, quotas, certificates', keywords: ['config', 'updates', 'quotas', 'certificates', 'crds'], color: 'text-slate-400' },
  { id: 'identity', label: 'Identity & Access', icon: 'Shield', path: '/identity', group: 'administration', subtitle: 'Users, groups, RBAC, impersonation', keywords: ['users', 'groups', 'service', 'accounts', 'rbac', 'impersonation'], color: 'text-teal-400' },
  { id: 'security', label: 'Security', icon: 'ShieldCheck', path: '/security', group: 'administration', subtitle: 'Pod security, RBAC analysis, image scanning', keywords: ['security', 'audit', 'sccs', 'rbac', 'network', 'policies', 'access', 'scanning'], color: 'text-red-400' },
  { id: 'readiness', label: 'Production Readiness', icon: 'Rocket', path: '/readiness', group: 'administration', subtitle: 'Readiness wizard — security, reliability, observability gates', keywords: ['readiness', 'wizard', 'reliability', 'observability', 'gates', 'production'], color: 'text-amber-400' },
  { id: 'about', label: 'About Pulse', icon: 'Info', path: '/about', group: 'administration', subtitle: 'Versions, images, and links for everything Pulse runs on this cluster', keywords: ['about', 'version', 'release', 'image', 'operator', 'upgrade', 'github'], color: 'text-sky-400' },

  // Agent
  { id: 'agent', label: 'Pulse Agent', icon: 'Bot', path: '/agent', group: 'agent', subtitle: 'Configure, monitor, and understand the AI assistant', keywords: ['agent', 'ai', 'trust', 'skills', 'tools', 'analytics', 'memory', 'mcp'], color: AI_ACCENT.text },
  { id: 'views', label: 'Custom Views', icon: 'LayoutDashboard', path: '/views', group: 'agent', subtitle: 'AI-generated dashboards — manage, share, version history', keywords: ['views', 'dashboards', 'custom', 'ai', 'generated', 'share'], color: 'text-emerald-400' },
];

/**
 * Pages that live inside another page (a tab or a resource list) and so have
 * no sidebar entry, but which people search for by name. The command palette
 * lists them alongside NAV_ITEMS; the sidebar does not.
 */
export const PALETTE_SHORTCUTS: NavItem[] = [
  { id: 'builds', label: 'Builds', icon: 'Hammer', path: '/workloads?tab=builds', group: 'cluster', subtitle: 'BuildConfigs and recent builds', keywords: ['builds', 'buildconfigs', 'ci', 's2i', 'pipeline'] },
  { id: 'events', label: 'Events', icon: 'Zap', path: '/r/v1~events', group: 'cluster', subtitle: 'Kubernetes events in the selected namespace', keywords: ['events', 'warnings', 'kubernetes events'] },
  { id: 'helm', label: 'Helm', icon: 'Ship', path: '/software?tab=helm', group: 'administration', subtitle: 'Helm charts and releases', keywords: ['helm', 'charts', 'releases'] },
  { id: 'crds', label: 'Custom Resource Definitions', icon: 'Blocks', path: '/admin?tab=crds', group: 'administration', subtitle: 'CRDs installed on the cluster', keywords: ['crds', 'crd', 'custom resources', 'apiextensions'] },
  { id: 'stuck-deleting', label: 'Stuck deleting', icon: 'Trash2', path: '/stuck-deleting', group: 'cluster', subtitle: 'Objects whose deletion has not finished, and what is holding them', keywords: ['stuck', 'terminating', 'finalizer', 'finalizers', 'deleting', 'deletion'] },
  { id: 'new-project', label: 'New project', icon: 'FolderPlus', path: '/new-project', group: 'administration', subtitle: 'A namespace for a team with quota, container defaults, isolation and access', keywords: ['new project', 'create project', 'namespace', 'onboard', 'team', 'quota', 'tenant'] },
  { id: 'backups', label: 'Backups', icon: 'ArchiveRestore', path: '/backups', group: 'administration', subtitle: 'Back up and restore applications with OADP', keywords: ['backup', 'backups', 'restore', 'oadp', 'velero', 'disaster recovery', 'dr'] },
  { id: 'certificates', label: 'Certificates', icon: 'Lock', path: '/admin?tab=certificates', group: 'administration', subtitle: 'TLS certificates and expiry', keywords: ['certificates', 'certs', 'tls', 'expiry', 'ssl'] },
];

/** The project dashboard for one namespace. */
export function projectPath(namespace: string): string {
  return `/project/${encodeURIComponent(namespace)}`;
}

/** @deprecated Use NAV_ITEMS directly */
export const ALL_NAV_ITEMS: NavItem[] = NAV_ITEMS;

/** Group NAV_ITEMS by their group field, in canonical order */
export function getNavItemsByGroup(items: NavItem[] = NAV_ITEMS): Array<{ group: NavItem['group']; label: string; items: NavItem[] }> {
  return GROUP_ORDER
    .map((g) => ({
      group: g,
      label: GROUP_LABELS[g],
      items: items.filter((item) => item.group === g),
    }))
    .filter((section) => section.items.length > 0);
}

/** Match a nav item against a search query (label, subtitle, keywords) */
export function matchesNavQuery(item: NavItem, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return (
    item.label.toLowerCase().includes(q) ||
    (item.subtitle?.toLowerCase().includes(q) ?? false) ||
    (item.keywords?.some((k) => k.includes(q)) ?? false)
  );
}

/**
 * How well a nav item matches a palette query; lower ranks first, -1 is no
 * match. The label decides before subtitle and keywords, so typing "Builds"
 * puts the Builds page above Workloads (which lists "builds" as a keyword).
 */
export function navMatchRank(item: NavItem, query: string): number {
  if (!query) return 0;
  const q = query.toLowerCase().trim();
  const label = item.label.toLowerCase();
  if (label === q) return 0;
  if (label.startsWith(q)) return 1;
  if (label.includes(q)) return 2;
  if (item.keywords?.some((k) => k === q)) return 3;
  if (matchesNavQuery(item, q)) return 4;
  return -1;
}

/** Look up a nav item by path (its query, e.g. `?tab=builds`, is ignored) */
export function getNavByPath(path: string): NavItem | undefined {
  const end = path.search(/[?#]/);
  const pathname = end === -1 ? path : path.slice(0, end);
  return NAV_ITEMS.find((item) => item.path === pathname);
}

/** Route-to-icon lookup (used by TabBar for auto-created tabs) */
export function getRouteIcon(path: string): string {
  const nav = getNavByPath(path);
  if (nav) return nav.icon;
  if (path.startsWith('/custom/')) return 'LayoutDashboard';
  return '';
}

/** Route-to-color lookup (used by TabBar for colored tab icons) */
export function getRouteColor(path: string): string {
  const nav = getNavByPath(path);
  if (nav) return nav.color || '';
  if (path.startsWith('/custom/')) return AI_ACCENT.text;
  return '';
}
