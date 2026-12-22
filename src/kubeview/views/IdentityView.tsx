import React, { useState } from 'react';
import { PageHeader } from '../components/primitives/PageHeader';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Users, User, Shield, Key, ArrowRight, AlertTriangle, UserCheck, Lock, Fingerprint, LogIn } from 'lucide-react';
import { cn } from '@/lib/utils';
import { k8sList, k8sGet } from '../engine/query';
import { safeQuery } from '../engine/safeQuery';
import type { K8sResource } from '../engine/renderers';
import type { ClusterRole, ClusterRoleBinding, Role, RoleBinding, ServiceAccount, Namespace } from '../engine/types';
import { useUIStore } from '../store/uiStore';
import { useNamespaceScope } from '../hooks/useNamespaceScope';
import { useKubeadminSecret } from '../hooks/useKubeadminSecret';
import { useNavigateTab } from '../hooks/useNavigateTab';
import { useTabParam } from '../components/primitives/Tabs';
import { useK8sListWatch } from '../hooks/useK8sListWatch';
import { Card } from '../components/primitives/Card';
import { Panel } from '../components/primitives/Panel';
import { EmptyState } from '../components/primitives/EmptyState';
import { LoadError } from '../components/primitives/LoadError';
import { MetricGrid } from '../components/primitives/MetricGrid';
import { useActiveClusterId } from '../hooks/useClusterBase';
import { isPlatformNamespace } from '../engine/platformNamespaces';
import { clusterAdminSubjects, tooManyClusterAdmins, CLUSTER_ADMIN_LIMIT } from '../engine/clusterAdmins';
import { RevokeBindingButton } from '../components/rbac/RevokeBinding';
import { CreateGroupButton, GroupMemberControls, type GroupLike } from './identity/GroupActions';
import { AccessPanel } from './identity/AccessPanel';
import { RbacChangeHistory } from './identity/RbacChangeHistory';
import { SignInTab } from './identity/SignInTab';
import { WhoCanPanel } from './identity/WhoCanPanel';
import { subjectPagePath, refFromUsername } from '../engine/subjectAccess';
import { SearchInput } from '../components/primitives/SearchInput';
import { RecentSessions } from './identity/RecentSessions';
import { IdentityAudit, type IdentityUnreadable } from './identity/IdentityAudit';
import { RBACHealthAudit } from './identity/RbacHealthAudit';
import { RecentRBACChanges } from './identity/RecentRbacChanges';
import { type K8sResourceExt } from './identity/identityShared';

/** One shared empty list, so a missing list does not change memo inputs every render. */
const NO_ITEMS: K8sResource[] = [];

/** A count, or "—" marked unknown when the list behind it could not be read. */
function Count({ n, failed }: { n: number; failed: boolean }) {
  if (failed) return <span data-unknown title="Could not be read">—</span>;
  return <>{n}</>;
}

/** The subject's access page: bindings, effective permissions, remove access. */
function subjectUrl(s: { kind: string; name: string; namespace?: string }): string {
  if (s.kind === 'ServiceAccount') return subjectPagePath({ kind: 'ServiceAccount', name: s.name, namespace: s.namespace });
  if (s.kind === 'Group') return subjectPagePath({ kind: 'Group', name: s.name });
  return subjectPagePath(refFromUsername(s.name));
}


// ---------------------------------------------------------------------------
// Tab type
// ---------------------------------------------------------------------------
// Impersonation is started from a user or service-account row and announced
// (with Stop) by the global banner in the Shell; it has no tab of its own.
// An old `?tab=impersonation` link falls back to Users.
// `rbac` is labelled "Access review" (who can, bindings, RBAC audit); the id
// is kept so existing ?tab=rbac links still land there. `signin` holds the
// identity providers, moved from Admin › Cluster Config.
type TabId = 'users' | 'groups-sa' | 'rbac' | 'signin';
const TAB_IDS: readonly TabId[] = ['users', 'groups-sa', 'rbac', 'signin'];

