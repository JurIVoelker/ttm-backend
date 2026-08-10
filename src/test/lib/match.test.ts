import { describe, expect, test } from "bun:test";
import { resolveMatchTeams } from "../../lib/match";
import {
  CUP_AWAY_ID,
  DERBY_JU15_DUPLICATE_ID,
  DERBY_JU15_PRIMARY_ID,
  DERBY_RR_DUPLICATE_ID,
  DERBY_RR_PRIMARY_ID,
  DERBY_VR_DUPLICATE_ID,
  DERBY_VR_PRIMARY_ID,
  fixtureMatch,
  REGULAR_AWAY_ID,
  REGULAR_HOME_ID,
} from "../fixtures/tt-api-matches";

describe("resolveMatchTeams", () => {
  test("regular home game: our team is the listed home team", () => {
    expect(resolveMatchTeams(fixtureMatch(REGULAR_HOME_ID))).toEqual({
      allyTeamName: "Erwachsene II",
      enemyName: "ASV Joola Landau",
    });
  });

  test("regular away game: our team is the listed away team", () => {
    expect(resolveMatchTeams(fixtureMatch(REGULAR_AWAY_ID))).toEqual({
      allyTeamName: "Erwachsene III",
      enemyName: "TTC Büchelberg II",
    });
  });

  test("cup away game keeps the league nickname as the ally name", () => {
    expect(resolveMatchTeams(fixtureMatch(CUP_AWAY_ID))).toEqual({
      allyTeamName: "KKP E IV",
      enemyName: "VfB Hochstadt IV",
    });
  });

  // The bug: both derby entries used to resolve to the same team, so one team got the
  // fixture twice and the other got nothing.
  test("own-club derby resolves each entry to a different team", () => {
    const primary = resolveMatchTeams(fixtureMatch(DERBY_VR_PRIMARY_ID));
    const duplicate = resolveMatchTeams(fixtureMatch(DERBY_VR_DUPLICATE_ID));

    expect(primary).toEqual({
      allyTeamName: "Jugend 19 II",
      enemyName: "Jugend 19 III",
    });
    expect(duplicate).toEqual({
      allyTeamName: "Jugend 19 III",
      enemyName: "Jugend 19 II",
    });
    expect(primary.allyTeamName).not.toBe(duplicate.allyTeamName);
  });

  test("own-club derby return leg resolves each entry to a different team", () => {
    expect(resolveMatchTeams(fixtureMatch(DERBY_RR_PRIMARY_ID))).toEqual({
      allyTeamName: "Jugend 19 III",
      enemyName: "Jugend 19 II",
    });
    expect(resolveMatchTeams(fixtureMatch(DERBY_RR_DUPLICATE_ID))).toEqual({
      allyTeamName: "Jugend 19 II",
      enemyName: "Jugend 19 III",
    });
  });

  test("own-club derby of another age group behaves the same", () => {
    expect(resolveMatchTeams(fixtureMatch(DERBY_JU15_PRIMARY_ID))).toEqual({
      allyTeamName: "Jugend 15 II",
      enemyName: "Jugend 15 I",
    });
    expect(resolveMatchTeams(fixtureMatch(DERBY_JU15_DUPLICATE_ID))).toEqual({
      allyTeamName: "Jugend 15 I",
      enemyName: "Jugend 15 II",
    });
  });

  test("isHomeGame is left untouched - it already describes our team", () => {
    // Jugend 19 III plays this one away even though the duplicate entry lists them as home.
    const duplicate = fixtureMatch(DERBY_VR_DUPLICATE_ID);
    expect(duplicate.teams.home.name).toBe("Jugend 19 III");
    expect(duplicate.isHomeGame).toBe(false);
    expect(resolveMatchTeams(duplicate).allyTeamName).toBe("Jugend 19 III");
  });
});
