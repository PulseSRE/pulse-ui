import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle, AlertTriangle, Activity, HelpCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { k8sDelete } from '../../engine/query';
import { ConfirmDialog } from '../../components/feedback/ConfirmDialog';
import type { K8sResource } from '../../engine/renderers';
import type { ClusterRoleBinding } from '../../engine/types';
import { KUBEADMIN_SECRET_QUERY_KEY, type KubeadminStatus } from '../../hooks/useKubeadminSecret';
import { Card } from '../../components/primitives/Card';
import { showErrorToast } from '../../engine/errorToast';
import { useActiveClusterId } from '../../hooks/useClusterBase';
import { k8sFetch } from '../../engine/query';
import { getActiveClusterId } from '../../engine/clusterConnection';
import { assertActiveCluster } from '../../engine/pendingCluster';
import { isPlatformNamespace } from '../../engine/platformNamespaces';
import { clusterAdminSubjects, tooManyClusterAdmins } from '../../engine/clusterAdmins';
import { type K8sResourceExt } from './identityShared';

export interface IdentityUnreadable {
  users: boolean; groups: boolean; clusterRoleBindings: boolean; oauth: boolean; accessTokens: boolean;
}

export function IdentityAudit({ users, groups, clusterRoleBindings, oauthConfig, accessTokens, kubeadminStatus, unreadable, go, addToast, queryClient }: {
  users: K8sResource[]; groups: K8sResource[]; clusterRoleBindings: ClusterRoleBinding[]; oauthConfig: any;
  accessTokens: K8sResource[]; kubeadminStatus: KubeadminStatus | undefined; unreadable: IdentityUnreadable;
  go: (path: string, title: string) => void;
  addToast: (t: any) => void; queryClient: any;
}) {
  const [expandedCheck, setExpandedCheck] = React.useState<string | null>(null);
  // The cluster the confirmation was opened on travels with it.
  const [confirmAction, setConfirmAction] = React.useState<{ id: string; clusterId: string } | null>(null);
  const clusterId = useActiveClusterId();
  const [actionLoading, setActionLoading] = React.useState(false);

  const { data: currentUser } = useQuery({
    queryKey: ['users', 'current', clusterId],
    queryFn: async () => {
      const res = await k8sFetch(clusterId, '/apis/user.openshift.io/v1/users/~');
      if (!res.ok) return null;
      return res.json();
    },
    staleTime: 300000,
  });
  const currentUserIsKubeAdmin = currentUser?.metadata?.name === 'kube:admin';

  const handleAction = async (action: { id: string; clusterId: string }) => {
    setActionLoading(true);
    try {
      assertActiveCluster(action.clusterId, 'Removing kubeadmin');
      if (action.id === 'remove-kubeadmin') {
        await k8sDelete('/api/v1/namespaces/kube-system/secrets/kubeadmin', action.clusterId);
        addToast({ type: 'success', title: 'kubeadmin removed', detail: 'The kubeadmin secret has been deleted' });
        queryClient.invalidateQueries({ queryKey: ['users', 'list'] });
        // The check reads the secret, so that is the query to refresh.
        queryClient.invalidateQueries({ queryKey: KUBEADMIN_SECRET_QUERY_KEY });
      }
    } catch (err: any) {
      showErrorToast(err, 'Action failed');
    } finally {
      setActionLoading(false);
      setConfirmAction(null);
    }
  };

  const checks = React.useMemo(() => {
    const allChecks: Array<{
      id: string; title: string; description: string; why: string;
      passing: Array<{ metadata?: { name?: string; uid?: string }; name?: string; binding?: string; [key: string]: unknown }>; failing: Array<{ metadata?: { name?: string; uid?: string }; name?: string; binding?: string; [key: string]: unknown }>; yamlExample: string;
      action?: { label: string; danger?: boolean; id: string; path?: string };
      /** Set when the data this check needs could not be read: neither pass nor fail. */
      unknown?: string;
    }> = [];

    // 1. Identity Providers configured
    const idps = oauthConfig?.spec?.identityProviders || [];
    allChecks.push({
      id: 'identity-providers',
      title: 'Identity Providers',
      description: 'At least one identity provider should be configured for user authentication',
      why: 'Without an identity provider, only kubeadmin can log in. Configure HTPasswd, LDAP, GitHub, Google, or OpenID Connect for real user authentication.',
      passing: idps.length > 0 ? idps : [],
      failing: idps.length === 0 ? [{ metadata: { name: 'No identity providers configured' } }] : [],
      yamlExample: `# Configure in Identity & Access → Sign-in
# Or apply directly:
apiVersion: config.openshift.io/v1
kind: OAuth
metadata:
  name: cluster
spec:
  identityProviders:
  - name: my-htpasswd
    mappingMethod: claim
    type: HTPasswd
    htpasswd:
      fileData:
        name: htpass-secret`,
      action: idps.length === 0 ? { label: 'Configure Identity Provider', id: 'configure-oauth', path: '/identity?tab=signin' } : undefined,
    });

    // 2. kubeadmin removed
    const hasKubeAdmin = kubeadminStatus?.state === 'present';
    const kubeadminUnknown = !kubeadminStatus || kubeadminStatus.state === 'unknown';
    allChecks.push({
      id: 'kubeadmin-removed',
      title: 'kubeadmin Removed',
      description: 'The default kubeadmin account should be removed after configuring an identity provider',
      why: 'kubeadmin has full cluster-admin access with a static password. Remove it after setting up real identity providers: oc delete secret kubeadmin -n kube-system',
      passing: hasKubeAdmin || kubeadminUnknown ? [] : [{ metadata: { name: 'kubeadmin removed' } }],
      failing: hasKubeAdmin
        ? [{ metadata: { name: 'kube:admin still exists' } }]
        : kubeadminUnknown
          ? [{ metadata: { name: kubeadminStatus?.state === 'unknown' ? `Unknown — could not read kube-system/kubeadmin (${kubeadminStatus.reason})` : 'Unknown — checking kube-system/kubeadmin' } }]
          : [],
      yamlExample: currentUserIsKubeAdmin
        ? `# You are currently logged in as kubeadmin.
# Log in as another admin user first, then remove kubeadmin.
# oc login -u <other-admin-user>
# oc delete secret kubeadmin -n kube-system`
        : `# This deletes the kubeadmin secret from kube-system.
# Equivalent to: oc delete secret kubeadmin -n kube-system
# WARNING: Irreversible. Verify IdP login works first.`,
      action: hasKubeAdmin && idps.length > 0 && !currentUserIsKubeAdmin
        ? { label: 'Remove kubeadmin', danger: true, id: 'remove-kubeadmin' } : undefined,
    });

    // 3. Cluster-admin bindings audit
    const clusterAdminBindings = clusterRoleBindings.filter((crb) => {
      if (crb.roleRef?.name !== 'cluster-admin') return false;
      const name = crb.metadata?.name || '';
      return !name.startsWith('system:') && !name.startsWith('openshift-');
    });
    // Shared definition (engine/clusterAdmins): every non-system subject, not only Users.
    const adminSubjects = clusterAdminSubjects(clusterRoleBindings);
    const tooMany = tooManyClusterAdmins(adminSubjects);
    const clusterAdminUsers = adminSubjects.map((s) => ({
      metadata: { name: `${s.kind}/${s.name}`, uid: `${s.binding}-${s.kind}-${s.name}` },
      binding: s.binding,
    }));
    allChecks.push({
      id: 'cluster-admin-audit',
      title: 'Cluster Admin Audit',
      description: 'Review all users and service accounts with cluster-admin privileges',
      why: 'cluster-admin has unrestricted access to all resources. Every cluster-admin binding should be intentional and documented. Excessive cluster-admin grants increase blast radius of compromised accounts.',
      passing: !tooMany ? clusterAdminUsers : [],
      failing: tooMany ? clusterAdminUsers : [],
      yamlExample: `# List all cluster-admin bindings:
oc get clusterrolebindings -o json | jq '.items[] | select(.roleRef.name=="cluster-admin") | .subjects[]'

# Remove unnecessary binding:
oc delete clusterrolebinding <binding-name>

# Use scoped roles instead:
oc adm policy add-cluster-role-to-user edit <user>`,
      action: tooMany ? { label: 'View ClusterRoleBindings', id: 'view-crb', path: '/r/rbac.authorization.k8s.io~v1~clusterrolebindings' } : undefined,
    });

    // 4. Service accounts with cluster-admin
    const saClusterAdmins = clusterAdminBindings.flatMap((crb) =>
      (crb.subjects || []).filter((s) => {
        if (s.kind !== 'ServiceAccount') return false;
        return !isPlatformNamespace(s.namespace);
      }).map((s) => ({
        metadata: { name: `${s.namespace}/${s.name}`, uid: `${crb.metadata.name}-${s.namespace}-${s.name}` },
      }))
    );
    allChecks.push({
      id: 'sa-cluster-admin',
      title: 'Service Account Privileges',
      description: 'Service accounts with cluster-admin should be minimized',
      why: 'Compromised service account tokens can be used from any pod. SA tokens are long-lived and auto-mounted. Prefer scoped roles (edit, view) over cluster-admin for service accounts.',
      passing: saClusterAdmins.length === 0 ? [{ metadata: { name: 'No SAs with cluster-admin' } }] : [],
      failing: saClusterAdmins,
      yamlExample: `# Use scoped roles for service accounts:
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: my-sa-edit
  namespace: my-namespace
subjects:
- kind: ServiceAccount
  name: my-sa
  namespace: my-namespace
roleRef:
  kind: ClusterRole
  name: edit
  apiGroup: rbac.authorization.k8s.io`,
      action: saClusterAdmins.length > 0 ? { label: 'View ClusterRoleBindings', id: 'view-sa-crb', path: '/r/rbac.authorization.k8s.io~v1~clusterrolebindings' } : undefined,
    });

    // 5. Inactive users
    const activeUsers = new Set(accessTokens.map((t) => (t as K8sResourceExt).userName));
    const inactiveUsers = users.filter((u) => !activeUsers.has(u.metadata.name) && u.metadata.name !== 'kube:admin');
    allChecks.push({
      id: 'inactive-users',
      title: 'Inactive Users',
      description: 'Users without recent OAuth sessions may be stale accounts',
      why: 'Stale user accounts with active role bindings are a security risk. Review and remove users who no longer need access. Inactive accounts can be compromised without detection.',
      passing: users.filter((u) => activeUsers.has(u.metadata.name)),
      failing: inactiveUsers,
      yamlExample: `# Remove inactive user:
oc delete user <username>
oc delete identity <identity-name>

# Review user's role bindings first:
oc get rolebindings,clusterrolebindings --all-namespaces -o json | jq '.items[] | select(.subjects[]?.name=="<username>")'`,
      action: inactiveUsers.length > 0 ? { label: 'View Users', id: 'view-users', path: '/r/user.openshift.io~v1~users' } : undefined,
    });

    // 6. Groups configured
    allChecks.push({
      id: 'groups-configured',
      title: 'Group-Based Access',
      description: 'Use groups for role assignments instead of individual user bindings',
      why: 'Managing RBAC per-user does not scale. Groups enable consistent access control, easier onboarding/offboarding, and auditable policies. Bind roles to groups, then add/remove users from groups.',
      passing: groups.length > 0 ? groups : [],
      failing: groups.length === 0 ? [{ metadata: { name: 'No groups configured' } }] : [],
      yamlExample: `# Create a group:
oc adm groups new developers user1 user2

# Bind a role to the group:
oc adm policy add-cluster-role-to-group edit developers

# Or via YAML:
apiVersion: user.openshift.io/v1
kind: Group
metadata:
  name: developers
users:
- user1
- user2`,
      action: groups.length === 0 ? { label: 'Create Group', id: 'create-group', path: '/create/user.openshift.io~v1~groups' } : undefined,
    });

    // A check whose input could not be read is unknown, never a pass.
    const unknownBecause: Record<string, string | undefined> = {
      'identity-providers': unreadable.oauth ? 'the OAuth configuration could not be read' : undefined,
      'cluster-admin-audit': unreadable.clusterRoleBindings ? 'cluster role bindings could not be read' : undefined,
      'sa-cluster-admin': unreadable.clusterRoleBindings ? 'cluster role bindings could not be read' : undefined,
      'inactive-users': unreadable.users ? 'users could not be read'
        : unreadable.accessTokens ? 'OAuth sessions could not be read' : undefined,
      'groups-configured': unreadable.groups ? 'groups could not be read' : undefined,
      // A 403 on the secret is not "kubeadmin still exists": unknown, not a failing row.
      'kubeadmin-removed': kubeadminStatus?.state === 'unknown'
        ? `kube-system/kubeadmin could not be read (${kubeadminStatus.reason})`
        : !kubeadminStatus ? 'still checking kube-system/kubeadmin' : undefined,
    };
    return allChecks.map((c) => {
      const reason = unknownBecause[c.id];
      return reason ? { ...c, unknown: reason, passing: [], failing: [], action: undefined } : c;
    });
  }, [users, groups, clusterRoleBindings, oauthConfig, accessTokens, kubeadminStatus, currentUserIsKubeAdmin, unreadable]);

  const totalPassing = checks.reduce((s, c) => s + (!c.unknown && c.failing.length === 0 ? 1 : 0), 0);
  const unknownCount = checks.filter((c) => c.unknown).length;
  const score = unknownCount > 0 ? null : Math.round((totalPassing / checks.length) * 100);

  return (
    <Card>
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <Activity className="w-4 h-4 text-blue-400" /> Identity & Access Audit
        </h2>
        <div className="flex items-center gap-2">
          {score === null ? (
            <span className="text-sm font-bold text-slate-400" data-unknown title="Some checks could not run">—</span>
          ) : (
            <span className={cn('text-sm font-bold', score === 100 ? 'text-green-400' : score >= 60 ? 'text-amber-400' : 'text-red-400')}>{score}%</span>
          )}
          <span className="text-xs text-faint">
            {totalPassing}/{checks.length} passing{unknownCount > 0 && ` · ${unknownCount} could not be checked`}
          </span>
        </div>
      </div>
      <div className="divide-y divide-slate-800">
        {checks.map((check) => {
          const pass = !check.unknown && check.failing.length === 0;
          const expanded = expandedCheck === check.id;
          return (
            <div key={check.id}>
              <button
                onClick={() => setExpandedCheck(expanded ? null : check.id)}
                className="w-full flex items-center justify-between px-4 py-3 text-left hover:bg-slate-800/30 transition-colors"
              >
                <div className="flex items-center gap-3">
                  {check.unknown ? <HelpCircle className="w-4 h-4 text-slate-500 shrink-0" aria-label="Unknown" />
                    : pass ? <CheckCircle className="w-4 h-4 text-green-400 shrink-0" /> : <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />}
                  <div>
                    <span className="text-sm text-slate-200">{check.title}</span>
                    <span className="text-xs text-faint ml-2">
                      {check.unknown ? `Could not check — ${check.unknown}` : pass ? `${check.passing.length} pass` : `${check.failing.length} need attention`}
                    </span>
                  </div>
                </div>
                <span className="text-xs text-faint">{expanded ? '▾' : '▸'}</span>
              </button>
              {expanded && (
                <div className="px-4 pb-4 space-y-3">
                  <p className="text-xs text-slate-400">{check.description}</p>
                  <div className="bg-blue-950/20 border border-blue-900/50 rounded-sm p-3">
                    <div className="text-xs font-medium text-blue-300 mb-1">Why it matters</div>
                    <p className="text-xs text-slate-400">{check.why}</p>
                  </div>
                  {check.failing.length > 0 && (
                    <div>
                      <div className="text-xs text-amber-400 font-medium mb-1.5">Needs attention ({check.failing.length})</div>
                      <div className="space-y-1 max-h-32 overflow-auto">
                        {check.failing.slice(0, 10).map((item, idx) => (
                          <div key={item.metadata?.uid || idx} className="flex items-center gap-2 py-1 px-2 rounded-sm bg-slate-800/30">
                            <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
                            <span className="text-xs text-slate-300">{item.metadata?.name}</span>
                            {item.binding && <span className="text-xs text-faint">via {item.binding}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {check.passing.length > 0 && (
                    <div>
                      <div className="text-xs text-green-400 font-medium mb-1">Passing ({check.passing.length})</div>
                      <div className="flex flex-wrap gap-1">
                        {check.passing.slice(0, 8).map((item, idx) => (
                          <span key={item.metadata?.uid || item.name || idx} className="text-xs px-1.5 py-0.5 bg-green-900/30 text-green-400 rounded-sm">
                            {item.metadata?.name || item.name || 'OK'}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  <div>
                    <div className="text-xs text-faint font-medium mb-1">How to fix:</div>
                    <pre className="text-[11px] text-emerald-400 font-mono bg-slate-950 p-3 rounded-sm overflow-x-auto whitespace-pre-wrap">{check.yamlExample}</pre>
                    {check.action && (
                      <button
                        onClick={() => {
                          if (check.action!.danger) {
                            setConfirmAction({ id: check.action!.id, clusterId: getActiveClusterId() });
                          } else if (check.action!.path) {
                            const pageName = check.action!.path.startsWith('/admin') ? 'Admin'
                              : check.action!.path.startsWith('/identity') ? 'Identity & Access'
                              : check.action!.label;
                            go(check.action!.path, pageName);
                          }
                        }}
                        className={cn('mt-2 px-3 py-1.5 text-xs rounded-sm flex items-center gap-1.5 transition-colors',
                          check.action.danger ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-blue-600 hover:bg-blue-500 text-white')}
                      >
                        {check.action.label} {!check.action.danger && <ArrowRight className="w-3 h-3" />}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
      <ConfirmDialog
        open={confirmAction?.id === 'remove-kubeadmin'}
        onClose={() => setConfirmAction(null)}
        onConfirm={() => confirmAction && handleAction(confirmAction)}
        title="Remove kubeadmin?"
        description="This permanently deletes the kubeadmin secret from kube-system. You will no longer be able to log in as kubeadmin. Make sure you can log in with another admin user first. This action cannot be undone."
        confirmLabel="Remove kubeadmin"
        variant="danger"
        loading={actionLoading}
      />
    </Card>
  );
}
