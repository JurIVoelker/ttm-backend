import { beforeEach, expect, test } from "bun:test";
import { dropAll } from "../../lib/db";
import { prisma } from "../../prisma/prisma";
import { MatchService } from "../../service/match-service";
import { PlayerService } from "../../service/player-service";
import { TeamService } from "../../service/team-service";
import { PlayerWithPositions } from "../../types/player";
import { defaultMatchData } from "../helpers/test-constants";

const teamService = new TeamService();
const playerService = new PlayerService();
const matchService = new MatchService();

beforeEach(async () => {
  await dropAll();
});

const setup = async () => {
  const [first, second, third, fourth] = await Promise.all(
    ["I", "II", "III", "IV"].map((roman, i) =>
      teamService.create({ name: `Erwachsene ${roman}`, groupIndex: i + 1 }),
    ),
  );
  const anna = await playerService.create({
    fullName: "Anna Abel",
    position: 1,
    teamSlug: third.slug,
  });
  const ben = await playerService.create({
    fullName: "Ben Berg",
    position: 1,
    teamSlug: fourth.slug,
  });
  return { first, second, third, fourth, anna, ben };
};

/** Saves the Meldung with the given team index per player (all others unchanged). */
const register = async (teamIndexByPlayer: Record<string, number | null>) => {
  const players = await playerService.findAll();
  await playerService.updatePositions(
    players.map((p) => ({
      ...p,
      positions: p.positions.flatMap((pos) => {
        const teamIndex = teamIndexByPlayer[p.id];
        if (teamIndex === null) return [];
        return [{ ...pos, teamIndex: teamIndex ?? pos.teamIndex }];
      }),
    })) as PlayerWithPositions[],
    "ERWACHSENE",
  );
};

const memberIds = async (slug: string) =>
  (await playerService.findByTeamSlug(slug)).map((p) => p.id).sort();

test("registering a member in a higher-ranked team removes them from the team and its upcoming lineups", async () => {
  const { third, anna, ben } = await setup();
  await teamService.setMembers(third.slug, [anna.id, ben.id]);
  const match = await matchService.create({
    teamSlug: third.slug,
    data: {
      ...defaultMatchData,
      time: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
    },
  });
  await matchService.setLineup({
    matchId: match.id,
    playerIds: [anna.id, ben.id],
  });

  await register({ [anna.id]: 2 });

  // Ben is registered in a lower-ranked team and may keep playing up
  expect(await memberIds(third.slug)).toEqual([ben.id]);
  const updated = await matchService.getMatchById(match.id, third.slug);
  expect(updated!.lineup.map((p) => p.id)).toEqual([ben.id]);
});

test("a member stays in the teams they may still play in", async () => {
  const { first, second, third, anna } = await setup();
  for (const team of [first, second, third])
    await teamService.setMembers(team.slug, [anna.id]);

  await register({ [anna.id]: 2 });

  expect(await memberIds(first.slug)).toEqual([anna.id]);
  expect(await memberIds(second.slug)).toEqual([anna.id]);
  expect(await memberIds(third.slug)).toEqual([]);
});

test("a member without a position anymore is removed from all teams of the type", async () => {
  const { second, third, anna } = await setup();
  await teamService.setMembers(second.slug, [anna.id]);
  await teamService.setMembers(third.slug, [anna.id]);

  await register({ [anna.id]: null });

  expect(await memberIds(second.slug)).toEqual([]);
  expect(await memberIds(third.slug)).toEqual([]);
});

test("a player registered in a higher-ranked team cannot be added as a member", async () => {
  const { fourth, anna, ben } = await setup();
  await teamService.setMembers(fourth.slug, [ben.id]);

  await expect(
    teamService.setMembers(fourth.slug, [anna.id, ben.id]),
  ).rejects.toThrow("higher-ranked team");
  expect(await memberIds(fourth.slug)).toEqual([ben.id]);
});

test("saving drops an existing member who is registered in a higher-ranked team", async () => {
  const { third, anna, ben } = await setup();
  await teamService.setMembers(third.slug, [anna.id, ben.id]);
  // Data from before the position import cleaned up such members
  await prisma.playerPosition.updateMany({
    where: { playerId: anna.id },
    data: { teamIndex: 2 },
  });

  const { memberCount } = await teamService.setMembers(third.slug, [
    anna.id,
    ben.id,
  ]);

  expect(memberCount).toBe(1);
  expect(await memberIds(third.slug)).toEqual([ben.id]);
});
