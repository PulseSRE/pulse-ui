/** Agent-prepared form values are merged field by field; nothing unknown or unsafe gets through. */
import { describe, it, expect, beforeEach } from 'vitest';
import { applyDeployPrefill, useFormPrefillStore } from '../formPrefill';
import { emptyForm } from '../deployApp';

beforeEach(() => useFormPrefillStore.setState({ pending: null }));

describe('applyDeployPrefill', () => {
  it('lays known fields over the empty form and keeps the rest', () => {
    const f = applyDeployPrefill(emptyForm('default'), {
      name: 'web', namespace: 'shop', source: { type: 'image', image: 'nginx:1.25' }, port: 8080, replicas: '3',
      env: [{ name: 'A', value: '1' }], resources: { cpuRequest: '250m', memRequest: '256Mi' }, expose: { service: true, route: false, tls: 'reencrypt' },
    });
    expect(f).toMatchObject({
      name: 'web', namespace: 'shop', source: { type: 'image', image: 'nginx:1.25', pullSecret: '' }, port: '8080', replicas: '3',
      env: [{ kind: 'value', name: 'A', value: '1' }],
      resources: { cpuRequest: '250m', memRequest: '256Mi', cpuLimit: '', memLimit: '' },
      expose: { service: true, route: false, tls: 'reencrypt', hostname: '' },
    });
    expect(f.probes).toEqual(emptyForm('default').probes);
    expect(f.pdb).toBe(true);
  });

  it('a Git source becomes a Git build', () => {
    const f = applyDeployPrefill(emptyForm(''), { source: { type: 'git', gitUrl: 'https://github.com/acme/api', gitRef: 'main' } });
    expect(f.source).toEqual({ type: 'git', gitUrl: 'https://github.com/acme/api', gitRef: 'main', contextDir: '', builderImage: '' });
  });

  it('drops unknown fields, wrong types, non-value env entries and unknown TLS modes', () => {
    const base = emptyForm('default');
    const f = applyDeployPrefill(base, {
      name: { evil: true }, pdb: false, storage: { mode: 'new' },
      source: { type: 'shell', command: 'rm -rf' },
      env: [{ kind: 'secretKey', secret: 'db', key: 'pw' }, { name: 'OK', value: 'v' }, 'junk'],
      expose: { tls: 'ssl', route: 'yes' },
    });
    expect(f.name).toBe('');
    expect(f.pdb).toBe(true);
    expect(f.storage).toEqual(base.storage);
    expect(f.source).toEqual(base.source);
    expect(f.env).toEqual([{ kind: 'value', name: 'OK', value: 'v' }]);
    expect(f.expose).toEqual(base.expose);
  });

  it('does not mutate the base form', () => {
    const base = emptyForm('default');
    applyDeployPrefill(base, { name: 'x', expose: { route: false } });
    expect(base.name).toBe('');
    expect(base.expose.route).toBe(true);
  });
});

describe('prefill store', () => {
  it('take returns the pending values once, only for its form', () => {
    useFormPrefillStore.getState().put({ form: 'deploy_app', values: { name: 'x' } });
    expect(useFormPrefillStore.getState().take('other' as never)).toBeNull();
    expect(useFormPrefillStore.getState().take('deploy_app')?.values).toEqual({ name: 'x' });
    expect(useFormPrefillStore.getState().take('deploy_app')).toBeNull();
  });
});
