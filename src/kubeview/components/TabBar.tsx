import React from 'react';
import { useNavigate, useLocation, useNavigationType } from 'react-router-dom';
import { X, Plus, Pin, PinOff } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { useUIStore, tabKey } from '../store/uiStore';
import { useCustomViewStore } from '../store/customViewStore';
import { cn } from '@/lib/utils';
import { useEffect, useRef } from 'react';
import { getResourceIcon } from '../engine/iconRegistry';
import { getRouteIcon, getRouteColor, getNavByPath } from '../engine/navRegistry';
import { pluralToKind } from '../engine/renderers/index';
import { isKnownRoute } from '../engine/routeTable';

// Helper to get icon component from string name
function getIcon(iconName?: string) {
  if (!iconName) return null;
  return getResourceIcon(iconName);
}

export function getTabTitle(url: string): string {
  const end = url.search(/[?#]/);
  const path = end === -1 ? url : url.slice(0, end);
  const params = new URLSearchParams(end === -1 ? '' : url.slice(end).split('#')[0]);
  const parts = path.split('/').filter(Boolean);

  // /r/v1~nodes → "Nodes"
  // /r/apps~v1~deployments → "Deployments"
  if (parts[0] === 'r' && parts.length >= 2) {
    const gvrParts = parts[1].split('~');
    const resource = gvrParts[gvrParts.length - 1];
    // /r/v1~pods/kube-system/coredns → "coredns (Pod)"
    // /r/apps~v1~deployments/default/nginx → "nginx (Deployment)"
    if (parts.length >= 4) {
      const name = parts[parts.length - 1];
      const kind = pluralToKind(resource);
      return `${name} (${kind})`;
    }
    const title = resource.charAt(0).toUpperCase() + resource.slice(1);
    // A list opened for one namespace is its own tab; say which.
    const ns = params.get('ns') || params.get('namespace');
    return ns && ns !== '*' ? `${title} (${ns})` : title;
  }

  // /yaml/... → "YAML: name"
  if (parts[0] === 'yaml' && parts.length >= 4) {
    return `${parts[parts.length - 1]} (YAML)`;
  }

  // /logs/ns/name → "name (Logs)"
  if (parts[0] === 'logs' && parts.length >= 3) {
    const kind = params.get('kind');
    return `${parts[parts.length - 1]} (${kind ? `${kind} logs` : 'Logs'})`;
  }

  // /metrics/... → "name (Metrics)"
  if (parts[0] === 'metrics' && parts.length >= 4) {
    return `${parts[parts.length - 1]} (Metrics)`;
  }

  // /custom/cv-xxx → look up view title from store
  if (parts[0] === 'custom' && parts.length >= 2) {
    const viewId = parts[1];
    const view = useCustomViewStore.getState().views.find((v) => v.id === viewId);
    if (view) return view.title;
  }

  // /timeline, /dashboard, etc.
  const last = parts[parts.length - 1] || 'Untitled';
  return last.charAt(0).toUpperCase() + last.slice(1);
}

/** A tab title for a URL the shell reached without a caller naming it. */
export function titleForUrl(url: string): string {
  const end = url.search(/[?#]/);
  const nav = getNavByPath(end === -1 ? url : url.slice(0, end));
  return nav?.label ?? getTabTitle(url);
}

export function TabBar() {
  const navigate = useNavigate();
  const location = useLocation();
  const navigationType = useNavigationType();

  const {
    tabs, activeTabId, setActiveTab, closeTab, reorderTabs,
    pinTab, unpinTab, openCommandPalette, addTab, updateTab,
    _pendingNavigate: pendingNavigate,
  } = useUIStore(useShallow((s) => ({
    tabs: s.tabs,
    activeTabId: s.activeTabId,
    setActiveTab: s.setActiveTab,
    closeTab: s.closeTab,
    reorderTabs: s.reorderTabs,
    pinTab: s.pinTab,
    unpinTab: s.unpinTab,
    openCommandPalette: s.openCommandPalette,
    addTab: s.addTab,
    updateTab: s.updateTab,
    _pendingNavigate: s._pendingNavigate,
  })));

  // Handle navigation after tab close (via React Router, not full reload)
  // Clear _pendingNavigate only after the route has actually changed,
  // otherwise the sync-tab useEffect may re-create the closed tab.
  useEffect(() => {
    if (pendingNavigate) {
      navigate(pendingNavigate);
    }
  }, [pendingNavigate, navigate]);

  useEffect(() => {
    if (pendingNavigate && location.pathname === tabKey(pendingNavigate).split('?')[0]) {
      useUIStore.setState({ _pendingNavigate: null });
    }
  }, [location.pathname, pendingNavigate]);

  const [draggedIdx, setDraggedIdx] = React.useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = React.useState<number | null>(null);
  const [contextMenu, setContextMenu] = React.useState<{ x: number; y: number; tabId: string } | null>(null);

  const handleCloseOthers = (keepId: string) => {
    for (const tab of tabs) {
      if (tab.id !== keepId && tab.closable && !tab.pinned) {
        closeTab(tab.id);
      }
    }
  };

  const handleCloseAll = () => {
    for (const tab of tabs) {
      if (tab.closable && !tab.pinned) {
        closeTab(tab.id);
      }
    }
  };

  // Sync active tab with current route. A page has one tab whatever its
  // query; the tab remembers the page's latest URL (e.g. its `?tab=`).
  useEffect(() => {
    // Don't create tabs while a close-triggered navigation is pending
    if (pendingNavigate) return;

    const currentPath = location.pathname;
    const currentUrl = currentPath + location.search;
    const matchingTab = tabs.find((t) => tabKey(t.path) === tabKey(currentUrl));
    const activeTab = tabs.find((t) => t.id === activeTabId);

    if (matchingTab) {
      if (activeTabId !== matchingTab.id) {
        setActiveTab(matchingTab.id);
      }
      // A pinned tab keeps the URL it was pinned with; another tab follows
      // the page's URL and the title that URL describes.
      if (!matchingTab.pinned && matchingTab.path !== currentUrl) {
        updateTab(matchingTab.id, { path: currentUrl, title: titleForUrl(currentUrl) });
      }
    } else if (navigationType === 'REPLACE' && activeTab && tabKey(activeTab.path).split('?')[0] === currentPath) {
      // The page rewrote its own URL in place. A new `?ns=` (the picker) re-scopes
      // this tab, which follows; a page dropping another param that named the
      // tab keeps the URL that opens it.
      const nsOf = (url: string) => new URLSearchParams(url.split('?')[1] ?? '').get('ns');
      if (!activeTab.pinned && nsOf(currentUrl) !== nsOf(activeTab.path)) {
        updateTab(activeTab.id, { path: currentUrl, title: titleForUrl(currentUrl) });
      }
    } else if (currentPath !== '/' && isKnownRoute(currentPath)) {
      // Unknown paths show the Not Found page; they get no tab.
      // Create a new tab for this path (skip redirects and pinned defaults)
      addTab({
        title: titleForUrl(currentUrl),
        icon: getRouteIcon(currentPath),
        path: currentUrl,
        pinned: false,
        closable: true,
      });
    }
  }, [location.pathname, location.search, pendingNavigate]);

  // Navigate when user clicks a tab (not on store rehydration or URL-driven changes)
  const userClickedTab = useRef(false);
  useEffect(() => {
    if (!userClickedTab.current) return;
    userClickedTab.current = false;
    const activeTab = tabs.find((t) => t.id === activeTabId);
    if (activeTab && location.pathname + location.search !== activeTab.path) {
      navigate(activeTab.path);
    }
  }, [activeTabId]);

  // Keep the page you are on visible: past about ten tabs its own tab was off screen.
  const listRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    listRef.current
      ?.querySelector(`[data-tab-id="${CSS.escape(activeTabId)}"]`)
      ?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [activeTabId, tabs.length]);

  /** Arrow keys, Home and End move along the bar; Delete closes the focused tab. */
  function handleKeyDown(e: React.KeyboardEvent) {
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-tab-button]') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: buttons.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      buttons[(to + buttons.length) % buttons.length].focus();
    } else if (e.key === 'Delete') {
      const tab = tabs[at];
      if (!tab.closable || tab.pinned) return;
      e.preventDefault();
      buttons[at + 1 < buttons.length ? at + 1 : at - 1]?.focus();
      closeTab(tab.id);
    }
  }

  function handleTabClick(tabId: string) {
    userClickedTab.current = true;
    setActiveTab(tabId);
  }

  function handleTabClose(e: React.MouseEvent, tabId: string) {
    e.stopPropagation();
    closeTab(tabId);
  }

  function handleMiddleClick(e: React.MouseEvent, tabId: string) {
    if (e.button === 1) {
      e.preventDefault();
      closeTab(tabId);
    }
  }

  return (
    <nav aria-label="Open tabs" className="flex h-9 items-center gap-0.5 border-b border-slate-700 bg-slate-800 px-2">
      {/* Links to pages, not ARIA tabs: each opens a route, and each holds its own close button. */}
      <ul ref={listRef} onKeyDown={handleKeyDown} className="flex min-w-0 items-center gap-0.5 overflow-x-auto hide-scrollbar">
      {tabs.map((tab, tabIndex) => {
        const Icon = getIcon(tab.icon);
        const isActive = tab.id === activeTabId;
        const isDragOver = dragOverIdx === tabIndex && draggedIdx !== tabIndex;
        const canClose = tab.closable && !tab.pinned;

        return (
          <li
            key={tab.id}
            data-tab-id={tab.id}
            draggable={!tab.pinned}
            onDragStart={() => setDraggedIdx(tabIndex)}
            onDragOver={(e) => { e.preventDefault(); setDragOverIdx(tabIndex); }}
            onDragLeave={() => setDragOverIdx(null)}
            onDrop={() => {
              if (draggedIdx !== null && draggedIdx !== tabIndex) {
                reorderTabs(draggedIdx, tabIndex);
              }
              setDraggedIdx(null);
              setDragOverIdx(null);
            }}
            onDragEnd={() => { setDraggedIdx(null); setDragOverIdx(null); }}
            onMouseDown={(e) => { if (tab.closable) handleMiddleClick(e, tab.id); }}
            onContextMenu={(e) => {
              e.preventDefault();
              setContextMenu({ x: e.clientX, y: e.clientY, tabId: tab.id });
            }}
            className={cn(
              'group relative flex h-7 shrink-0 items-center rounded-sm transition-colors',
              isActive
                ? 'bg-slate-900 text-slate-100 shadow-xs'
                : 'text-slate-400 hover:bg-slate-700 hover:text-slate-200',
              isDragOver && 'border-l-2 border-blue-500',
              draggedIdx === tabIndex && 'opacity-50'
            )}
          >
            <button
              type="button"
              data-tab-button
              onClick={() => handleTabClick(tab.id)}
              // One tab stop for the whole bar; arrow keys move along it.
              tabIndex={isActive || (tabIndex === 0 && !tabs.some((t) => t.id === activeTabId)) ? 0 : -1}
              aria-current={isActive ? 'page' : undefined}
              aria-keyshortcuts={canClose ? 'Delete' : undefined}
              title={tab.title}
              className={cn(
                'flex h-7 items-center gap-1.5 rounded-sm px-2.5 text-sm focus:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500',
                !tab.pinned && 'max-w-[200px]',
              )}
            >
              {tab.pinned
                ? <Pin aria-hidden="true" className="h-2.5 w-2.5 shrink-0 text-blue-400/60" />
                : Icon && (
                  <Icon
                    aria-hidden="true"
                    className={cn(
                      'h-3.5 w-3.5 shrink-0',
                      isActive ? (getRouteColor(tab.path) || 'text-emerald-400') : 'text-slate-500'
                    )}
                  />
                )}
              <span className={cn('truncate', tab.pinned && 'text-xs')}>{tab.title}</span>
            </button>

            {/* Over the end of the label on hover, so they take no room from it. */}
            <span
              className={cn(
                'absolute inset-y-0 right-0 hidden items-center rounded-r-sm pl-3 pr-1 group-hover:flex',
                isActive ? 'bg-gradient-to-r from-transparent to-slate-900 to-30%' : 'bg-gradient-to-r from-transparent to-slate-700 to-30%',
              )}
            >
              {tab.pinned ? (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); unpinTab(tab.id); }}
                  className="rounded-sm p-0.5 text-blue-400 hover:bg-slate-600"
                  title="Unpin tab"
                  aria-label={`Unpin ${tab.title}`}
                >
                  <PinOff className="h-3 w-3" />
                </button>
              ) : tab.closable ? (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => { e.stopPropagation(); pinTab(tab.id); }}
                  className="rounded-sm p-0.5 hover:bg-slate-600"
                  title="Pin tab"
                  aria-label={`Pin ${tab.title}`}
                >
                  <Pin className="h-3 w-3" />
                </button>
              ) : null}
              {tab.closable && (
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={(e) => handleTabClose(e, tab.id)}
                  className="rounded-sm p-0.5 hover:bg-slate-600"
                  title="Close tab"
                  aria-label={`Close ${tab.title}`}
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </span>
          </li>
        );
      })}
      </ul>

      {/* Add tab button */}
      <button
        onClick={openCommandPalette}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-sm text-slate-400 transition-colors hover:bg-slate-700 hover:text-slate-200"
        title="New tab (⌘K)"
        aria-label="New tab"
      >
        <Plus className="h-4 w-4" />
      </button>

      {/* Close all (shown when many tabs) */}
      {tabs.filter((t) => t.closable && !t.pinned).length > 2 && (
        <button
          onClick={handleCloseAll}
          className="ml-auto flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-sm px-2 text-xs text-faint transition-colors hover:bg-slate-700 hover:text-slate-300"
          title="Close all tabs"
        >
          <X className="h-3 w-3" />
          Close all
        </button>
      )}

      {/* Context menu */}
      {contextMenu && (
        <>
          <div className="fixed inset-0 z-50" onClick={() => setContextMenu(null)} />
          <div
            className="fixed z-50 w-48 rounded-lg border border-slate-600 bg-slate-800 shadow-xl py-1"
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            {(() => {
              const tab = tabs.find((t) => t.id === contextMenu.tabId);
              if (!tab) return null;
              return (
                <>
                  {tab.closable && !tab.pinned && (
                    <button
                      onClick={() => { pinTab(tab.id); setContextMenu(null); }}
                      className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700"
                    >
                      📌 Pin tab
                    </button>
                  )}
                  {tab.pinned && (
                    <button
                      onClick={() => { unpinTab(tab.id); setContextMenu(null); }}
                      className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700"
                    >
                      Unpin tab
                    </button>
                  )}
                  {tab.closable && (
                    <button
                      onClick={() => { closeTab(tab.id); setContextMenu(null); }}
                      className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700"
                    >
                      Close
                    </button>
                  )}
                  <button
                    onClick={() => { handleCloseOthers(tab.id); setContextMenu(null); }}
                    className="w-full px-3 py-1.5 text-left text-sm text-slate-300 hover:bg-slate-700"
                  >
                    Close others
                  </button>
                  <div className="border-t border-slate-700 my-1" />
                  <button
                    onClick={() => { handleCloseAll(); setContextMenu(null); }}
                    className="w-full px-3 py-1.5 text-left text-sm text-red-400 hover:bg-slate-700"
                  >
                    Close all tabs
                  </button>
                </>
              );
            })()}
          </div>
        </>
      )}
    </nav>
  );
}
