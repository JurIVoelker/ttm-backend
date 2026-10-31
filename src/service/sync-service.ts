import slugify from "slugify";
import logger from "../lib/logger";
import { prisma } from "../prisma/prisma";
import {
  TTApiMatch,
  TTApiMatchesReturnType,
  TTApiPlayersReturnType,
  SyncPlayersReturnType,
} from "../types/sync";
import { format, isEqual, previousMonday } from "date-fns";
import { Match, MatchType, Team } from "../prisma/generated";
import { getTeamIndex, getTeamType } from "../lib/team";
import { generateInviteToken } from "../lib/auth";
import { NotificationService } from "./notification-service";
import { MatchService } from "./match-service";
import { SyncLogService, toMatchDetail } from "./sync-log-service";
import { isRR, isRRMatch, matchTypeOf, resolveMatchTeams } from "../lib/match";

const { TT_API_KEY } = process.env;
if (!TT_API_KEY) {
  logger.fatal("TT_API_KEY is not set in environment variables");
  1;
}

export type MisassignedMatch = {
  /** The row as it is stored today, on the wrong team. */
  match: Match;
  /** Slug of the team the match should belong to. */
  expectedTeamSlug: string;
  /** The tt-api entry the expectation was derived from. */
  apiMatch: TTApiMatch;
};

export class SyncService {
  private notificationService: NotificationService = new NotificationService();
  private syncLogService: SyncLogService = new SyncLogService();
  private matchService: MatchService = new MatchService();

  /**
   * A match of the same team at (almost) the same time under another id, i.e. the
   * fixture was entered by hand. Syncing it as well would create a duplicate.
   */
  private async findManualDuplicate(match: TTApiMatch, team: Team) {
    return await this.matchService.findDuplicateMatch({
      teamSlug: team.slug,
      time: new Date(match.datetime),
      excludeMatchId: match.id,
    });
  }

  /**
   * Raw, unfiltered tt-api response. Callers that need every match the API knows about
   * (e.g. repairing existing rows) must use this instead of {@link getData}, which drops
   * ignored and — depending on settings — Rückrunde matches.
   */
  public async fetchMatches(): Promise<TTApiMatchesReturnType> {
    try {
      const response = await fetch(
        "https://tt-api.ttc-klingenmuenster.de/api/v1/matches",
        {
          headers: {
            "Content-Type": "application/json",
            ...(TT_API_KEY && { Authorization: TT_API_KEY }),
          },
          cache: "no-store",
        },
      );
      return (await response.json()) as TTApiMatchesReturnType;
    } catch (err) {
      logger.error({ err }, "TT API fetch failed");
      throw err;
    }
  }

  /**
   * Finds the team a tt-api match belongs to.
   *
   * Cup matches report our own team under an abbreviated league nickname (e.g. "KKP E IV")
   * rather than the real team name ("Erwachsene IV"), so a plain slug comparison misses the
   * already-existing team. Fall back to matching by parsed type + index in that case.
   */
  public resolveTeam(allyTeamName: string, teams: Team[]): Team | null {
    const bySlug = teams.find((team) => team.slug === slugify(allyTeamName));
    if (bySlug) return bySlug;

    try {
      const teamType = getTeamType(allyTeamName);
      const teamIndex = getTeamIndex(allyTeamName);
      return (
        teams.find(
          (team) => team.type === teamType && team.groupIndex === teamIndex,
        ) ?? null
      );
    } catch {
      // Could not parse team type/index from the name.
      return null;
    }
  }

  public async getData(includeIgnored = false) {
    const data = await this.fetchMatches();

    if (!includeIgnored) {
      const ignoredMatchIds = (await prisma.hiddenMatch.findMany()).flatMap(
        (hiddenMatch) => hiddenMatch.id,
      );
      data.matches = data.matches.filter(
        (match) => !ignoredMatchIds.includes(match.id),
      );
    }

    const matches = await this.filterMatchesBySettings(data.matches);
    data.matches = matches;

    return data as TTApiMatchesReturnType;
  }

