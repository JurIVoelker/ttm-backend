import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { dropAll } from "../../lib/db";
import { resolveActor } from "../../lib/permissions";
import { LeaderService } from "../../service/leader-service";
import { MatchService } from "../../service/match-service";
import { PlayerService } from "../../service/player-service";
import { TeamService } from "../../service/team-service";
import { SyncService } from "../../service/sync-service";
import {
  executeConfirmedToolCall,
  startToolCall,
} from "../../service/chat/run-tool";
import { toolsForSet } from "../../service/chat/tools";
import { prisma } from "../../prisma/prisma";
import { TTApiMatch } from "../../types/sync";
import { defaultMatchData, defaultUser } from "../helpers/test-constants";
import {
  fixtureMatch,
  REGULAR_AWAY_ID,
  REGULAR_HOME_ID,
} from "../fixtures/tt-api-matches";

const teamService = new TeamService();
const leaderService = new LeaderService();
const playerService = new PlayerService();
const matchService = new MatchService();

beforeEach(async () => {
  await dropAll();
});

// Leader of "Erwachsene II" only; "Erwachsene I" belongs to someone else.
const setup = async () => {
  const first = await teamService.create({
    name: "Erwachsene I",
    groupIndex: 1,
  });
  const second = await teamService.create({
    name: "Erwachsene II",
    groupIndex: 2,
  });
  const leader = await leaderService.create(defaultUser);
  await teamService.addLeader({ teamSlug: second.slug, leaderId: leader.id });
  const firstMatch = await matchService.create({
    data: defaultMatchData,
    teamSlug: first.slug,
  });
  const secondMatch = await matchService.create({
    data: defaultMatchData,
    teamSlug: second.slug,
  });
  const player = await playerService.create({
    fullName: "Second Team Player",
    position: 1,
    teamSlug: second.slug,
  });
  await playerService.addToTeam(player.id, second.slug);
  const actor = await resolveActor(defaultUser.email);
  return { first, second, firstMatch, secondMatch, player, actor };
};

test("leaders can read all teams", async () => {
  const { actor } = await setup();

  const outcome = await startToolCall("list_teams", {}, actor);

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(false);
  expect((outcome.result as { count: number }).count).toBe(2);
});

test("write tools are not executed but return a confirmation preview", async () => {
  const { second, secondMatch, player, actor } = await setup();

  const outcome = await startToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [player.id] },
    actor,
  );

  expect(outcome.kind).toBe("confirm");
  const match = await prisma.match.findUnique({
    where: { id: secondMatch.id },
    include: { lineup: true },
  });
  expect(match!.lineup).toHaveLength(0);
});

test("confirmed write action is executed", async () => {
  const { second, secondMatch, player, actor } = await setup();

  const { isError } = await executeConfirmedToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [player.id] },
    actor,
  );

  expect(isError).toBe(false);
  const match = await prisma.match.findUnique({
    where: { id: secondMatch.id },
    include: { lineup: true },
  });
  expect(match!.lineup.map((p) => p.id)).toEqual([player.id]);
});

test("leaders cannot change teams they don't lead", async () => {
  const { first, firstMatch, actor } = await setup();

  const outcome = await startToolCall(
    "set_lineup",
    { teamSlug: first.slug, matchId: firstMatch.id, playerIds: [] },
    actor,
  );

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
});

test("lineup rule is enforced for chat actions", async () => {
  const { second, secondMatch, actor } = await setup();
  const higher = await playerService.create({
    fullName: "First Team Player",
    position: 1,
    teamSlug: "Erwachsene-I",
  });

  const outcome = await startToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [higher.id] },
    actor,
  );

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
  expect(JSON.stringify(outcome.result)).toContain("higher-ranked team");
});

test("admin tools are hidden from and refused for leaders", async () => {
  const { actor } = await setup();

  expect(toolsForSet("leader").map((t) => t.name)).not.toContain("list_admins");

  const outcome = await startToolCall("list_admins", {}, actor);
  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
  expect(JSON.stringify(outcome.result)).toContain("Unknown tool");
});

