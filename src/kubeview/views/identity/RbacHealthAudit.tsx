import React from 'react';
import { User } from 'lucide-react';
import type { K8sResource } from '../../engine/renderers';
import type { ClusterRole, ClusterRoleBinding, Role, RoleBinding, ServiceAccount, Namespace } from '../../engine/types';
import type { AuditCheck, AuditItem } from '../../components/audit/types';
import { HealthAuditPanel } from '../../components/audit/HealthAuditPanel';
import { isPlatformNamespace } from '../../engine/platformNamespaces';

export function RBACHealthAudit({
  clusterRoles, clusterRoleBindings, roles, roleBindings,
  serviceAccounts, namespaces, users, go,
}: {
  clusterRoles: ClusterRole[]; clusterRoleBindings: ClusterRoleBinding[];
  roles: Role[]; roleBindings: RoleBinding[];
  serviceAccounts: ServiceAccount[]; namespaces: Namespace[];
  users: K8sResource[]; go: (path: string, title: string) => void;
}) {
  const isSystemNS = (ns: string) => isPlatformNamespace(ns);
  const isSystemRole = (roleName: string) =>
    roleName.startsWith('system:') || roleName.startsWith('openshift:') || roleName.includes(':kube-');

  const checks: AuditCheck[] = React.useMemo(() => {
    const allChecks: AuditCheck[] = [];
    const userNamespaces = namespaces.filter((ns) => !isSystemNS(ns.metadata?.name || ''));
    const userRoleBindings = roleBindings.filter((rb) => !isSystemNS(rb.metadata?.namespace || ''));
    const existingUsers = new Set(users.map((u) => u.metadata?.name).filter(Boolean));

    // 1. Default ServiceAccount privileges
    const defaultSAIssues = userNamespaces.map((ns) => {
      const nsName = ns.metadata.name;
      const defaultSA = serviceAccounts.find((sa) => sa.metadata.namespace === nsName && sa.metadata.name === 'default');
      if (!defaultSA) return null;
      const badBindings = userRoleBindings.filter((rb) => {
        if (rb.metadata.namespace !== nsName) return false;
        const roleRef = rb.roleRef?.name || '';
        if (roleRef !== 'cluster-admin' && roleRef !== 'admin') return false;
        return (rb.subjects || []).some((s) => s.kind === 'ServiceAccount' && s.name === 'default');
      });
      return badBindings.length > 0 ? { namespace: nsName, bindings: badBindings } : null;
    }).filter((x): x is NonNullable<typeof x> => x !== null);

    allChecks.push({
      id: 'default-sa',
      title: 'Default ServiceAccount Privileges',
      description: 'Default ServiceAccounts should not have cluster-admin or admin roles',
      why: 'Every pod that doesn\'t specify a serviceAccountName uses the "default" SA. Granting it elevated privileges means any pod in the namespace inherits those permissions, which violates least privilege.',
      passing: userNamespaces.filter((ns) => !defaultSAIssues.some((issue) => issue.namespace === ns.metadata.name)),
      failing: defaultSAIssues.map((issue) => ({ metadata: { name: issue.namespace, namespace: issue.namespace }, bindings: issue.bindings })),
      yamlExample: `# Instead of binding default SA, create a dedicated SA:
apiVersion: v1
kind: ServiceAccount
metadata:
  name: my-app-sa
  namespace: my-namespace
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: my-app-admin
  namespace: my-namespace
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: admin
subjects:
- kind: ServiceAccount
  name: my-app-sa    # NOT default
  namespace: my-namespace`,
    });

    // 2. Overprivileged RoleBindings
    const overPrivileged = userRoleBindings.filter((rb) => rb.roleRef?.name === 'cluster-admin');
    allChecks.push({
      id: 'overprivileged-bindings',
      title: 'Overprivileged RoleBindings',
      description: 'RoleBindings should not grant cluster-admin in non-system namespaces',
      why: 'cluster-admin grants full cluster access, including reading secrets in all namespaces and modifying cluster resources. Namespace-scoped RoleBindings should use roles like "admin" or "edit" instead.',
      passing: userRoleBindings.filter((rb) => !overPrivileged.includes(rb)),
      failing: overPrivileged,
      yamlExample: `# Use namespace-scoped roles instead:
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: my-app-admin
  namespace: my-namespace
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: admin    # NOT cluster-admin
subjects:
- kind: User
  name: developer@example.com`,
    });

    // 3. Wildcard rules in ClusterRoles
    const userClusterRoles = clusterRoles.filter((cr) => !isSystemRole(cr.metadata?.name || ''));
    const wildcardRoles = userClusterRoles.filter((cr) => {
      const rules = cr.rules || [];
      return rules.some((rule) => {
        const resources = rule.resources || [];
        const verbs = rule.verbs || [];
        return resources.includes('*') || verbs.includes('*');
      });
    });
    allChecks.push({
      id: 'wildcard-rules',
      title: 'Wildcard Rules in ClusterRoles',
      description: 'ClusterRoles should avoid wildcard (*) in resources or verbs',
      why: 'Wildcard permissions grant access to all current and future resources/actions, making it impossible to audit what a role can do. Explicit permissions are more secure and maintainable.',
      passing: userClusterRoles.filter((cr) => !wildcardRoles.includes(cr)),
      failing: wildcardRoles,
      yamlExample: `# Instead of wildcards:
rules:
- apiGroups: ["apps"]
  resources: ["deployments", "statefulsets"]    # NOT ["*"]
  verbs: ["get", "list", "watch", "update"]      # NOT ["*"]`,
    });

    // 4. Stale RoleBindings
    const allBoundUsers = new Set<string>();
    for (const rb of userRoleBindings) {
      for (const s of rb.subjects || []) {
        if (s.kind === 'User' && s.name && !s.name.startsWith('system:')) allBoundUsers.add(s.name);
      }
    }
    const staleUsers = [...allBoundUsers].filter((u) => !existingUsers.has(u));
    const staleBindings = staleUsers.length > 0 ? userRoleBindings.filter((rb) => {
      return (rb.subjects || []).some((s) => s.kind === 'User' && staleUsers.includes(s.name));
    }) : [];
    allChecks.push({
      id: 'stale-bindings',
      title: 'Stale RoleBindings',
      description: 'RoleBindings referencing users who have never logged in or were removed',
      why: 'On OpenShift, User objects are created on first login. Bindings to users without User objects may be pre-provisioned (valid) or stale. Review these to ensure they are intentional.',
      passing: userRoleBindings.filter((rb) => !staleBindings.includes(rb)),
      failing: staleBindings,
      yamlExample: `# Identify stale bindings:
# 1. List users: oc get users
# 2. Check RoleBinding subjects
# 3. Delete orphaned bindings:
oc delete rolebinding <name> -n <namespace>`,
    });

    // 5. Namespace isolation
    const namespacesWithBindings = new Set(userRoleBindings.map((rb) => rb.metadata?.namespace).filter(Boolean));
    const isolatedNamespaces = userNamespaces.filter((ns) => !namespacesWithBindings.has(ns.metadata.name));
    allChecks.push({
      id: 'namespace-isolation',
      title: 'Namespace Isolation',
      description: 'User namespaces should have at least one RoleBinding for access control',
      why: 'Namespaces with no RoleBindings have no explicit access control, relying only on cluster-wide permissions. This makes it unclear who can access what and prevents proper multi-tenancy.',
      passing: userNamespaces.filter((ns) => namespacesWithBindings.has(ns.metadata.name)),
      failing: isolatedNamespaces,
      yamlExample: `# Grant namespace access:
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata:
  name: developers
  namespace: my-namespace
roleRef:
  apiGroup: rbac.authorization.k8s.io
  kind: ClusterRole
  name: edit
subjects:
- kind: Group
  name: developers
  apiGroup: rbac.authorization.k8s.io`,
    });

    // 6. ServiceAccount token automount
    const privilegedSAs = serviceAccounts.filter((sa) => {
      const ns = sa.metadata?.namespace || '';
      if (isSystemNS(ns)) return false;
      const automount = sa.automountServiceAccountToken !== false;
      if (!automount) return false;
      const saName = sa.metadata?.name || '';
      const hasElevated = [...roleBindings, ...clusterRoleBindings].some((binding) => {
        const roleRef = binding.roleRef?.name || '';
        if (roleRef !== 'cluster-admin' && roleRef !== 'admin') return false;
        return (binding.subjects || []).some((s) =>
          s.kind === 'ServiceAccount' && s.name === saName && (!s.namespace || s.namespace === ns)
        );
      });
      return hasElevated;
    });
    const safeSAs = serviceAccounts.filter((sa) => !privilegedSAs.includes(sa) && !isSystemNS(sa.metadata?.namespace || ''));
    allChecks.push({
      id: 'sa-automount',
      title: 'ServiceAccount Token Automount',
      description: 'ServiceAccounts with elevated privileges should disable automountServiceAccountToken',
      why: 'When automountServiceAccountToken is true (default), the SA token is automatically mounted into every pod. If a pod is compromised, the attacker gains the SA\'s permissions. Disable automount unless the pod needs to call the Kubernetes API.',
      passing: safeSAs,
      failing: privilegedSAs,
      yamlExample: `apiVersion: v1
kind: ServiceAccount
metadata:
  name: privileged-sa
  namespace: my-namespace
automountServiceAccountToken: false    # Disable unless needed
---
# For pods that need API access, opt in explicitly:
apiVersion: v1
kind: Pod
metadata:
  name: api-client
spec:
  serviceAccountName: privileged-sa
  automountServiceAccountToken: true    # Explicit opt-in`,
    });

    return allChecks;
  }, [clusterRoles, clusterRoleBindings, roleBindings, serviceAccounts, namespaces, users]);

  const handleNavigate = React.useCallback((check: AuditCheck, item: AuditItem) => {
    const name = item.metadata?.name || '';
    const ns = item.metadata?.namespace || '';
    const path = check.id === 'default-sa' || check.id === 'namespace-isolation'
      ? `/r/v1~namespaces/_/${name}`
      : check.id === 'wildcard-rules'
      ? `/yaml/rbac.authorization.k8s.io~v1~clusterroles/_/${name}`
      : check.id === 'sa-automount'
      // Failing items here are ServiceAccounts, not RoleBindings.
      ? `/r/v1~serviceaccounts/${ns}/${name}`
      : `/yaml/rbac.authorization.k8s.io~v1~rolebindings/${ns}/${name}`;
    go(path, name);
  }, [go]);

  return (
    <HealthAuditPanel
      checks={checks}
      title="RBAC Health Audit"
      iconColorClass="text-blue-400"
      onNavigateItem={handleNavigate}
      navigateLabel={() => 'View'}
      maxFailingItems={15}
    />
  );
}
