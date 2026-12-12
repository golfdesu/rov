import type { Message } from "../i18n/language";
import { useCallback } from "react";
import {
  type GlobalBanState,
  type HistorySeriesEdit,
  type RecordedDraftGame,
  type TeamId,
  type TournamentRef,
} from "../types/draft";
import {
  getGameSeriesKey,
  getMaxUnlockedGame,
  resolveSeriesBaseName,
  resolveSeriesKey,
  setRecordedTeamNames,
  syncSeriesGlobalBans,
} from "../utils/draft";
import type { ActionDispatch,Dispatch,RefObject,SetStateAction } from "react";
import type { DraftAction } from "../utils/draft";
import type { ParkedDraft, RemovedGames } from "../utils/draftSession";

interface DraftHistoryActions {
  seriesGames: RecordedDraftGame[];
  setSeriesGames: Dispatch<SetStateAction<RecordedDraftGame[]>>;
  globalBans: GlobalBanState;
  setGlobalBans: Dispatch<SetStateAction<GlobalBanState>>;
  fromTeamHistory: boolean;
  setFromTeamHistory: Dispatch<SetStateAction<boolean>>;
  bluePicks: string[];
  redPicks: string[];
  blueBans: string[];
  redBans: string[];
  unsavedDraftsRef: RefObject<Record<string, ParkedDraft>>;
  parkCurrentDraft: () => void;
  restoreParkedDraft: (draftKey: string) => void;
  loadRecordedGame: (game: RecordedDraftGame, options?: {
    gamesListOverride?: RecordedDraftGame[];
    globalBansOverride?: GlobalBanState;
  }) => void;
  dispatch: ActionDispatch<[DraftAction]>;
  setPredictError: Dispatch<SetStateAction<Message | null>>;
  removedGamesRef: RefObject<RemovedGames>;
}

