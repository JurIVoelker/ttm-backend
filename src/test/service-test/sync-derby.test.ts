import { beforeEach, describe, expect, spyOn, test } from "bun:test";
import { SyncService } from "../../service/sync-service";
import { NotificationService } from "../../service/notification-service";
import { TeamService } from "../../service/team-service";
import { dropAll } from "../../lib/db";
import { prisma } from "../../prisma/prisma";
import {
  DERBY_VR_DUPLICATE_ID,
  DERBY_VR_PRIMARY_ID,
  fixtureMatch,
} from "../fixtures/tt-api-matches";

const syncService = new SyncService();
const teamService = new TeamService();

const JU19_II = "Jugend 19 II";
const JU19_III = "Jugend 19 III";
const JU19_II_SLUG = "Jugend-19-II";
const JU19_III_SLUG = "Jugend-19-III";

const primary = fixtureMatch(DERBY_VR_PRIMARY_ID);
const duplicate = fixtureMatch(DERBY_VR_DUPLICATE_ID);

const createDerbyTeams = async () => {
  await teamService.create({ name: JU19_II, groupIndex: 2 });
  await teamService.create({ name: JU19_III, groupIndex: 3 });
};

/** Recreates what the old sync produced: both halves of the derby on Jugend 19 II. */
const seedBrokenState = async () => {
  for (const match of [primary, duplicate]) {
    await prisma.match.create({
      data: {
        id: match.id,
        time: new Date(match.datetime),
        isHomeGame: match.isHomeGame,
        teamSlug: JU19_II_SLUG,
        enemyName: JU19_III,
        type: "REGULAR",
        location: {
          create: {
            city: `${match.location.address.city} ${match.location.address.zip}`,
            streetAddress: match.location.address.street,
            hallName: match.location.name,
          },
        },
      },
    });
  }
};

describe("own-club derby sync", () => {
  beforeEach(async () => {
    await dropAll();
  });

  test("addMissingMatches puts one match on each participating team", async () => {
    await createDerbyTeams();

    const result = await syncService.addMissingMatches([primary, duplicate]);

    expect(result.failedSyncs).toHaveLength(0);
    expect(result.successfulSyncs).toHaveLength(2);

    const homeMatch = await prisma.match.findUniqueOrThrow({
      where: { id: primary.id },
    });
    expect(homeMatch.teamSlug).toBe(JU19_II_SLUG);
    expect(homeMatch.enemyName).toBe(JU19_III);
    expect(homeMatch.isHomeGame).toBe(true);

    const awayMatch = await prisma.match.findUniqueOrThrow({
      where: { id: duplicate.id },
    });
    expect(awayMatch.teamSlug).toBe(JU19_III_SLUG);
    expect(awayMatch.enemyName).toBe(JU19_II);
    expect(awayMatch.isHomeGame).toBe(false);

    expect(
      await prisma.match.count({ where: { teamSlug: JU19_II_SLUG } }),
    ).toBe(1);
    expect(
      await prisma.match.count({ where: { teamSlug: JU19_III_SLUG } }),
    ).toBe(1);
  });

  test("findMisassignedMatches flags only the row on the wrong team", async () => {
    await createDerbyTeams();
    await seedBrokenState();

    const misassigned = await syncService.findMisassignedMatches([
      primary,
      duplicate,
    ]);

    expect(misassigned).toHaveLength(1);
    expect(misassigned[0]?.match.id).toBe(duplicate.id);
    expect(misassigned[0]?.match.teamSlug).toBe(JU19_II_SLUG);
    expect(misassigned[0]?.expectedTeamSlug).toBe(JU19_III_SLUG);
  });

  test("findMisassignedMatches reports nothing once the matches are correct", async () => {
    await createDerbyTeams();
    await syncService.addMissingMatches([primary, duplicate]);

    expect(
      await syncService.findMisassignedMatches([primary, duplicate]),
    ).toEqual([]);
  });

  test("findMisassignedMatches ignores matches whose team is unknown", async () => {
    // No teams exist at all, so nothing can be resolved — and nothing must be deleted.
    await prisma.team.create({
      data: {
        name: JU19_II,
        slug: JU19_II_SLUG,
        groupIndex: 2,
        type: "JUGEND_19",
        inviteToken: "unknown-team-test-token",
      },
    });
    await seedBrokenState();

    // Jugend 19 III does not exist, so the duplicate entry cannot be repaired.
    expect(
      await syncService.findMisassignedMatches([primary, duplicate]),
    ).toEqual([]);
  });

  // Same scenario, but against the live tt-api instead of the fixture, so a change in the
  // upstream payload shape shows up here.
  test.skipIf(!process.env.TT_API_KEY)(
    "manualSync against live tt-api data splits the derby",
    async () => {
      await syncService.manualSync([
        DERBY_VR_PRIMARY_ID,
        DERBY_VR_DUPLICATE_ID,
      ]);

      const matches = await prisma.match.findMany({
        orderBy: { teamSlug: "asc" },
      });
      expect(
        matches.map((match) => [
          match.teamSlug,
          match.enemyName,
          match.isHomeGame,
        ]),
      ).toEqual([
        [JU19_II_SLUG, JU19_III, true],
        [JU19_III_SLUG, JU19_II, false],
      ]);
    },
  );

  test("deleting the misassigned row lets a following sync recreate it correctly", async () => {
    await createDerbyTeams();
    await seedBrokenState();

    const misassigned = await syncService.findMisassignedMatches([
      primary,
      duplicate,
    ]);
    await syncService.deleteMisassignedMatches(misassigned);

    // The correct row survives, the wrong one is gone.
    expect(await prisma.match.count()).toBe(1);
    expect(
      await prisma.match.count({ where: { teamSlug: JU19_II_SLUG } }),
    ).toBe(1);

    await syncService.addMissingMatches(
      misassigned.map(({ apiMatch }) => apiMatch),
    );

    const recreated = await prisma.match.findUniqueOrThrow({
      where: { id: duplicate.id },
    });
    expect(recreated.teamSlug).toBe(JU19_III_SLUG);
    expect(recreated.enemyName).toBe(JU19_II);
    expect(recreated.isHomeGame).toBe(false);
  });

  test.skipIf(!process.env.TT_API_KEY)(
    "autoSync repairs an already broken database",
    async () => {
      const discord = spyOn(
        NotificationService.prototype,
        "sendDiscordNotification",
      ).mockResolvedValue(undefined);

      try {
        await createDerbyTeams();
        await seedBrokenState();
        await syncService.updateSettings(true, true);

        await syncService.autoSync();

        const homeMatch = await prisma.match.findUniqueOrThrow({
          where: { id: primary.id },
        });
        expect(homeMatch.teamSlug).toBe(JU19_II_SLUG);
        expect(homeMatch.isHomeGame).toBe(true);

        const awayMatch = await prisma.match.findUniqueOrThrow({
          where: { id: duplicate.id },
        });
        expect(awayMatch.teamSlug).toBe(JU19_III_SLUG);
        expect(awayMatch.enemyName).toBe(JU19_II);
        expect(awayMatch.isHomeGame).toBe(false);

        // Second run finds nothing left to repair.
        expect(await syncService.findMisassignedMatches()).toEqual([]);

        expect(discord.mock.calls[0]?.[0]).toContain("### Repaired Matches: 1");
      } finally {
        discord.mockRestore();
      }
    },
  );
});
