import { ApiError } from "../api/client";
import { getRankedPool, type RankedPoolMode, type RankedPoolPayload, saveRankedPool } from "../api/ranked";
import type { LaneKey } from "../types/draft";
import { browserStorage } from "../utils/storage";
import { useVersionedSync } from "./useVersionedSync";

export interface RankPreferences {
  position: LaneKey;
  mode: RankedPoolMode;
  localPools: Partial<Record<LaneKey, string[]>>;
}

const SAVE_DEBOUNCE_MS = 250;

/** Survives a reload: the last server version this browser saw, and whether local edits are still unsaved. */
interface PoolSyncMarker {
  version: number;
  unsynced: boolean;
}

const markerKey = (scope: string) => `minidraft_rank_sync_v1:${scope}`;

function readMarker(scope: string): PoolSyncMarker {
  try {
    const raw = JSON.parse(browserStorage.getItem(markerKey(scope)) ?? "null") as Partial<PoolSyncMarker> | null;
    const version = raw?.version;
    return {
      version: typeof version === "number" && Number.isSafeInteger(version) && version > 0 ? version : 0,
      unsynced: raw?.unsynced === true,
    };
  } catch {
    return { version: 0, unsynced: false };
  }
}

function writeMarker(scope: string, marker: PoolSyncMarker): void {
  try {
    browserStorage.setItem(markerKey(scope), JSON.stringify(marker));
  } catch {
    // Without storage an unsaved edit is still retried while this page stays open.
  }
}

function staleRankedPool(error: unknown): RankedPoolPayload | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: RankedPoolPayload } | null;
  return detail?.code === "stale_ranked_pool" && detail.current ? detail.current : null;
}

interface RankedPoolSyncOptions {
  scope: string;
  signedIn: boolean;
  preferences: RankPreferences;
  /** Shows a pool loaded from the account (initial load, tab refocus, or a rejected stale save). */
  onRemotePool: (remote: RankedPoolPayload) => void;
}

/** Keeps the Ranked position, pool mode and comfort pool in sync with the signed-in account. */
export function useRankedPoolSync({ scope, signedIn, preferences, onRemotePool }: RankedPoolSyncOptions) {
  const { serverReady, markEdited } = useVersionedSync<RankPreferences, RankedPoolPayload>({
    enabled: signedIn,
    scopeKey: scope,
    localValue: preferences,
    saveDebounceMs: SAVE_DEBOUNCE_MS,
    getInitialVersion: () => readMarker(scope).version,
    onMarkEdited: (version) => writeMarker(scope, { version, unsynced: true }),
    onVersionChange: (version, unsynced) => writeMarker(scope, { version, unsynced }),
    loadRemote: (signal) => getRankedPool(signal),
    onHydrate: (remote, { atStart, local, dirty, setDirty, setVersion }) => {
      const marker = readMarker(scope);
      const remoteVersion = remote.updated_at ?? 0;
      let nextDirty = dirty;
      // An edit left unsaved by an earlier visit still applies unless another device saved since then.
      if (marker.unsynced && remoteVersion === marker.version) {
        nextDirty = true;
        setDirty(true);
      }
      if (!nextDirty && remoteVersion > 0) {
        setVersion(remoteVersion, false);
        onRemotePool(remote);
        return "synced";
      }
      if (remoteVersion > marker.version) {
        // The position or pool mode was tapped before the account loaded: keep only the tapped setting.
        setVersion(remoteVersion, true);
        onRemotePool({
          ...remote,
          position: local.position === atStart.position ? remote.position : local.position,
          mode: local.mode === atStart.mode ? remote.mode : local.mode,
        });
        return "syncing";
      }
      if (remoteVersion === 0 && Object.values(local.localPools).some((arr) => (arr?.length ?? 0) > 0)) {
        nextDirty = true;
        setDirty(true);
      }
      setVersion(remoteVersion, nextDirty);
      return nextDirty ? "syncing" : "synced";
    },
    onHydrateError: ({ setDirty }) => {
      if (readMarker(scope).unsynced) setDirty(true);
      return "error";
    },
    onRefocusRemote: (remote, currentVersion) => {
      const remoteVersion = remote.updated_at ?? 0;
      if (remoteVersion > currentVersion) {
        onRemotePool(remote);
        return remoteVersion;
      }
      return null;
    },
    saveRemote: async (local, baseVersion) => {
      const saved = await saveRankedPool({
        position: local.position,
        mode: local.mode,
        lanes: local.localPools,
        base_updated_at: baseVersion || undefined,
      });
      return saved.updated_at ?? baseVersion;
    },
    extractConflict: (error) => {
      const current = staleRankedPool(error);
      return current ? { remote: current, version: current.updated_at ?? 0 } : null;
    },
    onAdoptConflict: (remote, version) => {
      if (version > 0) onRemotePool(remote);
    },
  });

  return { poolLoading: signedIn && !serverReady, markEdited };
}
