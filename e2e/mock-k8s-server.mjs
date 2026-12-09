/**
 * Lightweight mock K8s API server for integration tests.
 * Returns static JSON responses for common K8s API paths.
 */

import { createServer } from 'http';

const NODES = {
  kind: 'NodeList', apiVersion: 'v1',
  items: [
    { apiVersion: 'v1', kind: 'Node', metadata: { name: 'worker-1', uid: 'n1', creationTimestamp: '2026-01-01T00:00:00Z', labels: { 'node-role.kubernetes.io/worker': '' } }, status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { cpu: '4', memory: '16Gi' } } },
    { apiVersion: 'v1', kind: 'Node', metadata: { name: 'worker-2', uid: 'n2', creationTimestamp: '2026-01-01T00:00:00Z', labels: { 'node-role.kubernetes.io/worker': '' } }, status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { cpu: '4', memory: '16Gi' } } },
    { apiVersion: 'v1', kind: 'Node', metadata: { name: 'master-1', uid: 'n3', creationTimestamp: '2026-01-01T00:00:00Z', labels: { 'node-role.kubernetes.io/master': '' } }, status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { cpu: '8', memory: '32Gi' } } },
  ],
};

const PODS = {
  kind: 'PodList', apiVersion: 'v1',
  items: [
    { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'nginx-abc12', namespace: 'default', uid: 'p1', creationTimestamp: '2026-03-01T10:00:00Z', labels: { app: 'nginx' } }, spec: { nodeName: 'worker-1', containers: [{ name: 'nginx', image: 'nginx:1.25', ports: [{ name: 'http', containerPort: 80 }] }] }, status: { phase: 'Running', containerStatuses: [{ name: 'nginx', ready: true, restartCount: 0, state: { running: {} } }] } },
    { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'api-xyz99', namespace: 'backend', uid: 'p2', creationTimestamp: '2026-03-01T10:00:00Z', labels: { app: 'api' } }, spec: { containers: [{ name: 'api', image: 'api:latest' }] }, status: { phase: 'Running', containerStatuses: [{ name: 'api', ready: true, restartCount: 0, state: { running: {} } }] } },
  ],
};

const DEPLOYMENTS = {
  kind: 'DeploymentList', apiVersion: 'apps/v1',
  items: [
    { apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'nginx', namespace: 'default', uid: 'd1', creationTimestamp: '2026-01-15T00:00:00Z' }, spec: { replicas: 2, selector: { matchLabels: { app: 'nginx' } } }, status: { replicas: 2, readyReplicas: 2, availableReplicas: 2, conditions: [{ type: 'Available', status: 'True' }] } },
  ],
};

const NAMESPACES = {
  kind: 'NamespaceList', apiVersion: 'v1',
  items: [
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'default', uid: 'ns1' }, status: { phase: 'Active' } },
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'backend', uid: 'ns2' }, status: { phase: 'Active' } },
    { apiVersion: 'v1', kind: 'Namespace', metadata: { name: 'kube-system', uid: 'ns3' }, status: { phase: 'Active' } },
  ],
};

const CLUSTER_VERSION = {
  apiVersion: 'config.openshift.io/v1', kind: 'ClusterVersion',
  metadata: { name: 'version' },
  spec: { channel: 'stable-4.16' },
  status: { desired: { version: '4.16.5' }, history: [{ state: 'Completed', version: '4.16.5' }], conditions: [{ type: 'Available', status: 'True' }] },
};

const INFRASTRUCTURE = {
  apiVersion: 'config.openshift.io/v1', kind: 'Infrastructure',
  metadata: { name: 'cluster' },
  status: { controlPlaneTopology: 'HighlyAvailable', platform: 'AWS', infrastructureName: 'pulse-test' },
};

const EMPTY_LIST = { kind: 'List', apiVersion: 'v1', items: [] };

