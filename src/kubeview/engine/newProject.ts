/**
 * New project: everything a team needs in a namespace, planned as one ordered
 * list — the project, a quota, default container limits, network isolation
 * and access.
 *
 * The project is a ProjectRequest when the cluster serves project.openshift.io
 * (so the cluster's project template and self-provisioner rules apply, and the
 * requester becomes admin), otherwise a Namespace. Everything Pulse creates is
 * labelled app.kubernetes.io/managed-by=openshiftpulse, which is what lets a
 * failed run clean up exactly what it made.
 */
import type { PlannedObject } from './deployApp';

export type ProjectRole = 'admin' | 'edit' | 'view';
export interface Grant { subjectKind: 'User' | 'Group'; name: string; role: ProjectRole }

export interface NewProjectForm {
  name: string;
  displayName: string;
  description: string;
  quota: { cpu: string; memory: string; pods: string };
  limits: { cpuRequest: string; memRequest: string; cpuLimit: string; memLimit: string };
  isolate: boolean;
  access: Grant[];
}

export function emptyProjectForm(): NewProjectForm {
  return {
    name: '', displayName: '', description: '',
    quota: { cpu: '', memory: '', pods: '' },
    limits: { cpuRequest: '', memRequest: '', cpuLimit: '', memLimit: '' },
    isolate: true,
    access: [],
  };
}

const DNS1123 = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const CPU = /^\d+(\.\d+)?m?$/;
const MEM = /^\d+(\.\d+)?(Ki|Mi|Gi|Ti|K|M|G|T)?$/;
const SUBJECT = /^[A-Za-z0-9][A-Za-z0-9._@:+-]{0,252}$/;
const RESERVED = [/^openshift(-|$)/, /^kube-/, /^default$/];
const LABEL = { 'app.kubernetes.io/managed-by': 'openshiftpulse' };

/** Field → why it is not acceptable. Empty when the form can be planned. */
export function validateProject(f: NewProjectForm): Record<string, string> {
  const e: Record<string, string> = {};
  if (!f.name) e.name = 'Enter a name';
  else if (f.name.length > 63 || !DNS1123.test(f.name)) e.name = 'Lowercase letters, digits and -, starting and ending with a letter or digit, at most 63';
  else if (RESERVED.some((r) => r.test(f.name))) e.name = 'Names starting with openshift- or kube-, and "default", are reserved';
  if (f.quota.cpu && !CPU.test(f.quota.cpu)) e['quota.cpu'] = 'A CPU quantity such as 4 or 500m';
  if (f.quota.memory && !MEM.test(f.quota.memory)) e['quota.memory'] = 'A memory quantity such as 8Gi';
  if (f.quota.pods && !/^\d+$/.test(f.quota.pods)) e['quota.pods'] = 'A whole number';
  for (const k of ['cpuRequest', 'cpuLimit'] as const) if (f.limits[k] && !CPU.test(f.limits[k])) e[`limits.${k}`] = 'A CPU quantity such as 100m';
  for (const k of ['memRequest', 'memLimit'] as const) if (f.limits[k] && !MEM.test(f.limits[k])) e[`limits.${k}`] = 'A memory quantity such as 256Mi';
  f.access.forEach((g, i) => {
    if (!SUBJECT.test(g.name)) e[`access.${i}`] = `Enter a ${g.subjectKind === 'User' ? 'user' : 'group'} name`;
  });
  const seen = new Set<string>();
  f.access.forEach((g, i) => {
    const k = `${g.subjectKind}/${g.name}/${g.role}`;
    if (seen.has(k)) e[`access.${i}`] = 'Listed twice';
    seen.add(k);
  });
  return e;
}

const nsPath = (ns: string, group: string, plural: string) => (group === '' ? `/api/v1/namespaces/${ns}/${plural}` : `/apis/${group}/namespaces/${ns}/${plural}`);

function policy(ns: string, name: string, from: unknown[] | null): PlannedObject {
  return {
    apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', name,
    path: nsPath(ns, 'networking.k8s.io/v1', 'networkpolicies'),
    body: {
      apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy',
      metadata: { name, namespace: ns, labels: LABEL },
      spec: { podSelector: {}, policyTypes: ['Ingress'], ...(from ? { ingress: [{ from }] } : {}) },
    },
    summary: from ? `Allow ${name.replace(/^allow-from-/, '').replace(/-/g, ' ')}` : 'Deny every other ingress',
  };
}

