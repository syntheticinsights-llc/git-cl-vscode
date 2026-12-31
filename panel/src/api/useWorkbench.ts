import { useCallback, useEffect, useRef, useState } from 'react';
import { isVsCodeHost, onHostRefresh, waitForHostInit } from 'vscode-panel-kit/client';
import { notifyHostSelectRepo } from './gitClHostActions';
import {
  describeFailure,
  fetchRepos,
  fetchSettings,
  fetchSnapshot,
  type ChangelistSnapshot,
  type RepoSummary,
  type WebConfig,
} from './client';

/** Focus/visibility refreshes arrive in bursts; ignore the repeats. */
const autoRefreshMinIntervalMs = 3_000;

/**
 * Repo list, settings and the selected repo's snapshot. A ticket guards every state write so a
 * slow response for an earlier repo never overwrites the current one. Snapshots are cached per
 * repo root so revisiting a repo swaps instantly while the fresh fetch runs in the background.
 */
export function useWorkbench() {
  const [repos, setRepos] = useState<RepoSummary[] | null>(null);
  const [settings, setSettings] = useState<WebConfig | null>(null);
  const [selectedRepo, setSelectedRepo] = useState<string | null>(null);
  const [snapshot, setSnapshot] = useState<ChangelistSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const sequence = useRef(0);
  const hostMode = useRef(isVsCodeHost()).current;
  const hasInitialized = useRef(!hostMode);
  const initialRepoRef = useRef<string | null>(null);
  const selectedRepoRef = useRef<string | null>(null);
  const snapshotRef = useRef<ChangelistSnapshot | null>(null);
  const snapshotCache = useRef(new Map<string, ChangelistSnapshot>());

  const chooseRepo = useCallback((root: string | null) => {
    selectedRepoRef.current = root;
    setSelectedRepo(root);
    if (root !== null) notifyHostSelectRepo(root);
  }, []);

  const commitSnapshot = useCallback((next: ChangelistSnapshot | null) => {
    snapshotRef.current = next;
    if (next !== null) snapshotCache.current.set(next.repo.root, next);
    setSnapshot(next);
  }, []);

  const loadLatest = useCallback(async (ticket: number, preferredRepo: string | null) => {
    const [repoList, config] = await Promise.all([fetchRepos(), fetchSettings()]);
    if (ticket !== sequence.current) {
      return;
    }
    setRepos(repoList);
    setSettings(config);
    const nextRoot = preferredRepo !== null && repoList.some(repo => repo.root === preferredRepo)
      ? preferredRepo
      : repoList.find(repo => repo.favorite)?.root ?? repoList[0]?.root ?? null;
    if (nextRoot !== selectedRepoRef.current) {
      chooseRepo(nextRoot);
    }
    if (nextRoot === null) {
      commitSnapshot(null);
      return;
    }
    const nextSnapshot = await fetchSnapshot(nextRoot);
    if (ticket !== sequence.current) {
      return;
    }
    commitSnapshot(nextSnapshot);
  }, [chooseRepo, commitSnapshot]);

  const refresh = useCallback(async (manual = false) => {
    if (!hasInitialized.current) {
      return;
    }
    const ticket = ++sequence.current;
    if (manual) {
      setIsRefreshing(true);
    }
    try {
      await loadLatest(ticket, selectedRepoRef.current ?? initialRepoRef.current);
      if (ticket === sequence.current) {
        setError(null);
      }
    } catch (caught) {
      if (ticket === sequence.current) {
        setError(describeFailure(caught));
      }
    } finally {
      if (ticket === sequence.current) {
        setIsRefreshing(false);
      }
    }
  }, [loadLatest]);

  const selectRepo = useCallback(async (root: string) => {
    if (root === selectedRepoRef.current && snapshotRef.current?.repo.root === root) {
      return;
    }
    const ticket = ++sequence.current;
    chooseRepo(root);
    setError(null);
    const cached = snapshotCache.current.get(root);
    if (cached !== undefined) {
      commitSnapshot(cached);
    }
    try {
      const nextSnapshot = await fetchSnapshot(root);
      if (ticket !== sequence.current) {
        return;
      }
      commitSnapshot(nextSnapshot);
    } catch (caught) {
      if (ticket === sequence.current) {
        setError(describeFailure(caught));
      }
    }
  }, [chooseRepo, commitSnapshot]);

  const applySettings = useCallback((config: WebConfig) => {
    setSettings(config);
  }, []);

  useEffect(() => {
    let cancelled = false;
    const start = async () => {
      if (hostMode) {
        const init = await waitForHostInit<{ activeRepo: string | null }>();
        if (cancelled) {
          return;
        }
        initialRepoRef.current = init?.activeRepo ?? null;
      }
      if (cancelled) {
        return;
      }
      hasInitialized.current = true;
      void refresh();
    };
    void start();
    let lastAutoRefresh = Date.now();
    const refreshWhenSeen = () => {
      if (!hasInitialized.current || document.hidden) {
        return;
      }
      const now = Date.now();
      if (now - lastAutoRefresh < autoRefreshMinIntervalMs) {
        return;
      }
      lastAutoRefresh = now;
      void refresh();
    };
    const unsubscribeHost = onHostRefresh(() => {
      if (hasInitialized.current) {
        void refresh();
      }
    });
    document.addEventListener('visibilitychange', refreshWhenSeen);
    window.addEventListener('focus', refreshWhenSeen);
    return () => {
      cancelled = true;
      unsubscribeHost();
      document.removeEventListener('visibilitychange', refreshWhenSeen);
      window.removeEventListener('focus', refreshWhenSeen);
    };
  }, [hostMode, refresh]);

  const isSwitchingRepo = selectedRepo !== null && snapshot?.repo.root !== selectedRepo;

  return {
    repos,
    settings,
    selectedRepo,
    snapshot,
    error,
    isRefreshing,
    isSwitchingRepo,
    selectRepo,
    refresh,
    applySettings,
  };
}