test("permissions are re-checked when a confirmed action runs", async () => {
  const { second, secondMatch, player, actor } = await setup();
  const outcome = await startToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [player.id] },
    actor,
  );
  expect(outcome.kind).toBe("confirm");

  // Leader loses the team before confirming
  const leader = await leaderService.findByEmail(defaultUser.email);
  await prisma.team.update({
    where: { slug: second.slug },
    data: { leaders: { disconnect: { id: leader!.id } } },
  });
  const freshActor = await resolveActor(defaultUser.email);

  const { isError } = await executeConfirmedToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [player.id] },
    freshActor,
  );
  expect(isError).toBe(true);
});

const nextNovember = `${new Date().getFullYear() + 1}-11-14T10:00:00.000Z`;

// Default: Erwachsene II (managed by the leader) and Erwachsene III (no such team)
const mockSyncSource = (
  matches: TTApiMatch[] = [REGULAR_HOME_ID, REGULAR_AWAY_ID].map((id) => ({
    ...fixtureMatch(id),
    datetime: nextNovember,
  })),
) =>
  // A fresh response per call: getData() filters the response object in place
  spyOn(SyncService.prototype, "fetchMatches").mockImplementation(async () => ({
    matches: [...matches],
    meta: { expiresAt: nextNovember },
  }));

let syncSource: ReturnType<typeof mockSyncSource> | undefined;
afterEach(() => {
  syncSource?.mockRestore();
  syncSource = undefined;
});

test("list_sync_matches shows only missing matches of existing teams", async () => {
  const { actor } = await setup();
  syncSource = mockSyncSource();

  const outcome = await startToolCall("list_sync_matches", {}, actor);

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(false);
  const result = outcome.result as {
    count: number;
    items: { syncId: string; teamSlug: string }[];
  };
  expect(result.count).toBe(1);
  expect(result.items[0]).toMatchObject({
    syncId: REGULAR_HOME_ID,
    teamSlug: "Erwachsene-II",
  });
});

test("sync_team_matches adds the missing matches after confirmation", async () => {
  const { second, actor } = await setup();
  syncSource = mockSyncSource();

  const outcome = await startToolCall(
    "sync_team_matches",
    { teamSlugs: [second.slug] },
    actor,
  );
  expect(outcome.kind).toBe("confirm");
  expect(
    await prisma.match.findUnique({ where: { id: REGULAR_HOME_ID } }),
  ).toBeNull();

  const { isError } = await executeConfirmedToolCall(
    "sync_team_matches",
    { teamSlugs: [second.slug] },
    actor,
  );
  expect(isError).toBe(false);
  const match = await prisma.match.findUnique({
    where: { id: REGULAR_HOME_ID },
  });
  expect(match?.teamSlug).toBe(second.slug);

  // Nothing left to sync
  const again = await startToolCall(
    "sync_team_matches",
    { teamSlugs: [second.slug] },
    actor,
  );
  expect(again.kind).toBe("result");
  if (again.kind !== "result") return;
  expect(again.isError).toBe(true);
});

test("sync_team_matches is refused for teams the leader does not manage", async () => {
  const { first, actor } = await setup();
  syncSource = mockSyncSource();

  const outcome = await startToolCall(
    "sync_team_matches",
    { teamSlugs: [first.slug] },
    actor,
  );

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
  expect(JSON.stringify(outcome.result)).toContain("Only team leaders");
});

