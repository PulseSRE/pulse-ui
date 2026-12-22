// Shared by the User Management page and its panels.
import type { K8sResource } from '../../engine/renderers';

// K8s resource with extra OpenShift-specific fields
export type K8sResourceExt = K8sResource & {
  identities?: string[];
  users?: string[];
  userName?: string;
  clientName?: string;
  redirectURI?: string;
  scopes?: string[];
  expiresIn?: number;
  secrets?: { name: string }[];
};