  public async filterMatchesBySettings(matches: TTApiMatch[]) {
    let filteredMatches: TTApiMatch[] = [];

    const settings = await this.getSettings();
    if (settings?.includeRRSync === false) {
      filteredMatches = matches.filter((match) => {
        const isRRMatch =
          new Date(match.datetime).getMonth() >= 0 &&
          new Date(match.datetime).getMonth() <= 5;

        return !isRRMatch;
      });
    } else {
      filteredMatches = matches;
    }

    return filteredMatches;
  }

  public async filterMatchesInFuture(matches: TTApiMatch[]) {
    let filteredMatches: TTApiMatch[] = [];

    filteredMatches = matches.filter((match) => {
      const matchDate = new Date(match.datetime);
      const currentDate = new Date();
      currentDate.setHours(0, 0, 0, 0);
      return matchDate >= currentDate;
    });

    return filteredMatches;
  }

  /**
   * Matches that exist in the database but are attached to the wrong team.
   *
   * This is what the own-team-derby bug produced: both halves of a derby ended up on the
   * same team while the other team had none. Matches whose team cannot be resolved are
   * skipped — an unknown team name must never be treated as a repair candidate.
   */
  public async findMisassignedMatches(
    matches?: TTApiMatch[],
  ): Promise<MisassignedMatch[]> {
    const apiMatches = matches ?? (await this.fetchMatches()).matches;
    const existingTeams = await prisma.team.findMany();
    const existingMatches = await prisma.match.findMany({
      where: { id: { in: apiMatches.map((match) => match.id) } },
    });
    const matchesById = new Map(
      existingMatches.map((match) => [match.id, match]),
    );

    const misassignedMatches: MisassignedMatch[] = [];

    for (const apiMatch of apiMatches) {
      const match = matchesById.get(apiMatch.id);
      if (!match) continue;

      const { allyTeamName } = resolveMatchTeams(apiMatch);
      const expectedTeam = this.resolveTeam(allyTeamName, existingTeams);
      if (!expectedTeam || match.teamSlug === expectedTeam.slug) continue;

      misassignedMatches.push({
        match,
        expectedTeamSlug: expectedTeam.slug,
        apiMatch,
      });
    }

    return misassignedMatches;
  }

  public async categorizeInconsistencies(matches: TTApiMatch[]) {
    const missingMatches: TTApiMatch[] = [];
    const unequalTimeMatches: TTApiMatch[] = [];
    const unequalTimeMatchesBefore: Match[] = [];
    const unequalHomeGameMatches: TTApiMatch[] = [];
    const unequalLocationMatches: TTApiMatch[] = [];
    const unequalLocationMatchesBefore: Match[] = [];
    const teams = await prisma.team.findMany();

    for (const fetchedMatch of matches) {
      const match = await prisma.match.findFirst({
        where: {
          id: fetchedMatch.id,
        },
        include: {
          location: true,
        },
      });

      if (!match) {
        // Entered by hand already: not missing, and not to be created again
        const team = this.resolveTeam(
          resolveMatchTeams(fetchedMatch).allyTeamName,
          teams,
        );
        if (!team || !(await this.findManualDuplicate(fetchedMatch, team)))
          missingMatches.push(fetchedMatch);
        continue;
      }

      if (!isEqual(new Date(match.time), new Date(fetchedMatch.datetime))) {
        unequalTimeMatchesBefore.push(match);
        unequalTimeMatches.push(fetchedMatch);
      }

      if (match.isHomeGame !== fetchedMatch.isHomeGame) {
        unequalHomeGameMatches.push(fetchedMatch);
      }

      const { city, street, zip } = fetchedMatch.location.address;

      if (
        match.location?.city !== city + " " + zip ||
        match.location?.streetAddress !== street ||
        match.location?.hallName !== fetchedMatch.location.name
      ) {
        unequalLocationMatches.push(fetchedMatch);
        unequalLocationMatchesBefore.push(match);
      }
    }

    return {
      missingMatches,
      unequalTimeMatches,
      unequalTimeMatchesBefore,
      unequalHomeGameMatches,
      unequalLocationMatches,
      unequalLocationMatchesBefore,
      misassignedMatches: await this.findMisassignedMatches(matches),
    };
  }