// One app reachable end to end (Route → Service → endpoints → pod) and one volume,
// so the Route, PVC and Node pages have something real to show.
const SERVICES = {
  kind: 'ServiceList', apiVersion: 'v1',
  items: [{ apiVersion: 'v1', kind: 'Service', metadata: { name: 'nginx', namespace: 'default', uid: 's1', resourceVersion: '5' }, spec: { selector: { app: 'nginx' }, ports: [{ name: 'http', port: 80, targetPort: 80 }] } }],
};
const ENDPOINT_SLICES = {
  kind: 'EndpointSliceList', apiVersion: 'discovery.k8s.io/v1',
  items: [{ apiVersion: 'discovery.k8s.io/v1', kind: 'EndpointSlice', metadata: { name: 'nginx-abcde', namespace: 'default', labels: { 'kubernetes.io/service-name': 'nginx' } }, endpoints: [{ addresses: ['10.128.0.10'], conditions: { ready: true } }], ports: [{ name: 'http', port: 80 }] }],
};
const OPENSHIFT_ROUTES = {
  kind: 'RouteList', apiVersion: 'route.openshift.io/v1',
  items: [{ apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: { name: 'web', namespace: 'default', uid: 'rt1', resourceVersion: '3' }, spec: { host: 'web-default.apps.example.com', to: { kind: 'Service', name: 'nginx' }, port: { targetPort: 'http' } }, status: { ingress: [{ routerName: 'default', conditions: [{ type: 'Admitted', status: 'True' }] }] } }],
};
const PVCS = {
  kind: 'PersistentVolumeClaimList', apiVersion: 'v1',
  items: [{ apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name: 'data-0', namespace: 'default', uid: 'pvc1', resourceVersion: '9' }, spec: { storageClassName: 'gp3-csi', volumeName: 'pv-data-0', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '10Gi' } } }, status: { phase: 'Bound', capacity: { storage: '10Gi' } } }],
};
const PVS = {
  kind: 'PersistentVolumeList', apiVersion: 'v1',
  items: [{ apiVersion: 'v1', kind: 'PersistentVolume', metadata: { name: 'pv-data-0', uid: 'pv1' }, spec: { csi: { driver: 'ebs.csi.aws.com', volumeHandle: 'vol-1' }, capacity: { storage: '10Gi' }, claimRef: { namespace: 'default', name: 'data-0' } }, status: { phase: 'Bound' } }],
};
const GB = 1e9;
function statsSummary(node) {
  const mine = PODS.items.filter((p) => p.spec.nodeName === node);
  return {
    node: { nodeName: node, fs: { usedBytes: 61 * GB, capacityBytes: 120 * GB }, runtime: { imageFs: { usedBytes: 40 * GB, capacityBytes: 120 * GB } }, memory: { workingSetBytes: 6 * 1024 ** 3 }, cpu: { usageNanoCores: 900e6 } },
    pods: mine.map((p) => ({
      podRef: { name: p.metadata.name, namespace: p.metadata.namespace, uid: p.metadata.uid },
      cpu: { usageNanoCores: 50e6 }, memory: { workingSetBytes: 200e6 },
      containers: p.spec.containers.map((c) => ({ name: c.name, rootfs: { usedBytes: 0.1 * GB }, logs: { usedBytes: 0.05 * GB } })),
      volume: [], 'ephemeral-storage': { usedBytes: 0.15 * GB },
    })),
  };
}

const ROUTES = {
  '/api/v1/nodes': NODES,
  '/api/v1/pods': PODS,
  '/api/v1/namespaces': NAMESPACES,
  '/api/v1/events': EMPTY_LIST,
  '/api/v1/services': SERVICES,
  '/api/v1/persistentvolumes': PVS,
  '/apis/discovery.k8s.io/v1/endpointslices': ENDPOINT_SLICES,
  '/api/v1/persistentvolumeclaims': PVCS,
  '/api/v1/resourcequotas': EMPTY_LIST,
  '/api/v1/secrets': EMPTY_LIST,
  '/api/v1/configmaps': EMPTY_LIST,
  '/apis/apps/v1/deployments': DEPLOYMENTS,
  '/apis/apps/v1/statefulsets': EMPTY_LIST,
  '/apis/apps/v1/daemonsets': EMPTY_LIST,
  '/apis/batch/v1/jobs': EMPTY_LIST,
  '/apis/batch/v1/cronjobs': EMPTY_LIST,
  '/apis/networking.k8s.io/v1/networkpolicies': EMPTY_LIST,
  '/apis/networking.k8s.io/v1/ingresses': EMPTY_LIST,
  '/apis/storage.k8s.io/v1/storageclasses': EMPTY_LIST,
  '/apis/rbac.authorization.k8s.io/v1/clusterroles': EMPTY_LIST,
  '/apis/rbac.authorization.k8s.io/v1/clusterrolebindings': EMPTY_LIST,
  '/apis/rbac.authorization.k8s.io/v1/roles': EMPTY_LIST,
  '/apis/rbac.authorization.k8s.io/v1/rolebindings': EMPTY_LIST,
  '/apis/config.openshift.io/v1/clusterversions/version': CLUSTER_VERSION,
  '/apis/config.openshift.io/v1/infrastructures/cluster': INFRASTRUCTURE,
  '/apis/config.openshift.io/v1/clusteroperators': EMPTY_LIST,
  '/apis/route.openshift.io/v1/routes': OPENSHIFT_ROUTES,
  '/apis/build.openshift.io/v1/builds': EMPTY_LIST,
  '/apis/build.openshift.io/v1/buildconfigs': EMPTY_LIST,
  '/apis/image.openshift.io/v1/imagestreams': EMPTY_LIST,
  '/apis/machine.openshift.io/v1beta1/machines': EMPTY_LIST,
  '/apis/machine.openshift.io/v1beta1/machinesets': EMPTY_LIST,
};

