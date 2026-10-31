import { Match, MatchType } from "../prisma/generated";
import { TTApiMatch } from "../types/sync";

export const isRRMatch = (match: Match | TTApiMatch) => {
  const regularMatch = match as Match;
  const ttApiMatch = match as TTApiMatch;
  const dateParam = regularMatch.time || ttApiMatch.datetime;
  const dateObject = dateParam ? new Date(dateParam) : new Date();

  return dateObject.getMonth() >= 0 && dateObject.getMonth() <= 5;
};

/**
 * Picks our own team and the opponent out of a tt-api match.
 *
 * For a fixture between two of our own teams the API emits the match twice — once from
 * each team's perspective. On the second entry it sets `isDuplicate` and swaps
 * `teams.home`/`teams.away` so the perspective team comes first, while `isHomeGame`
 * keeps describing that perspective team. Without the flip both entries resolve to the
 * same team, which leaves one team with two matches and the other with none.
 */
export const resolveMatchTeams = (match: TTApiMatch) => {
  const allyIsListedHome = match.isDuplicate
    ? !match.isHomeGame
    : match.isHomeGame;

  return {
    allyTeamName: allyIsListedHome
      ? match.teams.home.name
      : match.teams.away.name,
    enemyName: allyIsListedHome ? match.teams.away.name : match.teams.home.name,
  };
};

export const isRR = () => {
  const currentDate = new Date();
  return currentDate.getMonth() >= 0 && currentDate.getMonth() <= 5;
};

/** tt-api has no match type; cup matches are recognized by their league name. */
export const matchTypeOf = (match: TTApiMatch): MatchType =>
  match.league.name.toLowerCase().includes("pokal")
    ? MatchType.CUP
    : MatchType.REGULAR;