const TABS: { id: TabId; label: string; icon: React.ReactNode; iconActive: React.ReactNode }[] = [
  { id: 'users', label: 'Users', icon: <User className="w-3.5 h-3.5 text-blue-400" />, iconActive: <User className="w-3.5 h-3.5" /> },
  { id: 'groups-sa', label: 'Groups & Service Accounts', icon: <Key className="w-3.5 h-3.5 text-amber-400" />, iconActive: <Key className="w-3.5 h-3.5" /> },
  { id: 'rbac', label: 'Access review', icon: <Shield className="w-3.5 h-3.5 text-red-400" />, iconActive: <Shield className="w-3.5 h-3.5" /> },
  { id: 'signin', label: 'Sign-in', icon: <LogIn className="w-3.5 h-3.5 text-teal-400" />, iconActive: <LogIn className="w-3.5 h-3.5" /> },
];

/** The one Impersonate action, on user and service-account rows. */
function ImpersonateButton({ subject, label, active, onImpersonate }: { subject: string; label?: string; active: boolean; onImpersonate: (subject: string) => void }) {
  return (
    <button
      onClick={() => onImpersonate(subject)}
      disabled={active}
      aria-label={active ? `Impersonating ${label ?? subject}` : `Impersonate ${label ?? subject}`}
      className={cn('px-2.5 py-1.5 text-xs rounded-sm flex items-center gap-1.5 transition-colors',
        active ? 'bg-amber-900/50 text-amber-300' : 'text-slate-400 hover:bg-slate-800 hover:text-slate-200')}
    >
      <UserCheck className="w-3.5 h-3.5" />
      {active ? 'Impersonating' : 'Impersonate'}
    </button>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------
export default function IdentityView() {
  const clusterId = useActiveClusterId();
  const go = useNavigateTab();
  const queryClient = useQueryClient();
  const addToast = useUIStore((s) => s.addToast);
  const impersonateUser = useUIStore((s) => s.impersonateUser);
  const setImpersonation = useUIStore((s) => s.setImpersonation);
  const { namespace: selectedNamespace } = useNamespaceScope();
  const nsFilter = selectedNamespace !== '*' ? selectedNamespace : undefined;

  const [activeTab, setActiveTab] = useTabParam<TabId>(TAB_IDS, 'users');
  const [search, setSearch] = useState('');

  // ---- Data (useK8sListWatch for real-time updates) ----
  const usersQ = useK8sListWatch({ apiPath: '/apis/user.openshift.io/v1/users' });
  const groupsQ = useK8sListWatch({ apiPath: '/apis/user.openshift.io/v1/groups' });
  const saQ = useK8sListWatch({ apiPath: '/api/v1/serviceaccounts', namespace: nsFilter });
  const clusterRolesQ = useK8sListWatch({ apiPath: '/apis/rbac.authorization.k8s.io/v1/clusterroles' });
  const crbQ = useK8sListWatch({ apiPath: '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings' });
  const rolesQ = useK8sListWatch({ apiPath: '/apis/rbac.authorization.k8s.io/v1/roles', namespace: nsFilter });
  const rbQ = useK8sListWatch({ apiPath: '/apis/rbac.authorization.k8s.io/v1/rolebindings', namespace: nsFilter });
  const nsQ = useK8sListWatch({ apiPath: '/api/v1/namespaces' });
  const users = usersQ.data ?? NO_ITEMS;
  const usersLoading = usersQ.isLoading;
  const groups = groupsQ.data ?? NO_ITEMS;
  const serviceAccounts = saQ.data ?? NO_ITEMS;
  const clusterRoles = clusterRolesQ.data ?? NO_ITEMS;
  const clusterRoleBindings = crbQ.data ?? NO_ITEMS;
  const roles = rolesQ.data ?? NO_ITEMS;
  const roleBindings = rbQ.data ?? NO_ITEMS;
  const namespaces = nsQ.data ?? NO_ITEMS;
  // A list that failed is unknown, not empty: its counts read "—", its
  // panels show the error, and audit checks that depend on it are not passed.
  const listQueries = [
    ['users', usersQ], ['groups', groupsQ], ['service accounts', saQ], ['cluster roles', clusterRolesQ],
    ['cluster role bindings', crbQ], ['roles', rolesQ], ['role bindings', rbQ], ['namespaces', nsQ],
  ] as const;
  const failedLists = listQueries.filter(([, q]) => q.isError);
  const retryFailed = () => { for (const [, q] of failedLists) void q.refetch(); };

  // kubeadmin secret check
  // A 403 used to read as "removed"; only a 404 proves it is gone.
  const { data: kubeadminStatus } = useKubeadminSecret();

  // OAuth config
  const { data: oauthConfig, isError: oauthError } = useQuery({
    queryKey: ['users', 'oauth', clusterId],
    queryFn: () => safeQuery(() => k8sGet<any>('/apis/config.openshift.io/v1/oauths/cluster', clusterId)),
    staleTime: 120000,
  });

  // OAuth access tokens (recent sessions)
  const { data: accessTokens = [], isError: tokensError } = useQuery<K8sResource[]>({
    queryKey: ['users', 'oauthaccesstokens', clusterId],
    queryFn: async () => (await safeQuery(() => k8sList('/apis/oauth.openshift.io/v1/oauthaccesstokens', undefined, clusterId))) ?? [],
    staleTime: 60000,
  });

  // ---- Derived data ----
  const userRoles = React.useMemo(() => {
    const map = new Map<string, string[]>();
    for (const crb of clusterRoleBindings as ClusterRoleBinding[]) {
      const roleName = crb.roleRef?.name || '';
      for (const subject of crb.subjects || []) {
        if (subject.kind === 'User' || subject.kind === 'ServiceAccount') {
          const key = subject.kind === 'ServiceAccount'
            ? `system:serviceaccount:${subject.namespace}:${subject.name}`
            : subject.name;
          if (!map.has(key)) map.set(key, []);
          map.get(key)!.push(roleName);
        }
        if (subject.kind === 'Group') {
          if (!map.has(`group:${subject.name}`)) map.set(`group:${subject.name}`, []);
          map.get(`group:${subject.name}`)!.push(roleName);
        }
      }
    }
    return map;
  }, [clusterRoleBindings]);

  // Filter helpers
  const q = search.toLowerCase();
  const filteredUsers = users.filter((u: K8sResource) => !q || u.metadata.name.toLowerCase().includes(q));
  const filteredGroups = groups.filter((g: K8sResource) => !q || g.metadata.name.toLowerCase().includes(q));
  const filteredSAs = serviceAccounts.filter((sa: K8sResourceExt) => {
    if (!q) return true;
    return sa.metadata.name.toLowerCase().includes(q) || sa.metadata.namespace?.toLowerCase().includes(q);
  });
  const appSAs = filteredSAs.filter((sa: K8sResourceExt) => {
    return !isPlatformNamespace(sa.metadata.namespace) && sa.metadata.name !== 'default';
  });

  // Cluster-admin subjects
  const clusterAdminBindings = React.useMemo(() => {
    return (clusterRoleBindings as ClusterRoleBinding[]).filter((b) => b.roleRef?.name === 'cluster-admin');
  }, [clusterRoleBindings]);

  // The same definition Security uses: non-system subjects of non-system cluster-admin bindings.
  const broadPermissions = React.useMemo(() => clusterAdminSubjects(clusterAdminBindings), [clusterAdminBindings]);

  const crbByName = React.useMemo(() => new Map((clusterRoleBindings as ClusterRoleBinding[]).map((b) => [b.metadata.name, b])), [clusterRoleBindings]);

  // SA by namespace
  const saByNamespace = React.useMemo(() => {
    const map = new Map<string, number>();
    for (const sa of serviceAccounts as ServiceAccount[]) {
      const ns = sa.metadata?.namespace || '';
      map.set(ns, (map.get(ns) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  }, [serviceAccounts]);

  const handleImpersonate = (username: string) => {
    setImpersonation(username);
    addToast({ type: 'warning', title: `Impersonating ${username}`, detail: 'All API requests now use this identity' });
  };

  const identityUnreadable = React.useMemo<IdentityUnreadable>(() => ({
    users: usersQ.isError, groups: groupsQ.isError, clusterRoleBindings: crbQ.isError,
    oauth: oauthError, accessTokens: tokensError,
  }), [usersQ.isError, groupsQ.isError, crbQ.isError, oauthError, tokensError]);

  const rbacAuditUnreadable = listQueries
    .filter(([name, q]) => q.isError && name !== 'groups')
    .map(([name]) => name);

  // ---- Loading skeleton ----
  const isLoading = usersLoading && users.length === 0;

  return (
    <div className="h-full overflow-auto bg-slate-950 p-6">
      <div className="max-w-content mx-auto space-y-6">
        {/* Header */}
        <PageHeader
          icon={<Fingerprint className="w-6 h-6 text-blue-500" />}
          title="Identity & Access"
          subtitle={<>Users, groups, service accounts, and RBAC{nsFilter && <span className="text-blue-400 ml-1">in {nsFilter}</span>}</>}
        />

        {/* Impersonation is announced once, by the global banner in the Shell. */}

        {failedLists.length > 0 && (
          <LoadError
            title={`Could not read ${failedLists.map(([name]) => name).join(', ')} — counts and checks that need them are unknown`}
            error={failedLists[0][1].error}
            onRetry={retryFailed}
          />
        )}

        {/* Summary header with counts */}
        <MetricGrid className="md:grid-cols-4">
          <button onClick={() => setActiveTab('users')} className={cn('bg-slate-900 rounded-lg border p-3 text-left transition-colors', activeTab === 'users' ? 'border-blue-600' : 'border-slate-800 hover:border-slate-600')}>
            <div className="text-xs text-slate-400 mb-1">Users</div>
            <div className="text-xl font-bold text-slate-100"><Count n={users.length} failed={usersQ.isError} /></div>
          </button>
          <button onClick={() => setActiveTab('groups-sa')} className={cn('bg-slate-900 rounded-lg border p-3 text-left transition-colors', activeTab === 'groups-sa' ? 'border-blue-600' : 'border-slate-800 hover:border-slate-600')}>
            <div className="text-xs text-slate-400 mb-1">Groups</div>
            <div className="text-xl font-bold text-slate-100"><Count n={groups.length} failed={groupsQ.isError} /></div>
          </button>
          <button onClick={() => setActiveTab('groups-sa')} className={cn('bg-slate-900 rounded-lg border p-3 text-left transition-colors', activeTab === 'groups-sa' ? 'border-blue-600' : 'border-slate-800 hover:border-slate-600')}>
            <div className="text-xs text-slate-400 mb-1">Service Accounts</div>
            <div className="text-xl font-bold text-slate-100"><Count n={serviceAccounts.length} failed={saQ.isError} /></div>
          </button>
          {/* Roles and bindings are counted on the RBAC tab. */}
          <button onClick={() => setActiveTab('rbac')} className={cn('bg-slate-900 rounded-lg border p-3 text-left transition-colors', activeTab === 'rbac' ? 'border-blue-600' : 'border-slate-800 hover:border-slate-600')}>
            <div className="text-xs text-slate-400 mb-1">RBAC</div>
            <div className="text-sm font-medium text-slate-300 mt-2">Roles &amp; bindings →</div>
          </button>
        </MetricGrid>

        {/* Issues banner */}
        {tooManyClusterAdmins(broadPermissions) && (
          <div className="flex items-center px-4 py-2.5 rounded-lg border bg-amber-950/30 border-amber-900">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400" />
              <span className="text-sm text-slate-200">{broadPermissions.length} subjects have cluster-admin (more than {CLUSTER_ADMIN_LIMIT}) — review below</span>
            </div>
          </div>
        )}

        {/* Loading skeleton */}
        {isLoading && (
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="bg-slate-900 rounded-lg border border-slate-800 p-3 animate-pulse">
                <div className="h-3 bg-slate-800 rounded-sm w-2/3 mb-2" />
                <div className="h-5 bg-slate-800 rounded-sm w-1/3" />
              </div>
            ))}
          </div>
        )}

        {/* Tabs + Search */}
        <div className="flex items-center gap-3">
          <div
            className="flex gap-1 bg-slate-900 rounded-lg p-1"
            role="tablist"
            aria-label="Identity tabs"
            onKeyDown={(e) => {
              const ids = TABS.map((t) => t.id);
              const idx = ids.indexOf(activeTab);
              if (e.key === 'ArrowRight') { e.preventDefault(); setActiveTab(ids[(idx + 1) % ids.length]); }
              if (e.key === 'ArrowLeft') { e.preventDefault(); setActiveTab(ids[(idx - 1 + ids.length) % ids.length]); }
            }}
          >
            {TABS.map((tab) => (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`identity-panel-${tab.id}`}
                tabIndex={activeTab === tab.id ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'px-3 py-1.5 text-xs rounded-md transition-colors flex items-center gap-1.5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-blue-500',
                  activeTab === tab.id ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200',
                )}
              >
                {activeTab === tab.id ? tab.iconActive : tab.icon}
                {tab.label}
              </button>
            ))}
          </div>
          <SearchInput label="Search users and groups" value={search} onChange={setSearch} placeholder="Search..." immediate className="flex-1 max-w-md" />
        </div>

        {/* ==================== USERS TAB ==================== */}
        {activeTab === 'users' && (
          <>
            <Card>
              <div className="px-4 py-3 border-b border-slate-800">
                <h2 className="text-sm font-semibold text-slate-100">Users (<Count n={filteredUsers.length} failed={usersQ.isError} />)</h2>
              </div>
              <div className="divide-y divide-slate-800 max-h-[500px] overflow-auto">
                {usersQ.isError ? (
                  <LoadError className="m-3" title="Users could not be loaded" error={usersQ.error} onRetry={() => { void usersQ.refetch(); }} />
                ) : filteredUsers.length === 0 ? (
                  <EmptyState icon={<User className="w-8 h-8" />} title="No users found" description="OpenShift User objects are created on first console login. Users authenticating only via CLI or API won't appear here." />
                ) : filteredUsers.map((user: K8sResourceExt) => {
                  const uRoles = userRoles.get(user.metadata.name) || [];
                  const isAdmin = uRoles.some((r) => r === 'cluster-admin');
                  const identities = user.identities || [];
                  return (
                    <div key={user.metadata.uid} className="px-4 py-3 flex items-center justify-between hover:bg-slate-800/30 transition-colors">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full bg-slate-800 flex items-center justify-center">
                          <User className="w-4 h-4 text-slate-400" />
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <button onClick={() => go(subjectUrl({ kind: 'User', name: user.metadata.name }), user.metadata.name)} className="text-sm font-medium text-blue-400 hover:text-blue-300">{user.metadata.name}</button>
                            {isAdmin && <span className="text-xs px-1.5 py-0.5 bg-red-900/50 text-red-300 rounded-sm">cluster-admin</span>}
                            {user.metadata.name === 'kube:admin' && <span className="text-xs px-1.5 py-0.5 bg-amber-900/50 text-amber-300 rounded-sm">built-in</span>}
                          </div>
                          <div className="flex items-center gap-2 mt-0.5">
                            {identities.length > 0 && <span className="text-xs text-faint">{identities[0]}</span>}
                            {uRoles.length > 0 && uRoles.length <= 3 && uRoles.map((r) => (
                              <span key={r} className="text-xs px-1 py-0.5 bg-slate-800 text-faint rounded-sm">{r}</span>
                            ))}
                            {uRoles.length > 3 && <span className="text-xs text-faint">+{uRoles.length} roles</span>}
                          </div>
                        </div>
                      </div>
                      <ImpersonateButton subject={user.metadata.name} active={impersonateUser === user.metadata.name} onImpersonate={handleImpersonate} />
                    </div>
                  );
                })}
              </div>
            </Card>

            {/* Recent Sessions */}
            {accessTokens.length > 0 && (
              <RecentSessions accessTokens={accessTokens} go={go} />
            )}

            {/* Identity & Access Audit */}
            <IdentityAudit
              users={users as K8sResource[]}
              groups={groups as K8sResource[]}
              clusterRoleBindings={clusterRoleBindings as ClusterRoleBinding[]}
              oauthConfig={oauthConfig}
              accessTokens={accessTokens as K8sResource[]}
              kubeadminStatus={kubeadminStatus}
              unreadable={identityUnreadable}
              go={go}
              addToast={addToast}
              queryClient={queryClient}
            />
          </>
        )}

        {/* ==================== GROUPS & SERVICE ACCOUNTS TAB ==================== */}
        {activeTab === 'groups-sa' && (
          <>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Groups */}
              <Card>
                <div className="px-4 py-3 border-b border-slate-800">
                  <h2 className="text-sm font-semibold text-slate-100">Groups (<Count n={filteredGroups.length} failed={groupsQ.isError} />)</h2>
                  <CreateGroupButton />
                </div>
                <div className="divide-y divide-slate-800 max-h-[500px] overflow-auto">
                  {groupsQ.isError ? (
                    <LoadError className="m-3" title="Groups could not be loaded" error={groupsQ.error} onRetry={() => { void groupsQ.refetch(); }} />
                  ) : filteredGroups.length === 0 ? (
                    <EmptyState icon={<Users className="w-8 h-8" />} title="No groups found" description="No OpenShift groups match your search." />
                  ) : filteredGroups.map((group: K8sResourceExt) => {
                    const members = group.users || [];
                    const gRoles = userRoles.get(`group:${group.metadata.name}`) || [];
                    return (
                      <div key={group.metadata.uid} className="px-4 py-3 hover:bg-slate-800/30 transition-colors">
                        <div className="flex items-center justify-between mb-1">
                          <div className="flex items-center gap-2">
                            <Shield className="w-4 h-4 text-blue-400" />
                            <button onClick={() => go(subjectUrl({ kind: 'Group', name: group.metadata.name }), group.metadata.name)} className="text-sm font-medium text-blue-400 hover:text-blue-300">{group.metadata.name}</button>
                            <span className="text-xs text-faint">{members.length} member{members.length !== 1 ? 's' : ''}</span>
                          </div>
                          {gRoles.length > 0 && (
                            <div className="flex gap-1">
                              {gRoles.slice(0, 3).map((r) => (
                                <span key={r} className="text-xs px-1.5 py-0.5 bg-blue-900/50 text-blue-300 rounded-sm">{r}</span>
                              ))}
                            </div>
                          )}
                        </div>
                        <GroupMemberControls group={group as GroupLike} />
                      </div>
                    );
                  })}
                </div>
              </Card>

              {/* Service Accounts */}
              <Card>
                <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-100">Service Accounts (application namespaces)</h2>
                  <button onClick={() => go('/r/v1~serviceaccounts', 'ServiceAccounts')} className="text-xs text-blue-400 hover:text-blue-300">View all →</button>
                </div>
                <div className="divide-y divide-slate-800 max-h-[500px] overflow-auto">
                  {saQ.isError ? (
                    <LoadError className="m-3" title="Service accounts could not be loaded" error={saQ.error} onRetry={() => { void saQ.refetch(); }} />
                  ) : appSAs.length === 0 ? (
                    <EmptyState icon={<Key className="w-8 h-8" />} title="No application service accounts" description="No non-system service accounts match your search." />
                  ) : appSAs.slice(0, 50).map((sa: K8sResourceExt) => {
                    const saName = `system:serviceaccount:${sa.metadata.namespace}:${sa.metadata.name}`;
                    const saRoles = userRoles.get(saName) || [];
                    return (
                      <div key={sa.metadata.uid} className="px-4 py-2.5 flex items-center justify-between hover:bg-slate-800/30 transition-colors">
                        <div className="flex items-center gap-3">
                          <Key className="w-4 h-4 text-slate-500" />
                          <div>
                            <button onClick={() => go(subjectUrl({ kind: 'ServiceAccount', name: sa.metadata.name, namespace: sa.metadata.namespace }), sa.metadata.name)} className="text-sm text-blue-400 hover:text-blue-300">{sa.metadata.name}</button>
                            <span className="text-xs px-1.5 py-0.5 bg-slate-800 text-slate-400 rounded-sm ml-2">{sa.metadata.namespace}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {saRoles.length > 0 && (
                            <span className="text-xs text-faint">{saRoles.length} role{saRoles.length !== 1 ? 's' : ''}</span>
                          )}
                          <ImpersonateButton subject={saName} label={`${sa.metadata.namespace}/${sa.metadata.name}`} active={impersonateUser === saName} onImpersonate={handleImpersonate} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </Card>
            </div>

            {/* SA by Namespace breakdown */}
            {!saQ.isError && <Panel title="Service Accounts by Namespace" icon={<Key className="w-4 h-4 text-blue-500" />}>
              <div className="space-y-2">
                {saByNamespace.map(([ns, count]) => (
                  <div key={ns} className="flex items-center justify-between py-1 px-2">
                    <span className="text-sm text-slate-300">{ns}</span>
                    <div className="flex items-center gap-3">
                      <div className="w-24 h-2 bg-slate-800 rounded-full overflow-hidden">
                        <div className="h-full bg-blue-500 rounded-full" style={{ width: `${(count / serviceAccounts.length) * 100}%` }} />
                      </div>
                      <span className="text-xs text-slate-400 font-mono w-6 text-right">{count}</span>
                    </div>
                  </div>
                ))}
              </div>
            </Panel>}
          </>
        )}

        {/* ==================== RBAC TAB ==================== */}
        {activeTab === 'rbac' && (
          <>
            {/* Who can: subjects with the binding chain behind each */}
            <Card className="p-4">
              <WhoCanPanel namespaces={namespaces as Namespace[]} />
            </Card>

            {/* Stat cards */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <button onClick={() => go('/r/rbac.authorization.k8s.io~v1~clusterroles', 'ClusterRoles')} className="bg-slate-900 rounded-lg border border-slate-800 p-3 text-left hover:border-slate-600 transition-colors">
                <div className="text-xs text-slate-400 mb-1">Cluster Roles</div>
                <div className="text-xl font-bold text-slate-100"><Count n={clusterRoles.length} failed={clusterRolesQ.isError} /></div>
              </button>
              <button onClick={() => go('/r/rbac.authorization.k8s.io~v1~clusterrolebindings', 'ClusterRoleBindings')} className="bg-slate-900 rounded-lg border border-slate-800 p-3 text-left hover:border-slate-600 transition-colors">
                <div className="text-xs text-slate-400 mb-1">Cluster Bindings</div>
                <div className="text-xl font-bold text-slate-100"><Count n={clusterRoleBindings.length} failed={crbQ.isError} /></div>
              </button>
              <button onClick={() => go('/r/rbac.authorization.k8s.io~v1~roles', 'Roles')} className="bg-slate-900 rounded-lg border border-slate-800 p-3 text-left hover:border-slate-600 transition-colors">
                <div className="text-xs text-slate-400 mb-1">Roles</div>
                <div className="text-xl font-bold text-slate-100"><Count n={roles.length} failed={rolesQ.isError} /></div>
              </button>
              <button onClick={() => go('/r/rbac.authorization.k8s.io~v1~rolebindings', 'RoleBindings')} className="bg-slate-900 rounded-lg border border-slate-800 p-3 text-left hover:border-slate-600 transition-colors">
                <div className="text-xs text-slate-400 mb-1">Role Bindings</div>
                <div className="text-xl font-bold text-slate-100"><Count n={roleBindings.length} failed={rbQ.isError} /></div>
              </button>
            </div>

            {/* RBAC Health Audit — every check reads these lists; with one
                missing, a check would pass on data it never saw. */}
            {rbacAuditUnreadable.length > 0 ? (
              <LoadError
                title={`RBAC Health Audit could not run — ${rbacAuditUnreadable.join(', ')} could not be read`}
                onRetry={retryFailed}
              />
            ) : <RBACHealthAudit
              clusterRoles={clusterRoles as ClusterRole[]}
              clusterRoleBindings={clusterRoleBindings as ClusterRoleBinding[]}
              roles={roles as Role[]}
              roleBindings={roleBindings as RoleBinding[]}
              serviceAccounts={serviceAccounts as ServiceAccount[]}
              namespaces={namespaces as Namespace[]}
              users={users}
              go={go}
            />}

            {/* Grant / revoke / who-can */}
            <AccessPanel
              clusterRoles={clusterRoles as ClusterRole[]}
              roles={roles as Role[]}
              namespaces={namespaces as Namespace[]}
              clusterRoleBindings={clusterRoleBindings as ClusterRoleBinding[]}
              roleBindings={roleBindings as RoleBinding[]}
              bindingsError={crbQ.isError ? crbQ.error ?? true : rbQ.isError ? rbQ.error ?? true : undefined}
              onRetryBindings={() => { if (crbQ.isError) void crbQ.refetch(); if (rbQ.isError) void rbQ.refetch(); }}
            />

            {/* RBAC changes: the agent's observed history (edits, SCCs, webhooks, with
                diff and restore); creation times only when the agent has none. */}
            <RbacChangeHistory fallback={
              <RecentRBACChanges
                clusterRoleBindings={clusterRoleBindings as ClusterRoleBinding[]}
                roleBindings={roleBindings as RoleBinding[]}
                go={go}
              />
            } />

            {/* Cluster Admin subjects */}
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <Panel title={`Cluster Admin Subjects (${crbQ.isError ? '—' : broadPermissions.length})`} icon={<AlertTriangle className="w-4 h-4 text-amber-500" />}>
                {crbQ.isError ? (
                  <LoadError title="Cluster role bindings could not be read — cluster-admin holders are unknown" error={crbQ.error} onRetry={() => { void crbQ.refetch(); }} />
                ) : broadPermissions.length === 0 ? (
                  <EmptyState icon={<Shield className="w-8 h-8" />} title="No cluster-admin bindings" description="No subjects have cluster-admin privileges." className="py-6" />
                ) : (
                  <div className="space-y-1 max-h-64 overflow-auto">
                    {broadPermissions.slice(0, 15).map((s) => (
                      <div key={`${s.kind}:${s.namespace || ''}:${s.name}:${s.binding}`} className="flex items-center justify-between py-1.5 px-2 rounded-sm hover:bg-slate-800/50">
                        <div className="flex items-center gap-2">
                          {s.kind === 'ServiceAccount' ? <Key className="w-3.5 h-3.5 text-teal-400" /> :
                           s.kind === 'User' ? <Users className="w-3.5 h-3.5 text-blue-400" /> :
                           <Lock className="w-3.5 h-3.5 text-indigo-400" />}
                          <button onClick={() => go(subjectUrl(s), s.name)} className="text-sm text-blue-400 hover:text-blue-300">{s.name}</button>
                          <span className="text-xs text-faint">{s.kind}</span>
                        </div>
                        <span className="flex items-center gap-1 text-xs text-faint">via {s.binding}
                          {crbByName.get(s.binding) && (
                            <RevokeBindingButton binding={{
                              kind: 'ClusterRoleBinding', name: s.binding, uid: crbByName.get(s.binding)!.metadata.uid,
                              roleRef: { kind: 'ClusterRole', name: 'cluster-admin' }, subjects: crbByName.get(s.binding)!.subjects || [],
                            }} />
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </Panel>

            </div>
          </>
        )}

        {/* ==================== SIGN-IN TAB ==================== */}
        {activeTab === 'signin' && <SignInTab />}

        {/* Quick links */}
        <Card className="p-4">
          <h3 className="text-xs font-semibold text-faint uppercase tracking-wider mb-3">Related Resources</h3>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
            {[
              { label: 'ClusterRoles', path: '/r/rbac.authorization.k8s.io~v1~clusterroles' },
              { label: 'ClusterRoleBindings', path: '/r/rbac.authorization.k8s.io~v1~clusterrolebindings' },
              { label: 'Roles', path: '/r/rbac.authorization.k8s.io~v1~roles' },
              { label: 'RoleBindings', path: '/r/rbac.authorization.k8s.io~v1~rolebindings' },
            ].map((item) => (
              <button key={item.label} onClick={() => go(item.path, item.label)}
                className="flex items-center justify-between px-3 py-2 rounded-sm hover:bg-slate-800/50 text-left transition-colors">
                <span className="text-sm text-slate-300">{item.label}</span>
                <ArrowRight className="w-3 h-3 text-slate-600" />
              </button>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