  public async getSettings() {
    let settings = await prisma.settings.findFirst();
    if (!settings) {
      settings = await prisma.settings.create({
        data: {
          autoSync: false,
          includeRRSync: isRR(),
        },
      });
      logger.info(
        "No settings found in database, created default settings with autoSync and includeRRSync set to false",
      );
    }

    return settings;
  }

  public async updateSettings(autoSync?: boolean, includeRRSync?: boolean) {
    const settings = await this.getSettings();

    return await prisma.settings.update({
      where: {
        id: settings.id,
      },
      data: {
        autoSync,
        includeRRSync,
      },
    });
  }

  public async getChanges() {
    const fetchedMatches = (await this.getData()).matches;
    const filteredMatches = await this.filterMatchesInFuture(fetchedMatches);
    const inconsistencies =
      await this.categorizeInconsistencies(filteredMatches);

    return inconsistencies;
  }

  /**
   * Upcoming tt-api matches (ignored and settings-filtered ones excluded, like the auto
   * sync) that are not in the database yet and belong to one of the given existing teams.
   */
  public async getMissingMatchesForTeams(teamSlugs: string[]) {
    const matches = await this.filterMatchesInFuture(
      (await this.getData()).matches,
    );
    const existingIds = new Set(
      (
        await prisma.match.findMany({
          where: { id: { in: matches.map((match) => match.id) } },
          select: { id: true },
        })
      ).map((match) => match.id),
    );
    const teams = await prisma.team.findMany();

    const missing = [];
    for (const match of matches) {
      if (existingIds.has(match.id)) continue;
      const { allyTeamName, enemyName } = resolveMatchTeams(match);
      const team = this.resolveTeam(allyTeamName, teams);
      if (!team || !teamSlugs.includes(team.slug)) continue;
      if (await this.findManualDuplicate(match, team)) continue;
      missing.push({ match, team, enemyName });
    }
    return missing;
  }

  public async addMissingMatches(missingMatches: TTApiMatch[]) {
    const existingTeams = await prisma.team.findMany();
    logger.info(
      { missingMatches: missingMatches.length },
      "Number of missing matches to sync",
    );

    const successfulSyncs = [];
    const failedSyncs = [];

    for (const match of missingMatches) {
      const { allyTeamName, enemyName } = resolveMatchTeams(match);

      const existingTeam = this.resolveTeam(allyTeamName, existingTeams);
      if (!existingTeam) {
        logger.warn(
          { teamName: allyTeamName },
          "Team does not exist in database, skipping match sync",
        );
        failedSyncs.push(match);
        continue;
      }
      const duplicate = await this.findManualDuplicate(match, existingTeam);
      if (duplicate) {
        logger.info(
          { matchId: match.id, duplicateMatchId: duplicate.id },
          "Match already exists under another id, skipping match sync",
        );
        continue;
      }
      const matchType = matchTypeOf(match);

      await prisma.match.create({
        data: {
          id: match.id,
          time: new Date(match.datetime),
          isHomeGame: match.isHomeGame,
          teamSlug: existingTeam.slug,
          enemyName,
          type: matchType,
          location: {
            create: {
              city:
                match.location.address.city + " " + match.location.address.zip,
              streetAddress: match.location.address.street,
              hallName: match.location.name,
            },
          },
        },
      });
      logger.info(
        {
          matchId: match.id,
          time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm"),
        },
        "Added missing match to database",
      );
      successfulSyncs.push(match);
    }

    return {
      successfulSyncs,
      failedSyncs,
    };
  }

  public async updateMatches(matches: TTApiMatch[]) {
    for (const match of matches) {
      await prisma.match.update({
        where: {
          id: match.id,
        },
        data: {
          isHomeGame: match.isHomeGame,
          time: new Date(match.datetime),
          location: {
            update: {
              city:
                match.location.address.city + " " + match.location.address.zip,
              streetAddress: match.location.address.street,
              hallName: match.location.name,
            },
          },
        },
      });
    }
    return matches;
  }

