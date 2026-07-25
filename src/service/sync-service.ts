import slugify from "slugify";
import logger from "../lib/logger";
import { prisma } from "../prisma/prisma";
import { TTApiMatch, TTApiMatchesReturnType, TTApiPlayersReturnType, SyncPlayersReturnType } from "../types/sync";
import { format, isEqual, previousMonday } from "date-fns";
import { Match, MatchType } from "../prisma/generated";
import { getTeamIndex, getTeamType } from "../lib/team";
import { generateInviteToken } from "../lib/auth";
import { NotificationService } from "./notification-service";
import { SyncLogService, toMatchDetail } from "./sync-log-service";
import { isRR, isRRMatch } from "../lib/match";

const { TT_API_KEY } = process.env;
if (!TT_API_KEY) {
  logger.fatal("TT_API_KEY is not set in environment variables");
  1
}

export class SyncService {
  private notificationService: NotificationService = new NotificationService();
  private syncLogService: SyncLogService = new SyncLogService();

  public async getData(includeIgnored = false) {
    let data: TTApiMatchesReturnType;
    try {
      const response = await fetch(
        "https://tt-api.ttc-klingenmuenster.de/api/v1/matches",
        {
          headers: {
            "Content-Type": "application/json",
            ...(TT_API_KEY && { Authorization: TT_API_KEY }),
          },
          cache: "no-store",
        }
      );
      data = await response.json() as TTApiMatchesReturnType;
    } catch (err) {
      logger.error({ err }, "TT API fetch failed");
      throw err;
    }

    if (!includeIgnored) {
      const ignoredMatchIds = (await prisma.hiddenMatch.findMany()).flatMap((hiddenMatch) => hiddenMatch.id);
      data.matches = data.matches.filter(
        (match) => !ignoredMatchIds.includes(match.id)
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
        const isRRMatch = new Date(match.datetime)
          .getMonth() >= 0 && new Date(match.datetime).getMonth() <= 5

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
    })

    return filteredMatches;
  }

  public async categorizeInconsistencies(matches: TTApiMatch[]) {
    const missingMatches: TTApiMatch[] = [];
    const unequalTimeMatches: TTApiMatch[] = [];
    const unequalTimeMatchesBefore: Match[] = [];
    const unequalHomeGameMatches: TTApiMatch[] = [];
    const unequalLocationMatches: TTApiMatch[] = [];
    const unequalLocationMatchesBefore: Match[] = [];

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
        missingMatches.push(fetchedMatch);
        continue;
      }

