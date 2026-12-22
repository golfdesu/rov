import { browserStorage } from "../utils/storage";
import type { Message } from "../i18n/language";
import { useCallback } from "react";
import { deleteJson } from "../api/client";
import {
  type DraftSessionPayload,
  type GameNotesEdit,
  type GlobalBanLists,
  type GlobalBanState,
  type LaneKey,
  type LeagueCode,
  type RecordedDraftGame,
  type TeamId,
  type TournamentRef,
} from "../types/draft";
import {
  blueTeamName,
  createDraftGroupId,
  DEFAULT_WIN_RATE,
  EMPTY_GLOBAL_BANS,
  formatRecordedTimestamp,
  getGameSeriesBaseName,
  getGameSeriesKey,
  getGameUnlockStatus,
  getRecordedTeamNames,
  getMaxUnlockedGame,
  isSameRecordedDraft,
  normalizeHistoryName,
  reconstructDraftHistory,
  redTeamName,
  resolveSeriesBaseName,
  resolveSeriesKey,
  setRecordedTeamNames,
  syncSeriesGlobalBans,
} from "../utils/draft";
import { captureAnalyticsEvent } from "../utils/analytics";
import { trackTelemetryEvent } from "../utils/telemetry";
import {
  MAX_SERIES_GAMES,
  applySharedTeamNames,
  getGameNameSource,
  normalizeGlobalBanLists,
  sanitizeWinHistory,
  upsertSeriesGame,
} from "../utils/draftSession";
import { isLessComplete } from "../utils/draftSync";
import { normalizeGameNote, normalizeGameTags } from "../utils/gameNotes";
import { useDraftHistoryActions } from "./useDraftHistoryActions";
import type { ActionDispatch, Dispatch, RefObject, SetStateAction } from "react";
import type { DraftAction, DraftMachineState } from "../utils/draft";
import type { ParkedDraft, RemovedGames } from "../utils/draftSession";

type DraftSaveSource = "finish_modal" | "snapshot" | "auto_switch";

/** Draft series, saved game and history actions for useDraft (state stays in useDraft). */
export interface DraftSeriesActionsDeps {
  globalBans: GlobalBanState;
  fromTeamHistory: boolean;
  state: DraftMachineState;
  unsavedDraftsRef: RefObject<Record<string, ParkedDraft>>;
  removedGamesRef: RefObject<RemovedGames>;
  pickLanes: Record<string, LaneKey>;
  setFromTeamHistory: Dispatch<SetStateAction<boolean>>;
  dispatch: ActionDispatch<[action: DraftAction]>;
  setPredictError: Dispatch<SetStateAction<Message | null>>;
  seriesGames: RecordedDraftGame[];
  draftToRecord: { bluePicks: string[]; redPicks: string[]; blueBans: string[]; redBans: string[]; blueSideTeam: TeamId; pickLanes: { [k: string]: LaneKey }; shownLanes?: Record<string, LaneKey> };
  trackHistorySaves: boolean;
  personalHistoryLimit: number | undefined;
  persistSession: boolean;
  setSeriesGames: Dispatch<SetStateAction<RecordedDraftGame[]>>;
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
  conflictingHero: string | undefined;
  setGlobalBans: Dispatch<SetStateAction<GlobalBanState>>;
  setSyncError: Dispatch<SetStateAction<Message | null>>;
  clearingSessionRef: RefObject<boolean>;
  inflightSessionSaveRef: RefObject<Promise<void> | null>;
  lastPredictedKeyRef: RefObject<string | null>;
  applyRemoteSession: (rawRemote: DraftSessionPayload) => void;
  league: LeagueCode;
  isHydratingRemoteRef: RefObject<boolean>;
  lastSavedAtRef: RefObject<number>;
  storageKey: string | null;
}

