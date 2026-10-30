import { TTApiMatch } from "../../types/sync";
import { ttApiFixture } from "./tt-api-response";

export { ttApiFixture };

/** Own-club derby, Jugend 19 II at home — the primary entry. */
export const DERBY_VR_PRIMARY_ID = "26-27_vr_JU19BL_Jugend-19-II_Jugend-19-III";
/** The same fixture from Jugend 19 III's perspective — flagged `isDuplicate`. */
export const DERBY_VR_DUPLICATE_ID =
  "26-27_vr_JU19BL_Jugend-19-III_Jugend-19-II";
/** Return leg, now with Jugend 19 III at home. */
export const DERBY_RR_PRIMARY_ID = "26-27_rr_JU19BL_Jugend-19-III_Jugend-19-II";
export const DERBY_RR_DUPLICATE_ID =
  "26-27_rr_JU19BL_Jugend-19-II_Jugend-19-III";
export const DERBY_JU15_PRIMARY_ID = "26-27_vr_JU15BL_Jugend-15-II_Jugend-15-I";
export const DERBY_JU15_DUPLICATE_ID =
  "26-27_vr_JU15BL_Jugend-15-I_Jugend-15-II";

/** Ordinary home game against another club. */
export const REGULAR_HOME_ID = "26-27_vr_EBK_Erwachsene-II_ASV-Joola-Landau";
/** Ordinary away game against another club. */
export const REGULAR_AWAY_ID = "26-27_vr_EKL_Erwachsene-III_TTC-Buchelberg-II";
/** Cup away game — our team is reported under the league nickname "KKP E IV". */
export const CUP_AWAY_ID = "26-27_vr_KKP-E_KKP-E-IV_VfB-Hochstadt-IV";

export const fixtureMatch = (id: string): TTApiMatch => {
  const match = ttApiFixture.matches.find((fixture) => fixture.id === id);
  if (!match) throw new Error(`Fixture match "${id}" does not exist`);
  return match;
};
