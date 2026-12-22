import { Outlet } from 'react-router-dom';
import { CommandBar } from './CommandBar';
import { TabBar } from './TabBar';
import { BottomDock } from './BottomDock';
import { AISidebar } from './sidebar/AISidebar';
import { StatusBar } from './StatusBar';
import { CommandPalette } from './CommandPalette';
import { ResourceBrowser } from './ResourceBrowser';
import { ToastContainer } from './feedback/Toast';
import { ErrorBoundary, CssHealthCheck } from './ErrorBoundary';
import { SaveViewWatcher } from './agent/SaveViewWatcher';
import { SessionTracker } from './SessionTracker';
import { GuidedTour } from './GuidedTour';

import { useKeyboardShortcuts, useDiscovery } from '../hooks';
import { useCapabilityDetection } from '../hooks/useCapabilityDetection';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore } from '../store/uiStore';
import { useCustomViewStore } from '../store/customViewStore';
import { registerBuiltinEnhancers } from '../engine/enhancers/register';
import { startAgentNotifications, stopAgentNotifications } from '../engine/agentNotifications';
import { useAgentStore } from '../store/agentStore';
import { disconnectAll } from '../engine/auth';
import { useEffect, useState, useCallback } from 'react';
import { AI_ACCENT } from './agent/aiTokens';
import { cn } from '@/lib/utils';

registerBuiltinEnhancers();

const SESSION_REDIRECT_SECONDS = 10;

function SessionExpiredModal() {
  const [countdown, setCountdown] = useState(SESSION_REDIRECT_SECONDS);

  const redirectNow = useCallback(() => {
    disconnectAll();
    // Must be oauth-proxy's own sign-out endpoint, not '/'. oauth-proxy's
    // session cookie (--cookie-expire=168h) outlives the underlying OpenShift
    // OAuth access token it forwards (typically ~24h), so once the access
    // token expires the cookie itself is still "valid" from oauth-proxy's
    // perspective. Navigating to '/' re-serves the app under that same
    // still-valid-but-useless session instead of triggering a fresh login —
    // which is exactly why this modal appeared to do nothing when clicked.
    // /oauth/sign_out clears the session cookie server-side first, so the
    // subsequent redirect to '/' has no session and correctly starts a new
    // OAuth flow.
    window.location.href = '/oauth/sign_out';
  }, []);

  useEffect(() => {
    if (countdown <= 0) {
      redirectNow();
      return () => {};
    }
    const timer = setTimeout(() => setCountdown((c) => c - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown, redirectNow]);

  return (
    <div className="fixed inset-0 z-100 flex items-center justify-center bg-black/70 backdrop-blur-xs" role="dialog" aria-labelledby="session-expired-title">
      <div className="bg-slate-900 border border-red-700 rounded-xl shadow-2xl max-w-md w-full mx-4 p-6 space-y-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-full bg-red-900/50 flex items-center justify-center">
            <svg className="w-5 h-5 text-red-400" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 15v2m0 0v2m0-2h2m-2 0H10m11-5a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          </div>
          <div>
            <h2 id="session-expired-title" className="text-lg font-semibold text-white">Session Expired</h2>
            <p className="text-sm text-slate-400">Your OAuth token has expired</p>
          </div>
        </div>
        <p className="text-sm text-slate-300 leading-relaxed">
          Redirecting to login in <span className="font-mono font-bold text-white">{countdown}s</span>. Your dashboards and settings are preserved.
        </p>
        <div className="w-full bg-slate-800 rounded-full h-1.5">
          <div
            className="bg-blue-500 h-1.5 rounded-full transition-all duration-1000 ease-linear"
            style={{ width: `${((SESSION_REDIRECT_SECONDS - countdown) / SESSION_REDIRECT_SECONDS) * 100}%` }}
          />
        </div>
        <button
          onClick={redirectNow}
          className="w-full px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
        >
          Log in now
        </button>
      </div>
    </div>
  );
}

export function Shell() {
  useKeyboardShortcuts();
  useDiscovery();
  useCapabilityDetection();

  useEffect(() => {
    startAgentNotifications();
    return () => stopAgentNotifications();
  }, []);

  useEffect(() => {
    useCustomViewStore.getState().loadViews();
  }, []);

  useEffect(() => {
    const state = useAgentStore.getState();
    if (!state.connected) state.connect();
  }, []);

  const { commandPaletteOpen, browserOpen, viewBuilderMode, exitViewBuilder, impersonateUser, clearImpersonation, sessionExpired } =
    useUIStore(useShallow((s) => ({
      commandPaletteOpen: s.commandPaletteOpen,
      browserOpen: s.browserOpen,
      viewBuilderMode: s.viewBuilderMode,
      exitViewBuilder: s.exitViewBuilder,
      impersonateUser: s.impersonateUser,
      clearImpersonation: s.clearImpersonation,
      sessionExpired: s.degradedReasons.has('session_expired'),
    })));

  return (
    <div className="openshiftpulse flex h-screen flex-col bg-slate-900 text-slate-100">
      <a
        href="#main-content"
        // The router owns the URL: move focus without leaving a hash behind.
        onClick={(e) => { e.preventDefault(); document.getElementById('main-content')?.focus(); }}
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-sm focus:bg-blue-600 focus:px-3 focus:py-2 focus:text-sm focus:text-white"
      >
        Skip to content
      </a>
      {sessionExpired && <SessionExpiredModal />}
      {/* Impersonation banner */}
      {impersonateUser && (
        <div className="flex items-center justify-between px-4 py-1.5 bg-amber-900/50 border-b border-amber-700 text-xs">
          <span className="text-amber-200">Impersonating <span className="font-mono font-bold">{impersonateUser}</span> — all API requests use this identity</span>
          <button onClick={clearImpersonation} className="px-2 py-0.5 text-amber-300 hover:text-white bg-amber-800 hover:bg-amber-700 rounded-sm transition-colors">Stop</button>
        </div>
      )}

      <CommandBar />
      <TabBar />

      {viewBuilderMode && (
        <div className={cn('flex items-center justify-between px-4 py-1.5 border-b text-xs', AI_ACCENT.banner)}>
          <span>Building View — add widgets from the chat, drag to arrange, resize to fit</span>
          <button onClick={() => { exitViewBuilder(); useCustomViewStore.getState().setActiveBuilderId(null); }} className={cn('px-3 py-1 rounded-sm font-medium transition-colors', AI_ACCENT.solid)}>Done</button>
        </div>
      )}

      {/* Main layout: content column + AI sidebar */}
      <div className="flex flex-1 overflow-hidden">
        {/* Left column: main content + bottom dock */}
        <div className="flex flex-1 flex-col overflow-hidden">
          <main id="main-content" tabIndex={-1} className="flex-1 overflow-auto focus:outline-hidden">
            <ErrorBoundary>
              <Outlet />
            </ErrorBoundary>
          </main>
          <BottomDock />
        </div>

        {/* AI Sidebar — always present on the right */}
        <AISidebar />
      </div>

      <StatusBar />

      {/* Overlay components */}
      {commandPaletteOpen && <CommandPalette />}
      {browserOpen && <ResourceBrowser />}
      <ToastContainer />
      <SaveViewWatcher />
      <SessionTracker />
      <CssHealthCheck />
      <GuidedTour />
    </div>
  );
}