  /**
   * Removes rows that sit on the wrong team. They are deleted rather than re-pointed so the
   * regular sync re-creates them from scratch — and deleting first is required anyway, since
   * `addMissingMatches` creates by tt-api id and would collide with the stale row.
   */
  public async deleteMisassignedMatches(
    misassignedMatches: MisassignedMatch[],
  ) {
    if (misassignedMatches.length === 0) return misassignedMatches;

    await prisma.match.deleteMany({
      where: { id: { in: misassignedMatches.map(({ match }) => match.id) } },
    });

    for (const { match, expectedTeamSlug } of misassignedMatches) {
      logger.info(
        { matchId: match.id, storedTeamSlug: match.teamSlug, expectedTeamSlug },
        "Removed match that was stored on the wrong team",
      );
    }

    return misassignedMatches;
  }

  public async autoSync() {
    const settings = await this.getSettings();
    if (settings.autoSync === false) {
      logger.info("Auto sync is disabled in settings, skipping auto sync");
      return;
    }

    try {
      const changes = await this.getChanges();
      const repairedMatches = await this.deleteMisassignedMatches(
        changes.misassignedMatches,
      );
      const missingMatchesResult = await this.addMissingMatches([
        ...changes.missingMatches,
        ...repairedMatches.map(({ apiMatch }) => apiMatch),
      ]);
      const updatedMatchesResult = await this.updateMatches([
        ...changes.unequalTimeMatches,
        ...changes.unequalHomeGameMatches,
        ...changes.unequalLocationMatches,
      ]);

      await this.syncLogService.create({
        trigger: "AUTO",
        status: "COMPLETED",
        includeRRSync: settings.includeRRSync,
        autoSync: settings.autoSync,
        successfulSyncsCount: missingMatchesResult.successfulSyncs.length,
        failedSyncsCount: missingMatchesResult.failedSyncs.length,
        updatedMatchesCount: updatedMatchesResult.length,
        details: {
          successfulSyncs:
            missingMatchesResult.successfulSyncs.map(toMatchDetail),
          failedSyncs: missingMatchesResult.failedSyncs.map(toMatchDetail),
          updatedMatches: updatedMatchesResult.map(toMatchDetail),
          repairedMatches: repairedMatches.map(
            ({ apiMatch, match, expectedTeamSlug }) => ({
              ...toMatchDetail(apiMatch),
              reason: `was stored on "${match.teamSlug}", belongs to "${expectedTeamSlug}"`,
            }),
          ),
        },
      });

      let reportMessage = `## Auto Sync Report (v1) ${format(new Date(), "yyyy-MM-dd HH:mm")}`;

      const successfulSyncsReport = `Successful syncs: ${missingMatchesResult.successfulSyncs.length}`;
      const failedSyncsReport = `Failed syncs: ${missingMatchesResult.failedSyncs.length}:
${missingMatchesResult.failedSyncs
  .slice(0, 10)
  .map(
    (match) =>
      `- ${match.teams.home.name} vs ${match.teams.away.name} on ${format(new Date(match.datetime), "yyyy-MM-dd HH:mm")}`,
  )
  .join("\n")}
${missingMatchesResult.failedSyncs.length > 10 ? `...and ${missingMatchesResult.failedSyncs.length - 10} more` : ""}`;

      const missingMatchesReport = `### New Matches
${successfulSyncsReport}
${missingMatchesResult.failedSyncs.length > 0 ? failedSyncsReport : ""}`;

      if (
        missingMatchesResult.successfulSyncs.length > 0 ||
        missingMatchesResult.failedSyncs.length > 0
      ) {
        reportMessage += "\n" + missingMatchesReport;
      }

      if (updatedMatchesResult.length > 0) {
        reportMessage += `\n### Updated Matches: ${updatedMatchesResult.length}`;
      }

      if (repairedMatches.length > 0) {
        reportMessage += `\n### Repaired Matches: ${repairedMatches.length}
${repairedMatches
  .slice(0, 10)
  .map(
    ({ match, expectedTeamSlug }) =>
      `- ${match.id}: ${match.teamSlug} → ${expectedTeamSlug}`,
  )
  .join("\n")}
${repairedMatches.length > 10 ? `...and ${repairedMatches.length - 10} more` : ""}`;
      }

      if (reportMessage === "## Auto Sync Report (v1)") {
        reportMessage += "\nNo changes detected, no sync needed.";
      }

      await this.notificationService.sendDiscordNotification(reportMessage);
    } catch (err) {
      logger.error({ err }, "Auto sync failed");
      await this.syncLogService.create({
        trigger: "AUTO",
        status: "FAILED",
        includeRRSync: settings.includeRRSync,
        autoSync: settings.autoSync,
        error: String(err),
      });
      throw err;
    }
  }

