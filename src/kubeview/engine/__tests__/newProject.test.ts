/** New project: validation and the ordered plan (project first; allows before deny; labelled objects). */
import { describe, it, expect } from 'vitest';
import { emptyProjectForm, planProject, validateProject, type NewProjectForm } from '../newProject';

const form = (o: Partial<NewProjectForm> = {}): NewProjectForm => ({ ...emptyProjectForm(), name: 'payments', ...o });

describe('validateProject', () => {
  it.each([
    ['', 'Enter a name'], ['Payments', 'Lowercase'], ['-x', 'Lowercase'], ['a'.repeat(64), 'at most 63'],
    ['openshift-foo', 'reserved'], ['kube-x', 'reserved'], ['default', 'reserved'],
  ])('refuses the name %j', (name, why) => expect(validateProject(form({ name })).name).toMatch(why));

  it('checks quantities and subjects, and duplicate grants', () => {
    const e = validateProject(form({
      quota: { cpu: 'lots', memory: '8 gigs', pods: '1.5' },
      limits: { cpuRequest: 'x', memRequest: '1Q', cpuLimit: '', memLimit: '' },
      access: [{ subjectKind: 'User', name: 'bob smith', role: 'edit' }, { subjectKind: 'Group', name: 'dev', role: 'view' }, { subjectKind: 'Group', name: 'dev', role: 'view' }],
    }));
    expect(Object.keys(e).sort()).toEqual(['access.0', 'access.2', 'limits.cpuRequest', 'limits.memRequest', 'quota.cpu', 'quota.memory', 'quota.pods']);
    expect(e['access.2']).toBe('Listed twice');
  });

  it('a minimal form is valid', () => {
    expect(validateProject(form())).toEqual({});
  });
});

describe('planProject', () => {
  it('uses a ProjectRequest when the project API is served', () => {
    const { project } = planProject(form({ displayName: 'Payments', description: 'Team P' }), { projectApi: true });
    expect(project).toMatchObject({
      kind: 'ProjectRequest', path: '/apis/project.openshift.io/v1/projectrequests',
      body: { apiVersion: 'project.openshift.io/v1', kind: 'ProjectRequest', metadata: { name: 'payments' }, displayName: 'Payments', description: 'Team P' },
    });
  });

  it('falls back to a labelled Namespace with display annotations', () => {
    const { project } = planProject(form({ displayName: 'Payments' }), { projectApi: false });
    expect(project.body).toEqual({
      apiVersion: 'v1', kind: 'Namespace',
      metadata: { name: 'payments', labels: { 'app.kubernetes.io/managed-by': 'openshiftpulse' }, annotations: { 'openshift.io/display-name': 'Payments' } },
    });
  });

  it('plans quota, defaults, isolation (allows before deny) and access, each labelled', () => {
    const { rest } = planProject(form({
      quota: { cpu: '8', memory: '16Gi', pods: '50' },
      limits: { cpuRequest: '100m', memRequest: '128Mi', cpuLimit: '', memLimit: '512Mi' },
      access: [{ subjectKind: 'Group', name: 'payments-devs', role: 'edit' }, { subjectKind: 'User', name: 'alice@acme.com', role: 'admin' }],
    }), { projectApi: true });
    expect(rest.map((o) => `${o.kind}/${o.name}`)).toEqual([
      'ResourceQuota/project-quota',
      'LimitRange/container-defaults',
      'NetworkPolicy/allow-from-same-namespace',
      'NetworkPolicy/allow-from-openshift-ingress',
      'NetworkPolicy/allow-from-openshift-monitoring',
      'NetworkPolicy/default-deny-ingress',
      'RoleBinding/edit-group-payments-devs',
      'RoleBinding/admin-user-alice-acme-com',
    ]);
    expect(rest.every((o) => (o.body.metadata as { labels: Record<string, string> }).labels['app.kubernetes.io/managed-by'] === 'openshiftpulse')).toBe(true);
    expect(rest[0].body.spec).toEqual({ hard: { 'requests.cpu': '8', 'requests.memory': '16Gi', pods: '50' } });
    expect(rest[1].body.spec).toEqual({ limits: [{ type: 'Container', default: { memory: '512Mi' }, defaultRequest: { cpu: '100m', memory: '128Mi' } }] });
    expect(rest[5].body.spec).toEqual({ podSelector: {}, policyTypes: ['Ingress'] });
    expect(rest[6].path).toBe('/apis/rbac.authorization.k8s.io/v1/namespaces/payments/rolebindings');
    expect(rest[6].body).toMatchObject({ roleRef: { kind: 'ClusterRole', name: 'edit' }, subjects: [{ kind: 'Group', name: 'payments-devs' }] });
  });

  it('leaves out what was left blank or unticked', () => {
    expect(planProject(form({ isolate: false }), { projectApi: false }).rest).toEqual([]);
  });
});
