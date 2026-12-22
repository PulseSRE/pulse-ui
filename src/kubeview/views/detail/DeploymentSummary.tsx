import { PodRow, podHealthCounts } from '../../components/workloads/PodRow';
import React from 'react';
import { formatAge } from '../../engine/format';
import { cn } from '@/lib/utils';
import {
  Box, CheckCircle, XCircle, AlertCircle, Clock,
  ArrowRight, Image, Loader2,
} from 'lucide-react';
import type { K8sResource } from '../../engine/renderers';
import type { Deployment, Pod, Container, ContainerPort, ContainerStatus } from '../../engine/types';
import { Card } from '../../components/primitives/Card';
import { MetricGrid } from '../../components/primitives/MetricGrid';

interface DeploymentSummaryProps {
  resource: K8sResource;
  managedPods: K8sResource[];
  go: (path: string, title: string) => void;
}

export function DeploymentSummary({ resource, managedPods, go }: DeploymentSummaryProps) {
  const spec = resource.spec as Deployment['spec'];
  const status = (resource.status as Deployment['status']) || {};
  const ns = resource.metadata.namespace;

  const replicas = spec?.replicas ?? 0;
  const readyReplicas = status.readyReplicas ?? 0;
  const updatedReplicas = status.updatedReplicas ?? 0;
  const availableReplicas = status.availableReplicas ?? 0;
  const unavailableReplicas = status.unavailableReplicas ?? 0;
  const strategy = spec?.strategy?.type || 'RollingUpdate';
  const maxUnavailable = spec?.strategy?.rollingUpdate?.maxUnavailable ?? '25%';
  const maxSurge = spec?.strategy?.rollingUpdate?.maxSurge ?? '25%';
  const containers: Container[] = spec?.template?.spec?.containers || [];
  const selector = spec?.selector?.matchLabels || {};
  const generation = resource.metadata.generation;
  const observedGeneration = status.observedGeneration;
  const isProgressing = generation !== observedGeneration;

  // Pod status breakdown
  const podHealth = React.useMemo(() => podHealthCounts(managedPods), [managedPods]);

  const allHealthy = readyReplicas === replicas && replicas > 0 && unavailableReplicas === 0;

  // Age
  const age = formatAge(resource.metadata.creationTimestamp);

  return (
    <div className="space-y-4">
      {/* Status cards row */}
      <MetricGrid>
        {/* Replicas */}
        <div className={cn(
          'bg-slate-900 rounded-lg border p-3',
          allHealthy ? 'border-green-800/50' : unavailableReplicas > 0 ? 'border-red-800/50' : 'border-slate-800'
        )}>
          <div className="flex items-center justify-between mb-1">
            <span className="text-xs text-slate-400">Replicas</span>
            {allHealthy ? <CheckCircle className="w-3.5 h-3.5 text-green-500" /> :
             isProgressing ? <Loader2 className="w-3.5 h-3.5 text-blue-400 animate-spin" /> :
             <AlertCircle className="w-3.5 h-3.5 text-amber-500" />}
          </div>
          <div className="flex items-baseline gap-1">
            <span className={cn('text-2xl font-bold', allHealthy ? 'text-green-400' : 'text-slate-100')}>{readyReplicas}</span>
            <span className="text-sm text-faint">/ {replicas}</span>
          </div>
          <div className="text-xs text-faint mt-1">
            {updatedReplicas} updated, {availableReplicas} available
          </div>
        </div>

        {/* Strategy */}
        <Card className="p-3">
          <div className="text-xs text-slate-400 mb-1">Strategy</div>
          <div className="text-lg font-bold text-slate-100">{strategy}</div>
          {strategy === 'RollingUpdate' && (
            <div className="text-xs text-faint mt-1">
              surge {maxSurge}, unavail {maxUnavailable}
            </div>
          )}
        </Card>

        {/* Containers */}
        <Card className="p-3">
          <div className="text-xs text-slate-400 mb-1">Containers</div>
          <div className="text-lg font-bold text-slate-100">{containers.length}</div>
          <div className="text-xs text-faint mt-1 truncate">
            {containers.map(c => c.name).join(', ')}
          </div>
        </Card>

        {/* Age */}
        <Card className="p-3">
          <div className="text-xs text-slate-400 mb-1">Age</div>
          <div className="text-lg font-bold text-slate-100">{age}</div>
          <div className="text-xs text-faint mt-1">
            Gen {generation}{observedGeneration !== generation ? ` (observed: ${observedGeneration})` : ''}
          </div>
        </Card>
      </MetricGrid>

      {/* Container images row */}
      <Card>
        <div className="px-4 py-2.5 border-b border-slate-800">
          <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">Container Images</h3>
        </div>
        <div className="divide-y divide-slate-800">
          {containers.map((c) => {
            return (
              <div key={c.name} className="px-4 py-2.5 flex items-center gap-4">
                <Image className="w-4 h-4 text-blue-400 shrink-0" />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-slate-200">{c.name}</span>
                    {c.ports && (
                      <span className="text-xs text-faint">
                        :{(c.ports as ContainerPort[]).map(p => p.containerPort).join(', ')}
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400 font-mono truncate mt-0.5">{c.image}</div>
                </div>
                {/* Limits and probes are checked in the Workload Audit below; not repeated per container. */}
              </div>
            );
          })}
        </div>
      </Card>

      {/* Pods breakdown */}
      <Card>
        <div className="px-4 py-2.5 border-b border-slate-800 flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider flex items-center gap-2">
            <Box className="w-3.5 h-3.5 text-blue-400" />
            Pods ({managedPods.length})
          </h3>
          <div className="flex items-center gap-3 text-xs">
            {podHealth.map((h) => <span key={h.label} className={h.className}>{h.count} {h.label}</span>)}
          </div>
        </div>
        <div className="divide-y divide-slate-800">
          {managedPods.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-faint">No pods found</div>
          ) : (
            managedPods.map((pod) => (
              <PodRow
                key={pod.metadata.uid}
                pod={pod}
                onOpen={() => go(`/r/v1~pods/${pod.metadata.namespace}/${pod.metadata.name}`, pod.metadata.name)}
              />
            ))
          )}
        </div>
      </Card>

      {/* Selector */}
      {Object.keys(selector).length > 0 && (
        <Card className="px-4 py-3">
          <h3 className="text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">Selector</h3>
          <div className="flex flex-wrap gap-2">
            {Object.entries(selector).map(([k, v]) => (
              <span key={k} className="text-xs font-mono px-2 py-1 bg-slate-800 text-slate-300 rounded-sm">
                {k}={v as string}
              </span>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