  public async ignoreMatches(ids: string[]) {
    await prisma.hiddenMatch.createMany({
      data: ids.map((id) => ({ id })),
      skipDuplicates: true,
    });
  }

  public async unignoreMatches(ids: string[]) {
    await prisma.hiddenMatch.deleteMany({
      where: {
        id: { in: ids },
      },
    });
  }

  public async getIgnoredMatches() {
    const ignoredIds = (await prisma.hiddenMatch.findMany()).flatMap(
      (hiddenMatch) => hiddenMatch.id,
    );
    const matches = (await this.getData(true)).matches.filter((match) =>
      ignoredIds.includes(match.id),
    );
    return matches;
  }

  public async getPlayers(): Promise<SyncPlayersReturnType> {
    const response = await fetch(
      "https://tt-api.ttc-klingenmuenster.de/api/v1/players",
      {
        headers: {
          "Content-Type": "application/json",
          ...(TT_API_KEY && { Authorization: TT_API_KEY }),
        },
        cache: "no-store",
      },
    );
    const data = (await response.json()) as TTApiPlayersReturnType;

    const teamTypeMap = new Map<
      string,
      Array<{ name: string; QTTR: number; position: number; teamIndex: number }>
    >();

    for (const teamData of data.playerData) {
      let teamType: string;
      let teamIndex: number;
      try {
        teamType = getTeamType(teamData.teamName);
        teamIndex = getTeamIndex(teamData.teamName);
      } catch {
        logger.warn(
          { teamName: teamData.teamName },
          "Could not determine team type or index, skipping",
        );
        continue;
      }

      if (!teamTypeMap.has(teamType)) {
        teamTypeMap.set(teamType, []);
      }

      for (const apiPlayer of teamData.players) {
        teamTypeMap.get(teamType)!.push({
          name: apiPlayer.name,
          QTTR: apiPlayer.QTTR,
          position: apiPlayer.position,
          teamIndex,
        });
      }
    }

    return Array.from(teamTypeMap.entries()).map(([teamType, players]) => ({
      teamType,
      players,
    }));
  }

