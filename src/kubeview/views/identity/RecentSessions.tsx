import { User, Key, Clock } from 'lucide-react';
import type { K8sResource } from '../../engine/renderers';
import { formatRelative } from '../../engine/format';
import { Card } from '../../components/primitives/Card';
import { type K8sResourceExt } from './identityShared';

export function RecentSessions({ accessTokens, go }: { accessTokens: K8sResource[]; go: (path: string, title: string) => void }) {
  return (
    <Card>
      <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <Clock className="w-4 h-4 text-blue-400" /> Recent Sessions ({accessTokens.length})
        </h2>
        <button onClick={() => go('/r/oauth.openshift.io~v1~oauthaccesstokens', 'OAuthAccessTokens')} className="text-xs text-blue-400 hover:text-blue-300">View all →</button>
      </div>
      <div className="divide-y divide-slate-800 max-h-80 overflow-auto">
        {[...(accessTokens as K8sResource[])].sort((a: K8sResourceExt, b: K8sResourceExt) =>
          new Date(b.metadata.creationTimestamp || 0).getTime() - new Date(a.metadata.creationTimestamp || 0).getTime()
        ).slice(0, 15).map((token: K8sResourceExt) => {
          const userName = token.userName || 'unknown';
          const clientName = token.clientName || '';
          const redirectURI = token.redirectURI || '';
          const created = token.metadata.creationTimestamp ? new Date(token.metadata.creationTimestamp) : null;
          const age = created ? formatRelative(created) : '—';
          const scopes = token.scopes || [];
          const expiresIn = token.expiresIn || 0;
          const expiresAt = created && expiresIn ? new Date(created.getTime() + expiresIn * 1000) : null;
          const isExpired = expiresAt ? expiresAt.getTime() < Date.now() : false;
          const timeLeft = expiresAt && !isExpired ? formatRelative(new Date(Date.now() - (expiresAt.getTime() - Date.now()))).replace(' ago', '') : null;
          const isSA = userName.startsWith('system:serviceaccount:');

          return (
            <div key={token.metadata.uid} className="px-4 py-3 hover:bg-slate-800/30 transition-colors">
              <div className="flex items-center justify-between mb-1">
                <div className="flex items-center gap-2">
                  {isSA ? <Key className="w-3.5 h-3.5 text-slate-500" /> : <User className="w-3.5 h-3.5 text-slate-500" />}
                  <span className="text-sm font-medium text-slate-200">{userName}</span>
                  {isExpired && <span className="text-xs px-1.5 py-0.5 bg-red-900/50 text-red-300 rounded-sm">expired</span>}
                  {!isExpired && expiresAt && <span className="text-xs px-1.5 py-0.5 bg-green-900/50 text-green-300 rounded-sm">active</span>}
                </div>
                <span className="text-xs text-faint">{age}</span>
              </div>
              <div className="flex items-center gap-3 text-xs text-faint ml-5.5">
                {clientName && <span>Client: <span className="text-slate-400">{clientName}</span></span>}
                {expiresAt && (
                  <span>
                    {isExpired
                      ? <span className="text-red-400">Expired {formatRelative(expiresAt)}</span>
                      : <span>Expires in <span className="text-slate-400">{timeLeft}</span></span>}
                  </span>
                )}
              </div>
              {(scopes.length > 0 || redirectURI) && (
                <div className="flex items-center gap-2 mt-1 ml-5.5 flex-wrap">
                  {scopes.map((s: string) => (
                    <span key={s} className="text-xs px-1 py-0.5 bg-slate-800 text-faint rounded-sm">{s}</span>
                  ))}
                  {redirectURI && (
                    <span className="text-xs text-faint truncate max-w-[200px]" title={redirectURI}>
                      → {redirectURI.replace(/^https?:\/\//, '').split('/')[0]}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </Card>
  );
}
