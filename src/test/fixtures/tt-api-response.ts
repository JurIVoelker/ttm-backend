import { TTApiMatchesReturnType } from "../../types/sync";

// Verbatim excerpt of a real GET https://tt-api.ttc-klingenmuenster.de/api/v1/matches
// response (season 26/27), captured so the derby handling can be tested without network
// access. Do not hand-edit — re-capture from the API if the payload shape changes.
export const ttApiFixture: TTApiMatchesReturnType = {
  "matches": [
    {
      "id": "26-27_vr_JU19BL_Jugend-19-II_Jugend-19-III",
      "datetime": "2026-08-29T14:00:00.000+00:00",
      "isHomeGame": true,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 19",
        "nickname": "JU19BL",
        "teamType": "Jugend 19"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 19 II"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "III",
          "name": "Jugend 19 III"
        }
      }
    },
    {
      "id": "26-27_vr_JU19BL_Jugend-19-III_Jugend-19-II",
      "datetime": "2026-08-29T14:00:00.000+00:00",
      "isHomeGame": false,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 19",
        "nickname": "JU19BL",
        "teamType": "Jugend 19"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "III",
          "name": "Jugend 19 III"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 19 II"
        }
      },
      "isDuplicate": true
    },
    {
      "id": "26-27_rr_JU19BL_Jugend-19-III_Jugend-19-II",
      "datetime": "2027-01-23T12:00:00.000+00:00",
      "isHomeGame": true,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 19",
        "nickname": "JU19BL",
        "teamType": "Jugend 19"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "III",
          "name": "Jugend 19 III"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 19 II"
        }
      }
    },
    {
      "id": "26-27_rr_JU19BL_Jugend-19-II_Jugend-19-III",
      "datetime": "2027-01-23T12:00:00.000+00:00",
      "isHomeGame": false,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 19",
        "nickname": "JU19BL",
        "teamType": "Jugend 19"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 19 II"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "III",
          "name": "Jugend 19 III"
        }
      },
      "isDuplicate": true
    },
    {
      "id": "26-27_vr_JU15BL_Jugend-15-II_Jugend-15-I",
      "datetime": "2026-08-29T11:00:00.000+00:00",
      "isHomeGame": true,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 15",
        "nickname": "JU15BL",
        "teamType": "Jugend 15"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 15 II"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "I",
          "name": "Jugend 15 I"
        }
      }
    },
    {
      "id": "26-27_vr_JU15BL_Jugend-15-I_Jugend-15-II",
      "datetime": "2026-08-29T11:00:00.000+00:00",
      "isHomeGame": false,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksliga Jugend 15",
        "nickname": "JU15BL",
        "teamType": "Jugend 15"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "I",
          "name": "Jugend 15 I"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Jugend 15 II"
        }
      },
      "isDuplicate": true
    },
    {
      "id": "26-27_vr_EBK_Erwachsene-II_ASV-Joola-Landau",
      "datetime": "2026-08-28T18:00:00.000+00:00",
      "isHomeGame": true,
      "location": {
        "address": {
          "city": "Klingenmünster",
          "street": "Mühlgasse 14",
          "zip": "76889"
        },
        "id": "1",
        "link": "",
        "name": "Klingbachhalle"
      },
      "league": {
        "name": "Bezirksklasse Süd Erwachsene",
        "nickname": "EBK",
        "teamType": "Erwachsene"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Klingenmünster",
          "index": "II",
          "name": "Erwachsene II"
        },
        "away": {
          "club": "ASV Joola Landau",
          "index": "I",
          "name": "ASV Joola Landau"
        }
      }
    },
    {
      "id": "26-27_vr_EKL_Erwachsene-III_TTC-Buchelberg-II",
      "datetime": "2026-08-28T18:00:00.000+00:00",
      "isHomeGame": false,
      "location": {
        "address": {
          "city": "Schaidt",
          "street": "Waldstraße",
          "zip": "76744"
        },
        "id": "3",
        "link": "",
        "name": "Sporthalle im Sportzentrum Schaidt"
      },
      "league": {
        "name": "Kreisliga Süd",
        "nickname": "EKL",
        "teamType": "Erwachsene"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "TTC Büchelberg",
          "index": "II",
          "name": "TTC Büchelberg II"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "III",
          "name": "Erwachsene III"
        }
      }
    },
    {
      "id": "26-27_vr_KKP-E_KKP-E-IV_VfB-Hochstadt-IV",
      "datetime": "2026-08-22T17:00:00.000+00:00",
      "isHomeGame": false,
      "location": {
        "address": {
          "city": "Hochstadt",
          "street": "Schulstraße ",
          "zip": "76879"
        },
        "id": "1",
        "link": "",
        "name": "Hainbachschule Hochstadt"
      },
      "league": {
        "name": "Kreisklassenpokal Erwachsene",
        "nickname": "KKP E",
        "teamType": "KKP E"
      },
      "result": null,
      "teams": {
        "home": {
          "club": "VfB Hochstadt",
          "index": "IV",
          "name": "VfB Hochstadt IV"
        },
        "away": {
          "club": "TTC Klingenmünster",
          "index": "IV",
          "name": "KKP E IV"
        }
      }
    }
  ],
  // The live response carries a few more meta fields (fetchedAt, lastChangedAt, stale)
  // that TTApiMatchesReturnType does not model; they are irrelevant here.
  "meta": {
    "expiresAt": "2026-08-10T19:45:24.601Z"
  }
};