export function useDraftHistoryActions({
  seriesGames, setSeriesGames, globalBans, setGlobalBans, fromTeamHistory, setFromTeamHistory,
  bluePicks, redPicks, blueBans, redBans, unsavedDraftsRef, parkCurrentDraft, restoreParkedDraft,
  loadRecordedGame, dispatch, setPredictError, removedGamesRef,
}: DraftHistoryActions) {
  const deleteRecordedGame = useCallback(
    (id: string) => {
      const deleted = seriesGames.find((g) => g.id === id);
      if (deleted?.locked) return;
      const nextSeriesGames = seriesGames.filter((g) => g.id !== id);
      setSeriesGames(nextSeriesGames);
      if (deleted) {
        removedGamesRef.current = { ...removedGamesRef.current, [id]: "game" };
        const deletedGroup = getGameSeriesKey(deleted);
        delete unsavedDraftsRef.current[`${deletedGroup}::g${deleted.gameNumber}`];
        if (fromTeamHistory) return;
        const currentGroup = resolveSeriesKey(globalBans);
        if (deletedGroup !== currentGroup) return;

        const isDeletedActiveGame = deleted.gameNumber === globalBans.gameNumber;
        const synced = syncSeriesGlobalBans(globalBans, nextSeriesGames, globalBans.gameNumber, [deleted]);
        const candidate: GlobalBanState = {
          ...globalBans,
          ...synced,
        };
        const maxUnlocked = getMaxUnlockedGame(candidate, nextSeriesGames);
        const clampedGame = Math.min(globalBans.gameNumber, maxUnlocked);
        const finalSynced =
          clampedGame !== globalBans.gameNumber
            ? syncSeriesGlobalBans(candidate, nextSeriesGames, clampedGame)
            : synced;
        const finalState: GlobalBanState = {
          ...globalBans,
          ...finalSynced,
          gameNumber: clampedGame,
        };

        if (clampedGame !== globalBans.gameNumber) {
          if (!isDeletedActiveGame && bluePicks.length + redPicks.length + blueBans.length + redBans.length > 0) {
            parkCurrentDraft();
          }
          const targetDraftKey = `${currentGroup}::g${clampedGame}`;
          const parked = unsavedDraftsRef.current[targetDraftKey];
          const targetGame = nextSeriesGames.find(
            (g) => getGameSeriesKey(g) === currentGroup && g.gameNumber === clampedGame,
          );
          if (targetGame && !parked) {
            loadRecordedGame(targetGame, { gamesListOverride: nextSeriesGames, globalBansOverride: finalState });
          } else {
            const nextBlueSide: TeamId =
              deleted.gameNumber === clampedGame ? deleted.blueSideTeam : globalBans.blueSideTeam;
            restoreParkedDraft(targetDraftKey);
            setGlobalBans({
              ...finalState,
              blueSideTeam: parked?.blueSideTeam ?? nextBlueSide,
            });
          }
          return;
        }

        if (isDeletedActiveGame) {
          setFromTeamHistory(false);
          dispatch({ type: "reset" });
          setPredictError(null);
          setGlobalBans({
            ...finalState,
            blueSideTeam: deleted.blueSideTeam,
          });
          return;
        }

        setGlobalBans(finalState);
      }
    },
    [seriesGames, globalBans, bluePicks, redPicks, blueBans, redBans, parkCurrentDraft, loadRecordedGame, restoreParkedDraft, fromTeamHistory, unsavedDraftsRef, removedGamesRef, setSeriesGames, setPredictError, setGlobalBans, setFromTeamHistory, dispatch],
  );

  const deleteSeriesGroup = useCallback(
    (groupName: string) => {
      if (seriesGames.some((g) => getGameSeriesKey(g) === groupName && g.locked)) return;
      for (let gameNumber = 1; gameNumber <= 7; gameNumber++) {
        delete unsavedDraftsRef.current[`${groupName}::g${gameNumber}`];
      }
      const removed = seriesGames.filter((g) => getGameSeriesKey(g) === groupName);
      removedGamesRef.current = {
        ...removedGamesRef.current,
        ...Object.fromEntries(removed.map((g) => [g.id, "series" as const])),
      };
      setSeriesGames((prev) => prev.filter((g) => getGameSeriesKey(g) !== groupName));
      if (!fromTeamHistory && resolveSeriesKey(globalBans) === groupName) {
        setFromTeamHistory(false);
        dispatch({ type: "reset" });
        setPredictError(null);
        setGlobalBans((prev) => ({
          ...prev,
          teamAUsed: [],
          teamBUsed: [],
          gameNumber: 1,
        }));
      }
    },
    [seriesGames, globalBans, fromTeamHistory, dispatch, unsavedDraftsRef, removedGamesRef, setSeriesGames, setPredictError, setFromTeamHistory, setGlobalBans],
  );

  const assignSeriesTournament = useCallback((seriesKeys: ReadonlySet<string>, tournament: TournamentRef | null) => {
    setSeriesGames((games) => games.map((game) =>
      seriesKeys.has(getGameSeriesKey(game)) ? { ...game, tournament } : game,
    ));
    if (!fromTeamHistory) {
      setGlobalBans((state) => seriesKeys.has(resolveSeriesKey(state)) ? { ...state, tournament } : state);
    }
  }, [fromTeamHistory, setSeriesGames, setGlobalBans]);

  const renameHistoryTournament = useCallback((key: string, name: string) => {
    const tournament = { id: key, name };
    setSeriesGames((games) => games.map((game) => game.tournament?.id === key ? { ...game, tournament } : game));
    if (!fromTeamHistory) {
      setGlobalBans((state) => state.tournament?.id === key ? { ...state, tournament } : state);
    }
  }, [fromTeamHistory, setSeriesGames, setGlobalBans]);

  const editHistorySeries = useCallback((key: string, edit: HistorySeriesEdit) => {
    const { seriesTitle, gameName, teams, tournament } = edit;
    const seriesChange = {
      ...(seriesTitle !== undefined ? { seriesTitle } : {}),
      ...(tournament !== undefined ? { tournament } : {}),
    };
    const gameChange = gameName !== undefined ? { gameName, gameNameShared: true } : {};
    setSeriesGames((games) => games.map((game) => {
      if (getGameSeriesKey(game) !== key) return game;
      const updated = { ...game, ...seriesChange, ...gameChange };
      return teams ? setRecordedTeamNames(updated, teams) : updated;
    }));
    const namesChanged = teams !== undefined || seriesTitle !== undefined;
    if (!fromTeamHistory && (namesChanged || tournament !== undefined)) {
      setGlobalBans((state) => resolveSeriesKey(state) === key
        ? { ...state, ...(namesChanged ? { seriesName: resolveSeriesBaseName(state) } : {}), ...seriesChange, ...teams }
        : state);
    }
  }, [fromTeamHistory, setSeriesGames, setGlobalBans]);

  return { deleteRecordedGame, deleteSeriesGroup, assignSeriesTournament, renameHistoryTournament, editHistorySeries };
}
