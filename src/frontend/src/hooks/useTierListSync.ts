import { ApiError } from "../api/client";
import { getTierLists, saveTierLists, type TierListsPayload } from "../api/tierLists";
import {
  countPlacedHeroes,
  type CustomTierListCollection,
  sanitizeTierListCollection,
} from "../utils/customTierList";
import { useVersionedSync, type VersionedSyncStatus } from "./useVersionedSync";

export type TierListSyncStatus = VersionedSyncStatus;

const SAVE_DEBOUNCE_MS = 400;

function staleTierLists(error: unknown): CustomTierListCollection | null {
  if (!(error instanceof ApiError) || error.status !== 409) return null;
  const detail = error.detail as { code?: string; current?: unknown } | null;
  if (detail?.code !== "stale_tier_lists") return null;
  return sanitizeTierListCollection(detail.current);
}

/** Same lists once both are cleaned the same way (key order and defaults included). */
function sameLists(a: CustomTierListCollection, b: CustomTierListCollection): boolean {
  const [x, y] = [sanitizeTierListCollection(a), sanitizeTierListCollection(b)];
  return x !== null && y !== null && x.activeId === y.activeId && JSON.stringify(x.lists) === JSON.stringify(y.lists);
}

interface UseTierListSyncOptions {
  enabled: boolean;
  userKey: string;
  collection: CustomTierListCollection;
  onRemoteCollection: (remote: CustomTierListCollection) => void;
}

/** Syncs multi-tier-list collections across devices for eligible paid accounts. */
export function useTierListSync({
  enabled,
  userKey,
  collection,
  onRemoteCollection,
}: UseTierListSyncOptions) {
  const { syncStatus, markEdited } = useVersionedSync<CustomTierListCollection, TierListsPayload>({
    enabled,
    scopeKey: userKey,
    localValue: collection,
    saveDebounceMs: SAVE_DEBOUNCE_MS,
    loadRemote: (signal) => getTierLists(signal),
    onHydrate: (remotePayload, { atStart, local, dirty, editedWhileLoading, setDirty, setVersion }) => {
      const remote = sanitizeTierListCollection(remotePayload);
      const remoteVersion = remotePayload.updatedAt ?? 0;
      setVersion(remoteVersion, dirty);

      const localHasPlaced = local.lists.some((item) => countPlacedHeroes(item) > 0);
      const behindAccount =
        editedWhileLoading && remote !== null && remoteVersion > atStart.updatedAt && !sameLists(remote, atStart);

      if (behindAccount) {
        setDirty(false);
        onRemoteCollection(remote);
        return "synced";
      }
      if (!dirty && remote && remoteVersion > local.updatedAt) {
        onRemoteCollection(remote);
        return "synced";
      }
      if (local.updatedAt > remoteVersion && (localHasPlaced || remoteVersion > 0)) {
        setDirty(true);
        return "syncing";
      }
      return dirty ? "syncing" : "synced";
    },
    onRefocusRemote: (remotePayload, currentVersion) => {
      const remote = sanitizeTierListCollection(remotePayload);
      if (remote && remote.updatedAt > currentVersion) {
        onRemoteCollection(remote);
        return remote.updatedAt;
      }
      return null;
    },
    saveRemote: async (snapshot, baseVersion) => {
      const saved = await saveTierLists({
        lists: snapshot.lists,
        activeId: snapshot.activeId,
        updatedAt: snapshot.updatedAt,
        baseUpdatedAt: baseVersion || undefined,
      });
      return saved.updatedAt ?? snapshot.updatedAt;
    },
    extractConflict: (error) => {
      const current = staleTierLists(error);
      return current ? { remote: current, version: current.updatedAt } : null;
    },
    onAdoptConflict: (remote) => {
      const sanitized = sanitizeTierListCollection(remote);
      if (sanitized) onRemoteCollection(sanitized);
    },
  });

  return { syncStatus, markEdited };
}
