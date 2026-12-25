import { beforeEach, expect, test } from "bun:test";
import { dropAll } from "../../lib/db";
import { MatchService } from "../../service/match-service";
import { PlayerService } from "../../service/player-service";
import { TeamService } from "../../service/team-service";
import { defaultMatchData } from "../helpers/test-constants";

const teamService = new TeamService();
const playerService = new PlayerService();
const matchService = new MatchService();

beforeEach(async () => {
  await dropAll();
});

const HOUR = 60 * 60 * 1000;
// Fixed reference time, 10 days ahead
const base = new Date(Date.now() + 10 * 24 * HOUR);
base.setHours(12, 0, 0, 0);
const at = (hoursFromBase: number) =>
  new Date(base.getTime() + hoursFromBase * HOUR);

const setup = async () => {
  const first = await teamService.create({
    name: "Erwachsene I",
    groupIndex: 1,
  });
  const second = await teamService.create({
    name: "Erwachsene II",
    groupIndex: 2,
  });
  const anna = await playerService.create({
    fullName: "Anna Abel",
    position: 1,
    teamSlug: second.slug,
  });
  const ben = await playerService.create({
    fullName: "Ben Berg",
    position: 2,
    teamSlug: second.slug,
  });
  return { first, second, anna, ben };
};

const createMatch = async (
  teamSlug: string,
  time: Date,
  playerIds: string[] = [],
) => {
  const match = await matchService.create({
    teamSlug,
    data: {
      ...defaultMatchData,
      enemyName: `Gegner ${time.toISOString()}`,
      time: time.toISOString(),
    },
  });
  if (playerIds.length)
    await matchService.setLineup({ matchId: match.id, playerIds });
  return match;
};

const find = (teamSlug?: string, from = at(-24), to = at(48)) =>
  matchService.findCollisions({ from, to, teamSlug });

test("player in two lineups of overlapping matches is a collision", async () => {
  const { first, second, anna, ben } = await setup();
  const a = await createMatch(first.slug, at(0), [anna.id]);
  const b = await createMatch(second.slug, at(2), [anna.id, ben.id]);

  const collisions = await find();

  expect(collisions).toHaveLength(1);
  expect(collisions[0].matches.map((m) => m.id)).toEqual([a.id, b.id]);
  expect(collisions[0].players.map((p) => p.fullName)).toEqual(["Anna Abel"]);
  expect(collisions[0].minutesApart).toBe(120);
});

test("overlapping matches without a shared lineup player are no collision", async () => {
  const { first, second, anna, ben } = await setup();
  await createMatch(first.slug, at(0), [anna.id]);
  await createMatch(second.slug, at(1), [ben.id]);

  expect(await find()).toHaveLength(0);
});

test("a match lasts 4 hours: 4h apart is fine, less is a collision", async () => {
  const { first, second, anna } = await setup();
  const start = await createMatch(first.slug, at(0), [anna.id]);
  const fourHoursLater = await createMatch(second.slug, at(4), [anna.id]);
  expect(await find()).toHaveLength(0);

  // Another team: two matches of one team that close together are a duplicate
  const third = await teamService.create({
    name: "Erwachsene III",
    groupIndex: 3,
  });
  const almostFourHoursLater = await createMatch(third.slug, at(3.99), [
    anna.id,
  ]);
  const pairs = (await find()).map((c) => c.matches.map((m) => m.id));
  expect(pairs).toContainEqual([start.id, almostFourHoursLater.id]);
  expect(pairs).not.toContainEqual([start.id, fourHoursLater.id]);
});

test("availability votes alone are no collision", async () => {
  const { first, second, anna } = await setup();
  const a = await createMatch(first.slug, at(0));
  const b = await createMatch(second.slug, at(1));
  for (const match of [a, b]) {
    await matchService.vote({
      availability: "AVAILABLE",
      matchId: match.id,
      teamSlug: match.teamSlug,
      playerId: anna.id,
    });
  }

  expect(await find()).toHaveLength(0);
});

test("matches still running at the start of the range are included", async () => {
  const { first, second, anna } = await setup();
  await createMatch(first.slug, at(0), [anna.id]);
  await createMatch(second.slug, at(3), [anna.id]);

  // Range starts after the first match began, while it is still running
  expect(await find(undefined, at(3), at(48))).toHaveLength(1);
  // Both matches are over before the range starts
  expect(await find(undefined, at(8), at(48))).toHaveLength(0);
});

test("team filter only returns collisions involving that team", async () => {
  const { first, second, anna } = await setup();
  const third = await teamService.create({
    name: "Erwachsene III",
    groupIndex: 3,
  });
  await createMatch(second.slug, at(0), [anna.id]);
  await createMatch(third.slug, at(1), [anna.id]);

  expect(await find(first.slug)).toHaveLength(0);
  expect(await find(second.slug)).toHaveLength(1);
});

test("occupied players are listed for every overlapping match of the team", async () => {
  const { first, second, anna, ben } = await setup();
  const own = await createMatch(second.slug, at(0), [ben.id]);
  const overlapping = await createMatch(first.slug, at(2), [anna.id]);
  await createMatch(first.slug, at(-4), [ben.id]); // exactly 4h apart

  // Anna is not in the own lineup yet, the leader is warned before selecting her
  expect(await matchService.getOccupiedPlayers(second.slug)).toEqual([
    {
      matchId: own.id,
      playerId: anna.id,
      otherMatch: {
        id: overlapping.id,
        teamName: "Erwachsene I",
        enemyName: overlapping.enemyName,
        time: overlapping.time,
      },
    },
  ]);
});

test("a match's own lineup does not occupy its players", async () => {
  const { second, anna } = await setup();
  await createMatch(second.slug, at(0), [anna.id]);

  expect(await matchService.getOccupiedPlayers(second.slug)).toEqual([]);
});