// API discovery endpoints
const API_GROUPS = {
  kind: 'APIGroupList', apiVersion: 'v1',
  groups: [
    { name: 'apps', versions: [{ groupVersion: 'apps/v1', version: 'v1' }], preferredVersion: { groupVersion: 'apps/v1', version: 'v1' } },
    { name: 'batch', versions: [{ groupVersion: 'batch/v1', version: 'v1' }], preferredVersion: { groupVersion: 'batch/v1', version: 'v1' } },
  ],
};

// /api/v1/namespaces/{ns}/{plural}[/{name}[/{subresource}]] and the /apis/{group}/{version} form
const NS_PATH_RE = /^(\/apis?\/[^/]+(?:\/[^/]+)?)\/namespaces\/([^/]+)\/([^/]+)(?:\/([^/]+))?(?:\/([^/]+))?$/;
// /api/v1/{plural}/{name} and /apis/{group}/{version}/{plural}/{name} (cluster-scoped single object)
const CLUSTER_OBJECT_RE = /^(\/api\/v1|\/apis\/[^/]+\/[^/]+)\/([^/]+)\/([^/]+)$/;

function notFound(plural, name) {
  return { kind: 'Status', apiVersion: 'v1', status: 'Failure', reason: 'NotFound', code: 404, message: `${plural} "${name}" not found` };
}

/**
 * Resolve a GET the way the API server would. Single-object reads return the
 * object (or a 404 Status), not a list: detail pages read `metadata`/`spec`
 * off the response and crashed on the empty list this mock used to return.
 * Returns [status, body], or [status, body, 'text/plain'] for logs.
 */
function resolve(routePath) {
  if (ROUTES[routePath]) return [200, ROUTES[routePath]];
  if (routePath === '/apis') return [200, API_GROUPS];
  if (routePath === '/api/v1') return [200, { kind: 'APIResourceList', groupVersion: 'v1', resources: [] }];

  // The kubelet through the API server's node proxy: stats summary and journal.
  const proxy = routePath.match(/^\/api\/v1\/nodes\/([^/]+)\/proxy\/(.+)$/);
  if (proxy) {
    const [, node, rest] = proxy;
    if (!NODES.items.some((n) => n.metadata.name === node)) return [404, notFound('nodes', node)];
    if (rest === 'stats/summary') return [200, statsSummary(node)];
    if (rest.startsWith('logs/')) return [200, `Dec 09 10:00:00 ${node} kubenswrapper[2211]: I1209 kubelet started\n`, 'text/plain'];
    return [404, notFound('proxy', rest)];
  }

  const ns = routePath.match(NS_PATH_RE);
  if (ns) {
    const [, base, namespace, plural, name, sub] = ns;
    const list = ROUTES[`${base}/${plural}`];
    if (!name) {
      // A namespaced list holds only that namespace's objects.
      return [200, list ? { ...list, items: list.items.filter((i) => i.metadata.namespace === namespace) } : EMPTY_LIST];
    }
    if (sub === 'log') return [200, '2026-03-01T10:00:00Z started\n', 'text/plain'];
    const item = list?.items.find((i) => i.metadata.name === name && i.metadata.namespace === namespace);
    return item ? [200, item] : [404, notFound(plural, name)];
  }

  const one = routePath.match(CLUSTER_OBJECT_RE);
  if (one) {
    const [, base, plural, name] = one;
    // A kind this mock does not list has no objects to return: 404, as the API server would.
    const item = ROUTES[`${base}/${plural}`]?.items?.find((i) => i.metadata.name === name && !i.metadata.namespace);
    return item ? [200, item] : [404, notFound(plural, name)];
  }

  // Unknown paths: empty list (graceful degradation)
  return [200, EMPTY_LIST];
}

const server = createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const routePath = url.pathname.replace(/\/$/, '') || '/';
  const [status, body, contentType = 'application/json'] = resolve(routePath);
  res.writeHead(status, { 'Content-Type': contentType, 'Access-Control-Allow-Origin': '*' });
  res.end(contentType === 'application/json' ? JSON.stringify(body) : body);
});

const PORT = parseInt(process.env.PORT || '8001', 10);
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Mock K8s API server listening on :${PORT}`);
  console.log(`Serving ${Object.keys(ROUTES).length} API routes`);
});
