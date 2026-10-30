import { format } from "date-fns";
import { SyncService } from "../service/sync-service";
import { prisma } from "../prisma/prisma";

// One-off repair for matches that are stored on the wrong team.
//
// Own-club derbies are reported twice by the tt-api, once per participating team. The
// sync used to resolve both entries to the same team, so one team ended up with the
// fixture twice while the other had none. This script only *removes* the wrong rows —
// re-creating them under the right team is left to a regular sync run.
//
//   bun run src/scripts/patch-misassigned-matches.ts --dry-run
//   bun run src/scripts/patch-misassigned-matches.ts --yes

const DRY_RUN = process.argv.includes("--dry-run");
const AUTO_CONFIRM = process.argv.includes("--yes");

(async () => {
  const syncService = new SyncService();

  // Deliberately scans the raw tt-api feed: hidden matches and Rückrunde fixtures are
  // filtered out of the normal sync path but can still hold a wrongly assigned row.
  const misassignedMatches = await syncService.findMisassignedMatches();

  if (misassignedMatches.length === 0) {
    console.log("No misassigned matches found. Nothing to do.");
    process.exit(0);
  }

  console.log(`Found ${misassignedMatches.length} misassigned match(es):\n`);
  for (const { match, expectedTeamSlug } of misassignedMatches) {
    console.log(`  ${match.id}`);
    console.log(
      `    ${format(new Date(match.time), "yyyy-MM-dd HH:mm")} vs ${match.enemyName} (${match.isHomeGame ? "home" : "away"})`,
    );
    console.log(
      `    stored on "${match.teamSlug}", belongs to "${expectedTeamSlug}" -> DELETE\n`,
    );
  }

  if (DRY_RUN) {
    console.log("[DRY RUN] Exiting without changes.");
    process.exit(0);
  }

  const proceed =
    AUTO_CONFIRM ||
    (typeof confirm === "function" && confirm("Delete these matches?"));
  if (!proceed) {
    console.log("Aborted. Re-run with --yes to skip the confirmation prompt.");
    process.exit(0);
  }

  const { count } = await prisma.match.deleteMany({
    where: { id: { in: misassignedMatches.map(({ match }) => match.id) } },
  });

  console.log(`\nDeleted ${count} match(es).`);
  console.log(
    "Run a sync afterwards to re-create them under the correct team.",
  );
  process.exit(0);
})().catch((err) => {
  console.error("Patching misassigned matches failed:", err);
  process.exit(1);
});