  public async manualSync(ids: string[]) {
    const settings = await this.getSettings();
    const created: TTApiMatch[] = [];
    const updated: TTApiMatch[] = [];
    const skipped: TTApiMatch[] = [];

    try {
      const matches = (await this.getData()).matches;
      const filteredMatches = matches.filter((match) => ids.includes(match.id));
      for (const match of filteredMatches) {
        const existingMatch = await prisma.match.findUnique({
          where: {
            id: match.id,
          },
          include: {
            team: true,
          },
        });

        const { allyTeamName, enemyName } = resolveMatchTeams(match);

        let team =
          existingMatch && existingMatch.team ? existingMatch.team : null;
        if (!existingMatch) {
          team = this.resolveTeam(allyTeamName, await prisma.team.findMany());
        }
        if (!team) {
          const teamName = allyTeamName;

          let teamIndex: number;
          let teamType: ReturnType<typeof getTeamType>;
          try {
            teamIndex = getTeamIndex(teamName);
            teamType = getTeamType(teamName);
          } catch {
            logger.warn(
              { teamName },
              "Could not determine team type or index, skipping match sync",
            );
            skipped.push(match);
            continue;
          }

          team = await prisma.team.create({
            data: {
              name: teamName,
              slug: slugify(teamName),
              type: teamType,
              groupIndex: teamIndex,
              inviteToken: generateInviteToken(),
            },
          });

          logger.info(
            { teamName, teamIndex, teamType },
            "Created missing team in database",
          );
        }

        const newLocation = {
          city: match.location.address.city + " " + match.location.address.zip,
          streetAddress: match.location.address.street,
          hallName: match.location.name,
        };

        if (!existingMatch) {
          const duplicate = await this.findManualDuplicate(match, team);
          if (duplicate) {
            logger.info(
              { matchId: match.id, duplicateMatchId: duplicate.id },
              "Match already exists under another id, skipping match sync",
            );
            skipped.push(match);
            continue;
          }
          await prisma.match.create({
            data: {
              id: match.id,
              time: new Date(match.datetime),
              isHomeGame: match.isHomeGame,
              teamSlug: team.slug,
              enemyName,
              location: {
                create: newLocation,
              },
              type: matchTypeOf(match),
            },
          });
          logger.info(
            {
              matchId: match.id,
              time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm"),
            },
            "Added missing match to database",
          );
          created.push(match);
        } else {
          await prisma.match.update({
            where: {
              id: match.id,
            },
            data: {
              isHomeGame: match.isHomeGame,
              time: new Date(match.datetime),
              location: {
                upsert: {
                  create: newLocation,
                  update: newLocation,
                },
              },
            },
          });
          logger.info(
            {
              matchId: match.id,
              time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm"),
            },
            "Updated existing match in database",
          );
          updated.push(match);
        }
      }

      await this.syncLogService.create({
        trigger: "MANUAL",
        status: "COMPLETED",
        includeRRSync: settings.includeRRSync,
        autoSync: settings.autoSync,
        successfulSyncsCount: created.length,
        failedSyncsCount: skipped.length,
        updatedMatchesCount: updated.length,
        details: {
          successfulSyncs: created.map(toMatchDetail),
          failedSyncs: skipped.map(toMatchDetail),
          updatedMatches: updated.map(toMatchDetail),
        },
      });
    } catch (err) {
      logger.error({ err }, "Manual sync failed");
      await this.syncLogService.create({
        trigger: "MANUAL",
        status: "FAILED",
        includeRRSync: settings.includeRRSync,
        autoSync: settings.autoSync,
        successfulSyncsCount: created.length,
        failedSyncsCount: skipped.length,
        updatedMatchesCount: updated.length,
        details: {
          successfulSyncs: created.map(toMatchDetail),
          failedSyncs: skipped.map(toMatchDetail),
          updatedMatches: updated.map(toMatchDetail),
        },
        error: String(err),
      });
      throw err;
    }
  }
}

// // export const categorizeMatchInconsistencies = async (

//   const missingMatches = [];
//   const unequalTimeMatches = [];
//   const unequalTimeMatchesBefore = [];
//   const unequalHomeGameMatches = [];
//   const unequalLocationMatches = [];
//   const unequalLocationMatchesBefore = [];

//   for (const fetchedMatch of filteredMatches) {
//     const match = await prisma.match.findFirst({
//       where: {
//         id: fetchedMatch.id,
//       },
//       include: {
//         location: true,
//       },
//     });

//     if (!match) {
//       missingMatches.push(fetchedMatch);
//       continue;
//     }

//     if (
//       !isEqual(new Date(match.matchDateTime), new Date(fetchedMatch.datetime))
//     ) {
//       unequalTimeMatchesBefore.push(match);
//       unequalTimeMatches.push(fetchedMatch);
//     }

//     if (match.isHomeGame !== fetchedMatch.isHomeGame) {
//       unequalHomeGameMatches.push(fetchedMatch);
//     }

//     const { city, street, zip } = fetchedMatch.location.address;

//     if (
//       match.location?.city !== city + " " + zip ||
//
// match.location?.streetAddress !== street ||
//       match.location?.hallName !== fetchedMatch.location.name
//     ) {
//       unequalLocationMatches.push(fetchedMatch);
//       unequalLocationMatchesBefore.push(match);
//     }
//   }

//   return {
//     missingMatches,
//     unequalTimeMatches,
//     unequalHomeGameMatches,
//     unequalLocationMatches,
//   };
// };