test("sync tools only use Vorrunde matches while Rückrunde sync is off", async () => {
  const { second, actor } = await setup();
  const vorrunde = { ...fixtureMatch(REGULAR_HOME_ID), datetime: nextNovember };
  const rueckrunde = {
    ...fixtureMatch(REGULAR_HOME_ID),
    id: REGULAR_HOME_ID.replace("_vr_", "_rr_"),
    datetime: `${new Date().getFullYear() + 2}-03-06T10:00:00.000Z`,
  };
  syncSource = mockSyncSource([vorrunde, rueckrunde]);
  const syncService = new SyncService();
  const listedIds = async () => {
    const outcome = await startToolCall("list_sync_matches", {}, actor);
    if (outcome.kind !== "result") throw new Error("expected a result");
    return (outcome.result as { items: { syncId: string }[] }).items.map(
      (i) => i.syncId,
    );
  };

  await syncService.updateSettings(undefined, false);
  expect(await listedIds()).toEqual([vorrunde.id]);

  await executeConfirmedToolCall(
    "sync_team_matches",
    { teamSlugs: [second.slug] },
    actor,
  );
  expect(
    await prisma.match.findUnique({ where: { id: vorrunde.id } }),
  ).not.toBeNull();
  expect(
    await prisma.match.findUnique({ where: { id: rueckrunde.id } }),
  ).toBeNull();

  await syncService.updateSettings(undefined, true);
  expect(await listedIds()).toEqual([rueckrunde.id]);
});

test("a second match of the same team at the same time is refused", async () => {
  const { second, actor } = await setup();

  const outcome = await startToolCall(
    "create_match",
    { teamSlug: second.slug, ...defaultMatchData },
    actor,
  );

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
  expect(JSON.stringify(outcome.result)).toContain("already has a match");
});

test("sync does not offer matches that were already entered by hand", async () => {
  const { second, actor } = await setup();
  const api = { ...fixtureMatch(REGULAR_HOME_ID), datetime: nextNovember };
  syncSource = mockSyncSource([api]);
  await matchService.create({
    data: { ...defaultMatchData, time: nextNovember },
    teamSlug: second.slug,
  });

  const outcome = await startToolCall(
    "sync_team_matches",
    { teamSlugs: [second.slug] },
    actor,
  );

  expect(outcome.kind).toBe("result");
  expect(await prisma.match.findUnique({ where: { id: api.id } })).toBeNull();
});

test("members need a position in the team's type", async () => {
  const { second, player, actor } = await setup();
  const unregistered = await playerService.create({ fullName: "No Position" });

  const outcome = await startToolCall(
    "set_team_members",
    { teamSlug: second.slug, playerIds: [player.id, unregistered.id] },
    actor,
  );

  expect(outcome.kind).toBe("result");
  if (outcome.kind !== "result") return;
  expect(outcome.isError).toBe(true);
  expect(JSON.stringify(outcome.result)).toContain("No Position");
});

test("removed members are taken out of upcoming lineups", async () => {
  const { second, secondMatch, player, actor } = await setup();
  await matchService.setLineup({
    matchId: secondMatch.id,
    playerIds: [player.id],
  });

  const outcome = await startToolCall(
    "set_team_members",
    { teamSlug: second.slug, playerIds: [] },
    actor,
  );
  expect(outcome.kind).toBe("confirm");
  if (outcome.kind !== "confirm") return;
  expect(outcome.preview.details.join("\n")).toContain(
    "wird aus der Aufstellung",
  );

  await executeConfirmedToolCall(
    "set_team_members",
    { teamSlug: second.slug, playerIds: [] },
    actor,
  );
  const match = await prisma.match.findUnique({
    where: { id: secondMatch.id },
    include: { lineup: true },
  });
  expect(match?.lineup).toEqual([]);
});

test("the lineup preview warns about collisions", async () => {
  const { second, secondMatch, player, actor } = await setup();
  const other = await matchService.create({
    data: {
      ...defaultMatchData,
      enemyName: "Other",
      time: new Date(secondMatch.time.getTime() + 2 * 3600e3).toISOString(),
    },
    teamSlug: second.slug,
  });
  await matchService.setLineup({ matchId: other.id, playerIds: [player.id] });

  const outcome = await startToolCall(
    "set_lineup",
    { teamSlug: second.slug, matchId: secondMatch.id, playerIds: [player.id] },
    actor,
  );

  expect(outcome.kind).toBe("confirm");
  if (outcome.kind !== "confirm") return;
  expect(outcome.preview.details.join("\n")).toContain("Kollision");
});
