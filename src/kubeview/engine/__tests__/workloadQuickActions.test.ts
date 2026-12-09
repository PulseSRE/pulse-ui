/**
 * Change image and Autoscale write builders: the image reference rules, the
 * guarded JSON Patch, and the HPA they create.
 */
import { describe, it, expect } from 'vitest';
import {
  changeImage, containersWithoutCpuRequest, createHpa, imageRefWarning, templateContainers, validateImageRef,
} from '../workloadActions';
import type { K8sResource } from '../renderers';

const dep = {
  apiVersion: 'apps/v1', kind: 'Deployment',
  metadata: { name: 'web', namespace: 'shop', resourceVersion: '41' },
  spec: { replicas: 2, template: { spec: { containers: [
    { name: 'app', image: 'quay.io/acme/web:1.4.2', resources: { requests: { cpu: '100m' } } },
    { name: 'sidecar', image: 'envoy:1.30' },
  ] } } },
} as unknown as K8sResource;

describe('validateImageRef', () => {
  it.each([
    'nginx', 'nginx:1.25', 'quay.io/acme/web:1.4.2', 'registry.local:5000/team/app:v2',
    `quay.io/acme/web@sha256:${'a'.repeat(64)}`, `web:1.0@sha256:${'b'.repeat(64)}`,
  ])('accepts %s', (ref) => expect(validateImageRef(ref)).toBeNull());

  it.each([
    ['', 'Enter an image'],
    ['nginx 1.25', 'no spaces'],
    ['Quay.io/ACME/Web', 'Not an image reference'],
    ['web@sha256:short', 'Not an image reference'],
  ])('refuses %j', (ref, why) => expect(validateImageRef(ref)).toMatch(why));
});

describe('imageRefWarning', () => {
  it('warns on no tag and on :latest, not on a version or digest', () => {
    expect(imageRefWarning('nginx')).toMatch(/No tag/);
    expect(imageRefWarning('registry.local:5000/app')).toMatch(/No tag/);
    expect(imageRefWarning('nginx:latest')).toMatch(/:latest/);
    expect(imageRefWarning('registry.local:5000/app:1.2')).toBeNull();
    expect(imageRefWarning(`nginx@sha256:${'a'.repeat(64)}`)).toBeNull();
  });
});

describe('changeImage', () => {
  it('replaces one container image, guarded by resourceVersion, name and current image', () => {
    const w = changeImage(dep, 'sidecar', ' envoy:1.31 ');
    expect(w).toEqual({
      method: 'PATCH',
      path: '/apis/apps/v1/namespaces/shop/deployments/web',
      patchType: 'application/json-patch+json',
      body: [
        { op: 'test', path: '/metadata/resourceVersion', value: '41' },
        { op: 'test', path: '/spec/template/spec/containers/1/name', value: 'sidecar' },
        { op: 'test', path: '/spec/template/spec/containers/1/image', value: 'envoy:1.30' },
        { op: 'replace', path: '/spec/template/spec/containers/1/image', value: 'envoy:1.31' },
      ],
    });
  });
  it('the dry run is the same patch with dryRun=All', () => {
    const real = changeImage(dep, 'app', 'quay.io/acme/web:1.5.0');
    const dry = changeImage(dep, 'app', 'quay.io/acme/web:1.5.0', true);
    expect(dry.path).toBe(`${real.path}?dryRun=All`);
    expect(dry.body).toEqual(real.body);
  });
  it('refuses a container that is not there', () => {
    expect(() => changeImage(dep, 'nope', 'x:1')).toThrow(/not in Deployment web/);
  });
});

describe('autoscale builders', () => {
  it('lists containers without CPU requests', () => {
    expect(templateContainers(dep).map((c) => c.name)).toEqual(['app', 'sidecar']);
    expect(containersWithoutCpuRequest(dep)).toEqual(['sidecar']);
  });
  it('creates an autoscaling/v2 HPA on CPU utilization targeting the workload', () => {
    const w = createHpa(dep, 2, 6, 70);
    expect(w.method).toBe('POST');
    expect(w.path).toBe('/apis/autoscaling/v2/namespaces/shop/horizontalpodautoscalers');
    expect(w.body).toEqual({
      apiVersion: 'autoscaling/v2', kind: 'HorizontalPodAutoscaler',
      metadata: { name: 'web', namespace: 'shop' },
      spec: {
        scaleTargetRef: { apiVersion: 'apps/v1', kind: 'Deployment', name: 'web' },
        minReplicas: 2, maxReplicas: 6,
        metrics: [{ type: 'Resource', resource: { name: 'cpu', target: { type: 'Utilization', averageUtilization: 70 } } }],
      },
    });
    expect(createHpa(dep, 2, 6, 70, true).path).toMatch(/\?dryRun=All$/);
  });
});