      if (
        !isEqual(new Date(match.time), new Date(fetchedMatch.datetime))
      ) {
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
    };
  }

  public async getSettings() {
    let settings = await prisma.settings.findFirst();
    if (!settings) {
      settings = await prisma.settings.create({
        data: {
          autoSync: false,
          includeRRSync: isRR(),
        }
      })
      logger.info("No settings found in database, created default settings with autoSync and includeRRSync set to false");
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
      }
    })
  }

  public async getChanges() {
    const fetchedMatches = (await this.getData()).matches;
    const filteredMatches = await this.filterMatchesInFuture(fetchedMatches);
    const inconsistencies = await this.categorizeInconsistencies(filteredMatches);

    return inconsistencies;
  }

  public async addMissingMatches(missingMatches: TTApiMatch[]) {
    const existingTeams = await prisma.team.findMany();
    logger.info({ missingMatches: missingMatches.length }, "Number of missing matches to sync");

    const successfulSyncs = [];
    const failedSyncs = [];

    for (const match of missingMatches) {
      const allayTeamName = match.isHomeGame ? match.teams.home.name : match.teams.away.name;
      const allyTeamSlug = slugify(allayTeamName);
      const enemyName = match.isHomeGame ? match.teams.away.name : match.teams.home.name;

      // Cup matches report our own team under an abbreviated league nickname (e.g. "KKP E IV")
      // rather than the real team name ("Erwachsene IV"), so a plain slug comparison misses the
      // already-existing team. Fall back to matching by parsed type + index in that case.
      let existingTeam = existingTeams.find((team) => team.slug === allyTeamSlug);
      if (!existingTeam) {
        try {
          const teamType = getTeamType(allayTeamName);
          const teamIndex = getTeamIndex(allayTeamName);
          existingTeam = existingTeams.find((team) => team.type === teamType && team.groupIndex === teamIndex);
        } catch {
          // Could not parse team type/index from name, fall through to failedSyncs below.
        }
      }
      if (!existingTeam) {
        logger.warn({ teamName: allayTeamName }, "Team does not exist in database, skipping match sync");
        failedSyncs.push(match);
        continue;
      }
      const matchType: MatchType = match.league.name.toLowerCase().includes("pokal") ? "CUP" : "REGULAR";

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
              city: match.location.address.city + " " + match.location.address.zip,
              streetAddress: match.location.address.street,
              hallName: match.location.name,
            }
          }
        }
      })
      logger.info({ matchId: match.id, time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm") }, "Added missing match to database");
      successfulSyncs.push(match);
    }

    return {
      successfulSyncs,
      failedSyncs,
    }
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
              city: match.location.address.city + " " + match.location.address.zip,
              streetAddress: match.location.address.street,
              hallName: match.location.name,
            }
          },
        }
      })
    }
    return matches;
  }

  public async autoSync() {
    const settings = await this.getSettings();
    if (settings.autoSync === false) {
      logger.info("Auto sync is disabled in settings, skipping auto sync");
      return;
    }

    try {
      const changes = await this.getChanges();
      const missingMatchesResult = await this.addMissingMatches(changes.missingMatches);
      const updatedMatchesResult = await this.updateMatches([
        ...changes.unequalTimeMatches,
        ...changes.unequalHomeGameMatches,
        ...changes.unequalLocationMatches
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
          successfulSyncs: missingMatchesResult.successfulSyncs.map(toMatchDetail),
          failedSyncs: missingMatchesResult.failedSyncs.map(toMatchDetail),
          updatedMatches: updatedMatchesResult.map(toMatchDetail),
        },
      });

      let reportMessage =
        `## Auto Sync Report (v1) ${format(new Date(), "yyyy-MM-dd HH:mm")}`;

      const successfulSyncsReport = `Successful syncs: ${missingMatchesResult.successfulSyncs.length}`;
      const failedSyncsReport =
        `Failed syncs: ${missingMatchesResult.failedSyncs.length}:
${missingMatchesResult.failedSyncs.slice(0, 10).map((match) => `- ${match.teams.home.name} vs ${match.teams.away.name} on ${format(new Date(match.datetime), "yyyy-MM-dd HH:mm")}`).join("\n")}
${missingMatchesResult.failedSyncs.length > 10 ? `...and ${missingMatchesResult.failedSyncs.length - 10} more` : ""}`;

      const missingMatchesReport =
        `### New Matches
${successfulSyncsReport}
${missingMatchesResult.failedSyncs.length > 0 ? failedSyncsReport : ""}`;

      if (missingMatchesResult.successfulSyncs.length > 0 || missingMatchesResult.failedSyncs.length > 0) {
        reportMessage += "\n" + missingMatchesReport;
      }

      if (updatedMatchesResult.length > 0) {
        reportMessage += `\n### Updated Matches: ${updatedMatchesResult.length}`;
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
    })
  }

  public async unignoreMatches(ids: string[]) {
    await prisma.hiddenMatch.deleteMany({
      where: {
        id: { in: ids },
      }
    })
  }

  public async getIgnoredMatches() {
    const ignoredIds = (await prisma.hiddenMatch.findMany()).flatMap((hiddenMatch) => hiddenMatch.id);
    const matches = (await this.getData(true)).matches.filter((match) => ignoredIds.includes(match.id));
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
      }
    );
    const data = await response.json() as TTApiPlayersReturnType;

    const teamTypeMap = new Map<string, Array<{ name: string; QTTR: number; position: number; teamIndex: number }>>();

    for (const teamData of data.playerData) {
      let teamType: string;
      let teamIndex: number;
      try {
        teamType = getTeamType(teamData.teamName);
        teamIndex = getTeamIndex(teamData.teamName);
      } catch {
        logger.warn({ teamName: teamData.teamName }, "Could not determine team type or index, skipping");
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
          }
        })

        const allyTeamName = match.isHomeGame ? match.teams.home.name : match.teams.away.name;

        let team = existingMatch && existingMatch.team ? existingMatch.team : null;
        if (!existingMatch) {
          team = await prisma.team.findUnique({
            where: {
              slug: slugify(allyTeamName),
            }
          })

          // Cup matches report our own team under an abbreviated league nickname (e.g. "KKP E IV")
          // rather than the real team name ("Erwachsene IV"), so a plain slug lookup misses the
          // already-existing team. Fall back to matching by parsed type + index in that case.
          if (!team) {
            try {
              const teamType = getTeamType(allyTeamName);
              const teamIndex = getTeamIndex(allyTeamName);
              team = await prisma.team.findFirst({
                where: { type: teamType, groupIndex: teamIndex },
              })
            } catch {
              // Could not parse team type/index from name, fall through to creation below.
            }
          }
        }
        if (!team) {
          const teamName = allyTeamName;

          let teamIndex: number;
          let teamType: ReturnType<typeof getTeamType>;
          try {
            teamIndex = getTeamIndex(teamName);
            teamType = getTeamType(teamName);
          } catch {
            logger.warn({ teamName }, "Could not determine team type or index, skipping match sync");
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
            }
          })

          logger.info({ teamName, teamIndex, teamType }, "Created missing team in database");
        }

        const newLocation = {
          city: match.location.address.city + " " + match.location.address.zip,
          streetAddress: match.location.address.street,
          hallName: match.location.name,
        }

        if (!existingMatch) {
          await prisma.match.create({
            data: {
              id: match.id,
              time: new Date(match.datetime),
              isHomeGame: match.isHomeGame,
              teamSlug: team.slug,
              enemyName: match.isHomeGame ? match.teams.away.name : match.teams.home.name,
              location: {
                create: newLocation,
              },
              type: match.league.name.toLowerCase().includes("pokal") ? "CUP" : "REGULAR",
            }
          })
          logger.info({ matchId: match.id, time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm") }, "Added missing match to database");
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
                }
              }
            }
          })
          logger.info({ matchId: match.id, time: format(new Date(match.datetime), "yyyy-MM-dd HH:mm") }, "Updated existing match in database");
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