/** The project object, then the rest in the order they must be created. */
export function planProject(f: NewProjectForm, opts: { projectApi: boolean }): { project: PlannedObject; rest: PlannedObject[] } {
  const ns = f.name;
  const project: PlannedObject = opts.projectApi
    ? {
        apiVersion: 'project.openshift.io/v1', kind: 'ProjectRequest', name: ns,
        path: '/apis/project.openshift.io/v1/projectrequests',
        body: { apiVersion: 'project.openshift.io/v1', kind: 'ProjectRequest', metadata: { name: ns }, ...(f.displayName ? { displayName: f.displayName } : {}), ...(f.description ? { description: f.description } : {}) },
        summary: `Project ${ns} (you become its admin; the cluster's project template applies)`,
      }
    : {
        apiVersion: 'v1', kind: 'Namespace', name: ns, path: '/api/v1/namespaces',
        body: {
          apiVersion: 'v1', kind: 'Namespace',
          metadata: {
            name: ns, labels: LABEL,
            annotations: { ...(f.displayName ? { 'openshift.io/display-name': f.displayName } : {}), ...(f.description ? { 'openshift.io/description': f.description } : {}) },
          },
        },
        summary: `Namespace ${ns}`,
      };

  const rest: PlannedObject[] = [];
  const hard: Record<string, string> = {};
  if (f.quota.cpu) hard['requests.cpu'] = f.quota.cpu;
  if (f.quota.memory) hard['requests.memory'] = f.quota.memory;
  if (f.quota.pods) hard.pods = f.quota.pods;
  if (Object.keys(hard).length) {
    rest.push({
      apiVersion: 'v1', kind: 'ResourceQuota', name: 'project-quota', path: nsPath(ns, '', 'resourcequotas'),
      body: { apiVersion: 'v1', kind: 'ResourceQuota', metadata: { name: 'project-quota', namespace: ns, labels: LABEL }, spec: { hard } },
      summary: `Quota: ${Object.entries(hard).map(([k, v]) => `${k} ${v}`).join(', ')}`,
    });
  }
  const def: Record<string, string> = {};
  const defReq: Record<string, string> = {};
  if (f.limits.cpuLimit) def.cpu = f.limits.cpuLimit;
  if (f.limits.memLimit) def.memory = f.limits.memLimit;
  if (f.limits.cpuRequest) defReq.cpu = f.limits.cpuRequest;
  if (f.limits.memRequest) defReq.memory = f.limits.memRequest;
  if (Object.keys(def).length || Object.keys(defReq).length) {
    rest.push({
      apiVersion: 'v1', kind: 'LimitRange', name: 'container-defaults', path: nsPath(ns, '', 'limitranges'),
      body: {
        apiVersion: 'v1', kind: 'LimitRange', metadata: { name: 'container-defaults', namespace: ns, labels: LABEL },
        spec: { limits: [{ type: 'Container', ...(Object.keys(def).length ? { default: def } : {}), ...(Object.keys(defReq).length ? { defaultRequest: defReq } : {}) }] },
      },
      summary: `Container defaults: ${[...Object.entries(defReq).map(([k, v]) => `request ${k} ${v}`), ...Object.entries(def).map(([k, v]) => `limit ${k} ${v}`)].join(', ')}`,
    });
  }
  if (f.isolate) {
    // Allows first, deny last: a run that stops part-way never leaves deny-only.
    rest.push(policy(ns, 'allow-from-same-namespace', [{ podSelector: {} }]));
    rest.push(policy(ns, 'allow-from-openshift-ingress', [
      { namespaceSelector: { matchLabels: { 'policy-group.network.openshift.io/ingress': '' } } },
      { namespaceSelector: { matchLabels: { 'policy-group.network.openshift.io/host-network': '' } } },
    ]));
    rest.push(policy(ns, 'allow-from-openshift-monitoring', [{ namespaceSelector: { matchLabels: { 'network.openshift.io/policy-group': 'monitoring' } } }]));
    rest.push(policy(ns, 'default-deny-ingress', null));
  }
  f.access.forEach((g) => {
    const name = `${g.role}-${g.subjectKind.toLowerCase()}-${g.name.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')}`.slice(0, 63).replace(/-+$/, '');
    rest.push({
      apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', name, path: nsPath(ns, 'rbac.authorization.k8s.io/v1', 'rolebindings'),
      body: {
        apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding',
        metadata: { name, namespace: ns, labels: LABEL },
        roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: g.role },
        subjects: [{ apiGroup: 'rbac.authorization.k8s.io', kind: g.subjectKind, name: g.name }],
      },
      summary: `${g.subjectKind} ${g.name}: ${g.role}`,
    });
  });
  return { project, rest };
}