export function useDraftSeriesActions({
  globalBans,
  fromTeamHistory,
  state,
  unsavedDraftsRef,
  removedGamesRef,
  pickLanes,
  setFromTeamHistory,
  dispatch,
  setPredictError,
  seriesGames,
  draftToRecord,
  trackHistorySaves,
  personalHistoryLimit,
  persistSession,
  setSeriesGames,
  bluePicks,
  redPicks,
  blueBans,
  redBans,
  conflictingHero,
  setGlobalBans,
  setSyncError,
  clearingSessionRef,
  inflightSessionSaveRef,
  lastPredictedKeyRef,
  applyRemoteSession,
  league,
  isHydratingRemoteRef,
  lastSavedAtRef,
  storageKey,
}: DraftSeriesActionsDeps) {
  const parkCurrentDraft = useCallback(
    (blueSideTeam = globalBans.blueSideTeam, savedGlobalBans?: GlobalBanLists) => {
      // A team preview can share a series/game key with a parked personal draft.
      if (fromTeamHistory) return;
      const draftKey = `${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`;
      const { stepIndex, bluePicks, redPicks, blueBans, redBans, history, winHistory, blueWinRate } = state;
      unsavedDraftsRef.current[draftKey] = {
        stepIndex,
        bluePicks,
        redPicks,
        blueBans,
        redBans,
        history,
        winHistory,
        blueWinRate,
        blueSideTeam,
        pickLanes,
        globalBans: savedGlobalBans,
      };
    },
    [globalBans, state, pickLanes, fromTeamHistory, unsavedDraftsRef],
  );

  const restoreParkedDraft = useCallback((draftKey: string) => {
    setFromTeamHistory(false);
    const draft = unsavedDraftsRef.current[draftKey];
    if (draft) {
      delete unsavedDraftsRef.current[draftKey];
      const { stepIndex, bluePicks, redPicks, blueBans, redBans, history, blueWinRate, winHistory } = draft;
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex, bluePicks, redPicks, blueBans, redBans, history, blueWinRate,
          pickLanes: draft.pickLanes ?? {},
          winHistory: sanitizeWinHistory(winHistory),
        },
      });
    } else {
      dispatch({ type: "reset" });
    }
    setPredictError(null);
  }, [unsavedDraftsRef, setFromTeamHistory, setPredictError, dispatch]);

  const createRecordedGame = useCallback(
    (winner?: TeamId, meta?: GameNotesEdit): RecordedDraftGame => {
      const seriesKey = resolveSeriesKey(globalBans);
      const nameSource = fromTeamHistory
        ? undefined
        : getGameNameSource(seriesGames, seriesKey, globalBans.gameNumber);
      const cleanNotes =
        meta?.notes !== undefined
          ? normalizeGameNote(meta.notes)
          : nameSource?.notes !== undefined
            ? normalizeGameNote(nameSource.notes)
            : undefined;
      const cleanTags =
        meta?.tags !== undefined
          ? normalizeGameTags(meta.tags)
          : nameSource?.tags !== undefined
            ? normalizeGameTags(nameSource.tags)
            : undefined;
      const snapshot: RecordedDraftGame = {
        ...draftToRecord,
        id: `${Date.now()}-g${globalBans.gameNumber}`,
        gameNumber: globalBans.gameNumber,
        timestamp: formatRecordedTimestamp(),
        seriesName: resolveSeriesBaseName(globalBans),
        seriesTitle: normalizeHistoryName(globalBans.seriesTitle),
        seriesId: globalBans.seriesId,
        gameName: nameSource?.gameName ?? null,
        gameNameShared: nameSource?.gameNameShared ?? false,
        tournament: globalBans.tournament,
        blueTeamName: blueTeamName(globalBans),
        redTeamName: redTeamName(globalBans),
        globalBans: normalizeGlobalBanLists(globalBans),
        blueWinRate: state.blueWinRate,
        winHistory: state.winHistory.length > 0 ? state.winHistory.slice(0, 19) : null,
        winner,
        ...(cleanNotes !== undefined ? { notes: cleanNotes } : {}),
        ...(cleanTags && cleanTags.length > 0 ? { tags: cleanTags } : {}),
      };
      return fromTeamHistory ? snapshot : applySharedTeamNames(seriesGames, snapshot, seriesKey);
    },
    [draftToRecord, fromTeamHistory, globalBans, seriesGames, state.blueWinRate, state.winHistory],
  );

  const currentDraftSnapshot = useCallback(() => createRecordedGame(), [createRecordedGame]);

  const reportHistoryLimitBlocked = useCallback(() => {
    if (trackHistorySaves && personalHistoryLimit !== undefined) {
      captureAnalyticsEvent("draft_save_limit_blocked", {
        limit: personalHistoryLimit,
        is_authenticated: persistSession,
      });
      trackTelemetryEvent("draft_save_limit_blocked", 1, false);
    }
  }, [trackHistorySaves, personalHistoryLimit, persistSession]);

  const commitSeriesGame = useCallback(
    (snapshot: RecordedDraftGame, seriesKey: string, source: DraftSaveSource, isUpdate: boolean) => {
      const next = upsertSeriesGame(seriesGames, snapshot, seriesKey, personalHistoryLimit);
      if (next === seriesGames) {
        if (!isUpdate && personalHistoryLimit !== undefined && seriesGames.length >= personalHistoryLimit) {
          reportHistoryLimitBlocked();
        }
        return next;
      }
      setSeriesGames(next);
      if (trackHistorySaves) {
        captureAnalyticsEvent("draft_game_saved", {
          source,
          game_number: snapshot.gameNumber,
          is_update: isUpdate,
          total_saved: next.length,
          ...(source === "finish_modal" && { has_winner: Boolean(snapshot.winner) }),
        });
      }
      return next;
    },
    [seriesGames, personalHistoryLimit, reportHistoryLimitBlocked, trackHistorySaves, setSeriesGames],
  );

  const loadRecordedGame = useCallback(
    (
      game: RecordedDraftGame,
      {
        gamesListOverride,
        globalBansOverride,
        fromTeamHistory: loadFromTeamHistory = false,
      }: {
        gamesListOverride?: RecordedDraftGame[];
        globalBansOverride?: GlobalBanState;
        fromTeamHistory?: boolean;
      } = {},
    ) => {
      let activeSeriesGames = gamesListOverride ?? seriesGames;
      const isDirectHistoryLoad = gamesListOverride === undefined && globalBansOverride === undefined;
      const hasUnsavedActions =
        isDirectHistoryLoad && !fromTeamHistory && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      if (loadFromTeamHistory && !fromTeamHistory) {
        const savedGlobalBans = normalizeGlobalBanLists(globalBans);
        if (hasUnsavedActions || Object.values(savedGlobalBans).some((heroes) => heroes.length > 0)) {
          parkCurrentDraft(globalBans.blueSideTeam, savedGlobalBans);
        }
      } else if (hasUnsavedActions) {
        const currentGroup = resolveSeriesKey(globalBans);
        const isSameGame = currentGroup === getGameSeriesKey(game) && globalBans.gameNumber === game.gameNumber;
        if (!isSameGame) {
          const previous = activeSeriesGames.find(
            (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
          );
          if (previous?.locked || conflictingHero || isLessComplete(draftToRecord, previous)) {
            if (!previous?.locked) parkCurrentDraft();
          } else if (
            !isSameRecordedDraft(previous, draftToRecord) ||
            state.winHistory.length > (previous?.winHistory?.length ?? 0)
          ) {
            const snapshot = createRecordedGame(previous?.winner);
            const next = commitSeriesGame(snapshot, currentGroup, "auto_switch", Boolean(previous));
            if (next === activeSeriesGames) parkCurrentDraft();
            else activeSeriesGames = next;
          }
        }
      }
      setFromTeamHistory(loadFromTeamHistory);
      const reconstructed = reconstructDraftHistory({
        bluePicks: game.bluePicks,
        redPicks: game.redPicks,
        blueBans: game.blueBans,
        redBans: game.redBans,
      });
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: reconstructed.stepIndex,
          bluePicks: [...game.bluePicks],
          redPicks: [...game.redPicks],
          blueBans: [...game.blueBans],
          redBans: [...game.redBans],
          pickLanes: game.pickLanes ?? {},
          history: reconstructed.history,
          blueWinRate: game.blueWinRate,
          winHistory: sanitizeWinHistory(game.winHistory),
          shownLanes: game.shownLanes,
        },
      });
      const targetGroup = getGameSeriesKey(game);
      const identity = {
        seriesName: getGameSeriesBaseName(game),
        seriesTitle: game.seriesTitle,
        seriesId: game.seriesId ?? null,
        tournament: game.tournament ?? null,
      };
      const { teamAName, teamBName } = getRecordedTeamNames(game);
      setGlobalBans((prev) => {
        const effectivePrev = globalBansOverride ?? prev;
        if (loadFromTeamHistory) {
          return {
            ...identity,
            teamAName,
            teamBName,
            ...normalizeGlobalBanLists(game.globalBans ?? EMPTY_GLOBAL_BANS),
            gameNumber: game.gameNumber,
            blueSideTeam: game.blueSideTeam,
          };
        }
        const sameSeries = (!fromTeamHistory || globalBansOverride !== undefined) && resolveSeriesKey(effectivePrev) === targetGroup;
        const baseState: GlobalBanState = sameSeries
          ? effectivePrev
          : {
              ...effectivePrev,
              teamAName: teamAName || effectivePrev.teamAName,
              teamBName: teamBName || effectivePrev.teamBName,
              teamAUsed: [],
              teamBUsed: [],
              universalBans: [],
            };
        const synced = syncSeriesGlobalBans(baseState, activeSeriesGames, game.gameNumber, [], targetGroup);
        return {
          ...baseState,
          ...identity,
          ...synced,
          gameNumber: game.gameNumber,
          blueSideTeam: game.blueSideTeam,
        };
      });
      setPredictError(null);
    },
    [seriesGames, bluePicks, redPicks, blueBans, redBans, globalBans, draftToRecord, conflictingHero, parkCurrentDraft, createRecordedGame, commitSeriesGame, fromTeamHistory, setPredictError, dispatch, setFromTeamHistory, setGlobalBans, state.winHistory],
  );

  const recordGameToSeries = useCallback(
    ({
      advance = true,
      swapAfter = false,
      winner,
      meta,
    }: { advance?: boolean; swapAfter?: boolean; winner?: TeamId; meta?: GameNotesEdit } = {}) => {
      if (conflictingHero || bluePicks.length < 5 || redPicks.length < 5) return false;

      const currentGroup = resolveSeriesKey(globalBans);
      const overwrittenGames = seriesGames.filter(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
      );
      if (overwrittenGames.some((g) => g.locked)) return false;
      const effectiveWinner = winner ?? overwrittenGames[0]?.winner;
      const effectiveMeta: GameNotesEdit | undefined = meta ?? (
        overwrittenGames[0]
          ? { notes: overwrittenGames[0].notes ?? null, tags: overwrittenGames[0].tags ?? [] }
          : undefined
      );

      const snapshot = createRecordedGame(effectiveWinner, effectiveMeta);
      const nextSeriesGames = commitSeriesGame(snapshot, currentGroup, "finish_modal", overwrittenGames.length > 0);
      if (nextSeriesGames === seriesGames) {
        setSyncError("ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก");
        return false;
      }
      delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
      setFromTeamHistory(false);

      if (!advance || globalBans.gameNumber >= 7) {
        setGlobalBans((prev) => {
          const synced = syncSeriesGlobalBans(prev, nextSeriesGames, prev.gameNumber, overwrittenGames);
          return {
            ...prev,
            ...synced,
            blueSideTeam: advance && swapAfter ? (prev.blueSideTeam === "A" ? "B" : "A") : prev.blueSideTeam,
          };
        });
        return true;
      }

      const nextGame = globalBans.gameNumber + 1;
      const nextDraftKey = `${currentGroup}::g${nextGame}`;
      const nextDraft = unsavedDraftsRef.current[nextDraftKey];
      const existingNextGame = nextSeriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === nextGame,
      );
      const synced = syncSeriesGlobalBans(globalBans, nextSeriesGames, nextGame, overwrittenGames);
      const nextGlobalBans = { ...globalBans, ...synced, gameNumber: nextGame };
      if (!nextDraft && existingNextGame) {
        loadRecordedGame(existingNextGame, { gamesListOverride: nextSeriesGames, globalBansOverride: nextGlobalBans });
        return true;
      }

      const nextBlueSide = swapAfter
        ? globalBans.blueSideTeam === "A" ? "B" : "A"
        : globalBans.blueSideTeam;
      setGlobalBans({
        ...nextGlobalBans,
        blueSideTeam: nextDraft?.blueSideTeam ?? nextBlueSide,
      });
      restoreParkedDraft(nextDraftKey);
      return true;
    },
    [
      bluePicks,
      redPicks,
      globalBans,
      seriesGames,
      createRecordedGame,
      loadRecordedGame,
      conflictingHero,
      restoreParkedDraft,
      commitSeriesGame,
      setSyncError,
      unsavedDraftsRef,
      setGlobalBans,
      setFromTeamHistory,
    ],
  );

  const setRecordedGameWinner = useCallback((id: string, winner?: TeamId) => {
    setSeriesGames((prev) => prev.map((g) => (g.id === id && !g.locked ? { ...g, winner } : g)));
  }, [setSeriesGames]);

  const toggleRecordedGameLock = useCallback((id: string) => {
    setSeriesGames((prev) => prev.map((g) => (g.id === id ? { ...g, locked: !g.locked } : g)));
  }, [setSeriesGames]);

  const updateRecordedGameMeta = useCallback((id: string, meta: GameNotesEdit) => {
    setSeriesGames((prev) =>
      prev.map((g) => {
        if (g.id !== id || g.locked) return g;
        return {
          ...g,
          ...(meta.notes !== undefined ? { notes: normalizeGameNote(meta.notes) } : {}),
          ...(meta.tags !== undefined ? { tags: normalizeGameTags(meta.tags) } : {}),
        };
      }),
    );
  }, [setSeriesGames]);

  const importSeriesGames = useCallback(
    (
      incoming: RecordedDraftGame[],
    ): { imported: number; skipped: number; remaining?: number; error?: "history_full" } => {
      const existingIds = new Set(seriesGames.map((g) => g.id));
      const existingSlots = new Set(seriesGames.map((g) => `${getGameSeriesKey(g)}::${g.gameNumber}`));
      const existingSeries = new Map(seriesGames.map((game) => [getGameSeriesKey(game), game]));
      const existingTournaments = new Map(seriesGames.flatMap(({ tournament }) =>
        tournament ? [[tournament.id, tournament] as const] : [],
      ));
      const seenIds = new Set<string>();
      const seenSlots = new Set<string>();
      const toAdd: RecordedDraftGame[] = [];
      for (const game of incoming) {
        const key = getGameSeriesKey(game);
        const slotKey = `${key}::${game.gameNumber}`;
        if (
          existingIds.has(game.id) ||
          existingSlots.has(slotKey) ||
          seenIds.has(game.id) ||
          seenSlots.has(slotKey)
        ) {
          continue;
        }
        seenIds.add(game.id);
        seenSlots.add(slotKey);
        const existingGame = existingSeries.get(key);
        const tournament = existingGame ? existingGame.tournament : game.tournament;
        const imported = {
          ...game,
          seriesTitle: existingGame?.seriesTitle ?? game.seriesTitle,
          gameName: existingGame?.gameNameShared ? existingGame.gameName : game.gameName,
          gameNameShared: existingGame ? existingGame.gameNameShared : game.gameNameShared,
          teamNamesShared: existingGame ? existingGame.teamNamesShared : game.teamNamesShared,
          tournament: tournament ? existingTournaments.get(tournament.id) ?? tournament : tournament,
        };
        toAdd.push(existingGame?.teamNamesShared ? setRecordedTeamNames(imported, getRecordedTeamNames(existingGame)) : imported);
      }
      const skipped = incoming.length - toAdd.length;
      if (toAdd.length === 0) {
        return { imported: 0, skipped };
      }
      const limit = personalHistoryLimit ?? MAX_SERIES_GAMES;
      const remaining = Math.max(0, limit - seriesGames.length);
      if (toAdd.length > remaining) {
        return { imported: 0, skipped, remaining, error: "history_full" };
      }
      setSeriesGames([...toAdd, ...seriesGames]);
      return { imported: toAdd.length, skipped };
    },
    [seriesGames, personalHistoryLimit, setSeriesGames],
  );

  const saveCurrentDraftSnapshot = useCallback((source: "snapshot" | "auto_switch" = "snapshot") => {
    const hasAnyAction = bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
    if (!hasAnyAction || conflictingHero) return false;
    const currentGroup = resolveSeriesKey(globalBans);
    const previous = seriesGames.find(
      (game) => getGameSeriesKey(game) === currentGroup && game.gameNumber === globalBans.gameNumber,
    );
    if (previous?.locked || isSameRecordedDraft(previous, draftToRecord)) return true;
    // Leaving a barely started board must not replace the fuller saved game; the caller parks it instead.
    if (source === "auto_switch" && isLessComplete(draftToRecord, previous)) return false;
    const next = commitSeriesGame(
      createRecordedGame(previous?.winner), currentGroup, source, Boolean(previous),
    );
    if (next === seriesGames) {
      setSyncError("ประวัติส่วนตัวเต็มแล้ว ลบเกมเดิมก่อนบันทึก");
      return false;
    }
    delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
    setFromTeamHistory(false);
    return true;
  }, [bluePicks, redPicks, blueBans, redBans, globalBans, draftToRecord, conflictingHero, createRecordedGame, seriesGames, commitSeriesGame, unsavedDraftsRef, setSyncError, setFromTeamHistory]);

  const selectGameNumber = useCallback(
    (nextGameNumber: number, globalBansOverride?: GlobalBanState, skipAutoSave = false) => {
      if (nextGameNumber === globalBans.gameNumber) {
        if (globalBansOverride) {
          setGlobalBans(globalBansOverride);
        }
        return;
      }

      const chosenGlobalBans = globalBansOverride ?? globalBans;
      const effectiveGlobalBans = fromTeamHistory
        ? { ...chosenGlobalBans, teamAUsed: [], teamBUsed: [], universalBans: [] }
        : chosenGlobalBans;
      const currentGroup = resolveSeriesKey(effectiveGlobalBans);
      const unlockStatus = getGameUnlockStatus(nextGameNumber, effectiveGlobalBans, seriesGames);
      if (!unlockStatus.isUnlocked) {
        return;
      }

      const hasCurrentActions =
        !skipAutoSave && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      const currentDraftKey = `${currentGroup}::g${globalBans.gameNumber}`;
      const existingCurrentGame = seriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
      );

      // Preserve in-progress unsaved drafts in an isolated scratchpad instead of auto-saving them into seriesGames
      if (
        hasCurrentActions &&
        !existingCurrentGame?.locked &&
        !isSameRecordedDraft(existingCurrentGame, { ...draftToRecord, blueSideTeam: effectiveGlobalBans.blueSideTeam })
      ) {
        parkCurrentDraft(effectiveGlobalBans.blueSideTeam);
      } else if (!hasCurrentActions && !fromTeamHistory) {
        delete unsavedDraftsRef.current[currentDraftKey];
      }

      const targetDraftKey = `${currentGroup}::g${nextGameNumber}`;
      const unsavedTarget = unsavedDraftsRef.current[targetDraftKey];
      const targetGame = seriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === nextGameNumber,
      );

      if (!unsavedTarget && targetGame) {
        loadRecordedGame(targetGame, { gamesListOverride: seriesGames, globalBansOverride: effectiveGlobalBans });
        return;
      }

      restoreParkedDraft(targetDraftKey);
      const restoredGlobalBans = { ...effectiveGlobalBans, ...unsavedTarget?.globalBans };
      const synced = syncSeriesGlobalBans(restoredGlobalBans, seriesGames, nextGameNumber);
      setGlobalBans({
        ...restoredGlobalBans,
        ...synced,
        blueSideTeam: unsavedTarget?.blueSideTeam ?? effectiveGlobalBans.blueSideTeam,
        gameNumber: nextGameNumber,
      });
    },
    [
      globalBans,
      seriesGames,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      draftToRecord,
      loadRecordedGame,
      parkCurrentDraft,
      restoreParkedDraft,
      fromTeamHistory,
      unsavedDraftsRef,
      setGlobalBans,
    ],
  );

  const { deleteRecordedGame, deleteSeriesGroup, assignSeriesTournament, renameHistoryTournament, editHistorySeries } =
    useDraftHistoryActions({
      seriesGames, setSeriesGames, globalBans, setGlobalBans, fromTeamHistory, setFromTeamHistory,
      bluePicks, redPicks, blueBans, redBans, unsavedDraftsRef, parkCurrentDraft, restoreParkedDraft,
      loadRecordedGame, dispatch, setPredictError, removedGamesRef,
    });

  const startNewSeries = useCallback(
    (
      teamAName: string,
      teamBName: string,
      customSeriesName?: string,
      tournament: TournamentRef | null = null,
      { discardCurrentDraft = false }: { discardCurrentDraft?: boolean } = {},
    ) => {
      const hasAnyAction = bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;
      if (discardCurrentDraft) {
        if (!fromTeamHistory) {
          delete unsavedDraftsRef.current[`${resolveSeriesKey(globalBans)}::g${globalBans.gameNumber}`];
        }
      } else if (conflictingHero) {
        parkCurrentDraft();
      } else if (hasAnyAction && !fromTeamHistory && !saveCurrentDraftSnapshot("auto_switch")) {
        parkCurrentDraft();
      }

      const tA = teamAName.trim() || "TEAM A";
      const tB = teamBName.trim() || "TEAM B";
      const sName = customSeriesName?.trim() || `${tA} vs ${tB}`;

      setFromTeamHistory(false);
      dispatch({ type: "reset" });
      setPredictError(null);

      setGlobalBans({
        seriesName: sName,
        seriesId: createDraftGroupId(),
        tournament,
        teamAName: tA,
        teamBName: tB,
        teamAUsed: [],
        teamBUsed: [],
        universalBans: [],
        blueSideTeam: "A",
        gameNumber: 1,
      });
    },
    [bluePicks, redPicks, blueBans, redBans, conflictingHero, parkCurrentDraft, saveCurrentDraftSnapshot, fromTeamHistory, globalBans, unsavedDraftsRef, setFromTeamHistory, setPredictError, dispatch, setGlobalBans],
  );

  const switchSeries = useCallback(
    (groupName: string) => {
      const currentGroup = resolveSeriesKey(globalBans);
      const hasCurrentActions =
        !fromTeamHistory && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0;

      let nextSeriesGames = seriesGames;
      const previous = seriesGames.find(
        (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === globalBans.gameNumber,
      );
      if (conflictingHero || (hasCurrentActions && !previous?.locked && isLessComplete(draftToRecord, previous))) {
        parkCurrentDraft();
      } else if (hasCurrentActions) {
        if (!previous?.locked && !isSameRecordedDraft(previous, draftToRecord)) {
          const snapshot = createRecordedGame(previous?.winner);
          nextSeriesGames = commitSeriesGame(snapshot, currentGroup, "auto_switch", Boolean(previous));
          if (nextSeriesGames === seriesGames) parkCurrentDraft();
          else {
            delete unsavedDraftsRef.current[`${currentGroup}::g${globalBans.gameNumber}`];
          }
        }
      }

      const groupGames = nextSeriesGames.filter((g) => getGameSeriesKey(g) === groupName);
      if (groupGames.length === 0) return;

      const sorted = [...groupGames].sort((a, b) => a.gameNumber - b.gameNumber);
      const latest = sorted[sorted.length - 1];

      const latestIncomplete = latest.bluePicks.length < 5 || latest.redPicks.length < 5;
      const latestParked = unsavedDraftsRef.current[`${groupName}::g${latest.gameNumber}`];
      if (latestIncomplete && !latestParked) {
        loadRecordedGame(latest, { gamesListOverride: nextSeriesGames });
        return;
      }

      const { teamAName, teamBName } = getRecordedTeamNames(latest);
      const targetGameNumber = latestIncomplete ? latest.gameNumber : Math.min(latest.gameNumber + 1, 7);
      const nextBlueSide: TeamId = latest.blueSideTeam;

      const baseBans: GlobalBanState = {
        seriesName: getGameSeriesBaseName(latest),
        seriesTitle: latest.seriesTitle,
        seriesId: latest.seriesId,
        tournament: latest.tournament,
        teamAName,
        teamBName,
        teamAUsed: [],
        teamBUsed: [],
        universalBans: [],
        blueSideTeam: nextBlueSide,
        gameNumber: targetGameNumber,
      };
      const targetBans = { ...baseBans, ...unsavedDraftsRef.current[`${groupName}::g${targetGameNumber}`]?.globalBans };
      const synced = syncSeriesGlobalBans(targetBans, nextSeriesGames, targetGameNumber, [], groupName);
      const candidate: GlobalBanState = { ...baseBans, ...synced };
      const maxUnlocked = getMaxUnlockedGame(candidate, nextSeriesGames, groupName);
      const finalGameNumber = Math.min(targetGameNumber, maxUnlocked);
      const targetDraftKey = `${groupName}::g${finalGameNumber}`;
      const parked = unsavedDraftsRef.current[targetDraftKey];
      const recordedTarget = groupGames.find((g) => g.gameNumber === finalGameNumber);
      if (!parked && recordedTarget) {
        loadRecordedGame(recordedTarget, { gamesListOverride: nextSeriesGames, globalBansOverride: baseBans });
        return;
      }

      const restoredGlobalBans = { ...baseBans, ...parked?.globalBans };
      const finalSynced = finalGameNumber === targetGameNumber
        ? synced
        : syncSeriesGlobalBans(restoredGlobalBans, nextSeriesGames, finalGameNumber, [], groupName);

      restoreParkedDraft(targetDraftKey);
      setGlobalBans({
        ...restoredGlobalBans,
        ...finalSynced,
        gameNumber: finalGameNumber,
        blueSideTeam: parked?.blueSideTeam ?? nextBlueSide,
      });
    },
    [
      seriesGames,
      globalBans,
      bluePicks,
      redPicks,
      blueBans,
      redBans,
      createRecordedGame,
      draftToRecord,
      conflictingHero,
      loadRecordedGame,
      parkCurrentDraft,
      restoreParkedDraft,
      commitSeriesGame,
      fromTeamHistory,
      unsavedDraftsRef,
      setGlobalBans,
    ],
  );

  const clearAllHistory = useCallback(async (): Promise<boolean> => {
    if (seriesGames.some((g) => g.locked)) return false;

    if (persistSession) {
      clearingSessionRef.current = true;
      try {
        await inflightSessionSaveRef.current;
        const cleared = await deleteJson<DraftSessionPayload>("/draft/session");
        unsavedDraftsRef.current = {};
        removedGamesRef.current = {};
        lastPredictedKeyRef.current = "";
        applyRemoteSession({ ...cleared, league });
        setPredictError(null);
        setSyncError(null);
        return true;
      } catch {
        return false;
      } finally {
        clearingSessionRef.current = false;
      }
    }

    isHydratingRemoteRef.current = true;
    unsavedDraftsRef.current = {};
    removedGamesRef.current = {};
    lastPredictedKeyRef.current = "";
    setFromTeamHistory(false);
    dispatch({ type: "reset" });
    setGlobalBans(EMPTY_GLOBAL_BANS);
    setSeriesGames([]);
    setPredictError(null);
    lastSavedAtRef.current = Date.now();
    try {
      if (storageKey !== null) browserStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    return true;
  }, [seriesGames, persistSession, storageKey, applyRemoteSession, league, lastSavedAtRef, setSyncError, clearingSessionRef, isHydratingRemoteRef, setSeriesGames, unsavedDraftsRef, removedGamesRef, setPredictError, inflightSessionSaveRef, dispatch, lastPredictedKeyRef, setGlobalBans, setFromTeamHistory]);

  const importDraft = useCallback(
    (draft: {
      bluePicks: string[];
      redPicks: string[];
      blueBans: string[];
      redBans: string[];
      globalBans?: GlobalBanState;
      seriesGames?: RecordedDraftGame[];
    }) => {
      const reconstructed = reconstructDraftHistory({
        bluePicks: draft.bluePicks,
        redPicks: draft.redPicks,
        blueBans: draft.blueBans,
        redBans: draft.redBans,
      });
      setFromTeamHistory(false);
      dispatch({
        type: "hydrate",
        payload: {
          stepIndex: reconstructed.stepIndex,
          bluePicks: [...draft.bluePicks],
          redPicks: [...draft.redPicks],
          blueBans: [...draft.blueBans],
          redBans: [...draft.redBans],
          pickLanes: {},
          history: reconstructed.history,
          blueWinRate: DEFAULT_WIN_RATE,
          winHistory: [],
        },
      });
      if (draft.seriesGames) {
        setSeriesGames(draft.seriesGames);
      }
      if (draft.globalBans) {
        setGlobalBans(draft.globalBans);
      }
      setPredictError(null);
    },
    [setFromTeamHistory, setPredictError, dispatch, setGlobalBans, setSeriesGames],
  );

  return {
    selectGameNumber,
    saveCurrentDraftSnapshot,
    reportHistoryLimitBlocked,
    currentDraftSnapshot,
    startNewSeries,
    assignSeriesTournament,
    renameHistoryTournament,
    editHistorySeries,
    switchSeries,
    loadRecordedGame,
    deleteRecordedGame,
    deleteSeriesGroup,
    clearAllHistory,
    recordGameToSeries,
    setRecordedGameWinner,
    toggleRecordedGameLock,
    updateRecordedGameMeta,
    importSeriesGames,
    importDraft,
  };
}
