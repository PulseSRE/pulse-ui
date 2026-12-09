/**
 * Forms the agent prepared in chat (`form_prefill` components) waiting to be
 * opened. The card puts the values here and navigates; the form takes them
 * once on mount. Nothing is ever submitted from a prefill: the person reviews
 * the form and runs its own dry run and submit.
 *
 * Values come from the agent, so they are merged field by field into the
 * form's empty state: unknown fields are dropped, every value is coerced to
 * the form's own type, and only plain env values are accepted.
 */
import { create } from 'zustand';
import type { DeployForm, EnvEntry } from './deployApp';

export type PrefillForm = 'deploy_app';
export const PREFILL_FORMS: Record<PrefillForm, { label: string; path: string }> = {
  deploy_app: { label: 'Deploy an app', path: '/software?tab=deploy' },
};

interface Pending { form: PrefillForm; values: unknown; title?: string }

interface PrefillState {
  pending: Pending | null;
  put: (p: Pending) => void;
  /** The pending values for this form, cleared so a reload does not reapply them. */
  take: (form: PrefillForm) => Pending | null;
}

export const useFormPrefillStore = create<PrefillState>((set, get) => ({
  pending: null,
  put: (p) => set({ pending: p }),
  take: (form) => {
    const p = get().pending;
    if (!p || p.form !== form) return null;
    set({ pending: null });
    return p;
  },
}));

const str = (v: unknown, max = 512): string | undefined => (typeof v === 'string' ? v.slice(0, max) : typeof v === 'number' && Number.isFinite(v) ? String(v) : undefined);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const TLS = new Set(['edge', 'reencrypt', 'passthrough', 'none']);

/** The deploy form with the agent's values laid over it. */
export function applyDeployPrefill(base: DeployForm, values: unknown): DeployForm {
  const v = obj(values);
  const out: DeployForm = { ...base, source: { ...base.source }, resources: { ...base.resources }, expose: { ...base.expose }, env: [...base.env] };
  out.name = str(v.name, 63) ?? out.name;
  out.namespace = str(v.namespace, 63) ?? out.namespace;
  const src = obj(v.source);
  if (src.type === 'image' && str(src.image)) out.source = { type: 'image', image: str(src.image)!, pullSecret: '' };
  else if (src.type === 'git' && str(src.gitUrl)) {
    out.source = { type: 'git', gitUrl: str(src.gitUrl)!, gitRef: str(src.gitRef) ?? '', contextDir: '', builderImage: '' };
  }
  out.port = str(v.port, 5) ?? out.port;
  out.replicas = str(v.replicas, 3) ?? out.replicas;
  if (Array.isArray(v.env)) {
    out.env = v.env.flatMap((e): EnvEntry[] => {
      const o = obj(e);
      const name = str(o.name, 253);
      const value = str(o.value, 4096);
      return name && value !== undefined ? [{ kind: 'value', name, value }] : [];
    });
  }
  const r = obj(v.resources);
  out.resources.cpuRequest = str(r.cpuRequest, 16) ?? out.resources.cpuRequest;
  out.resources.memRequest = str(r.memRequest, 16) ?? out.resources.memRequest;
  const x = obj(v.expose);
  if (typeof x.service === 'boolean') out.expose.service = x.service;
  if (typeof x.route === 'boolean') out.expose.route = x.route;
  if (typeof x.tls === 'string' && TLS.has(x.tls)) out.expose.tls = x.tls as DeployForm['expose']['tls'];
  return out;
}
