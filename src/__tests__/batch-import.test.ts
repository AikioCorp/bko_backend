import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { planImport, planFixes, parseRows, isRfi, type Snapshot, type ImportRow } from "../modules/catalog/batch-import.js";
import { EXTRA_COUNTRIES, EXTRA_LANGUAGES, PAN_AFRICAN_CODE } from "../modules/referentials/reference-data.js";
import { requireCountryId } from "../utils/country.js";

const snap: Snapshot = {
  countries: [{ id: "ML", name: "Mali" }, { id: "SN", name: "Sénégal" }, { id: "XA", name: "Panafricain" }],
  languages: [{ code: "fr", name: "Français" }, { code: "ff", name: "Peul" }, { code: "bm", name: "Bambara" }],
  categories: [{ id: "c1", slug: "societe", name: "Société" }],
  podcasts: [{ id: "p1", name: "Le Café du Mali", slug: "cafe-du-mali" }],
  rssUrls: ["https://feeds.example.com/cafe.xml"],
  youtubeChannelIds: ["UCabcdefghijklmnopqrstuv"],
};
const row = (o: Partial<ImportRow>): ImportRow => ({ line: 2, name: "Nouvelle émission", rssUrl: "https://feeds.example.com/new.xml", country: "Mali", languages: "fr", category: "societe", ...o });

test("pays absent ou inconnu : refusé, jamais classé en Mali", async () => {
  assert.equal(planImport([row({ country: "" })], snap)[0].status, "INVALID");
  const unknown = planImport([row({ country: "Togo" })], snap)[0];
  assert.equal(unknown.status, "INVALID");
  assert.match(unknown.reasons.join(), /pays inconnu/);
  await assert.rejects(() => requireCountryId(undefined), /obligatoire/);
  await assert.rejects(() => requireCountryId("  "), /obligatoire/);
});

test("Panafricain est reconnu par son nom ou son code", () => {
  assert.equal(planImport([row({ country: "Panafricain" })], snap)[0].resolved?.countryId, PAN_AFRICAN_CODE);
  assert.equal(planImport([row({ country: "xa" })], snap)[0].resolved?.countryId, "XA");
});

test("doublons refusés : flux, chaîne YouTube, nom normalisé, et dans le fichier", () => {
  assert.equal(planImport([row({ rssUrl: "http://www.feeds.example.com/cafe.xml/?utm_source=x" })], snap)[0].status, "DUPLICATE");
  assert.equal(planImport([row({ rssUrl: undefined, youtubeUrl: "https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv" })], snap)[0].status, "DUPLICATE");
  assert.equal(planImport([row({ name: "café du  MALI" })], snap)[0].status, "DUPLICATE");
  const twice = planImport([row({ line: 2 }), row({ line: 3, name: "Autre", rssUrl: "https://feeds.example.com/new.xml" })], snap);
  assert.deepEqual(twice.map((p) => p.status), ["OK", "DUPLICATE"]);
});

test("RFI refusé (nom, domaine), sans faux positif", () => {
  assert.equal(planImport([row({ name: "RFI Afrique Matin" })], snap)[0].status, "BLOCKED_RFI");
  assert.equal(planImport([row({ rssUrl: "https://podcasts.rfi.fr/feed.xml" })], snap)[0].status, "BLOCKED_RFI");
  assert.equal(isRfi({ name: "Griffis Radio", rssUrl: "https://example.com/a.xml" }), false);
  assert.equal(isRfi({ name: "Radio France Internationale - Afrique" }), true);
});

test("pays, langue et catégorie obligatoires ; peul reconnu", () => {
  assert.equal(planImport([row({ languages: "" })], snap)[0].status, "INVALID");
  assert.equal(planImport([row({ category: "" })], snap)[0].status, "INVALID");
  const r = planImport([row({ languages: "Peul;fr" })], snap)[0];
  assert.equal(r.resolved?.primaryLanguage, "ff");
  assert.deepEqual(r.resolved?.secondaryLanguages, ["fr"]);
});

test("correction : émission trouvée par nom, valeurs inconnues refusées", () => {
  const ok = planFixes([{ line: 2, name: "", target: "Le café du Mali", country: "Sénégal", languages: "" }], snap)[0];
  assert.equal(ok.status, "OK");
  assert.equal(ok.countryId, "SN");
  assert.equal(planFixes([{ line: 3, name: "", target: "Inconnue", country: "ML" }], snap)[0].status, "NOT_FOUND");
  assert.equal(planFixes([{ line: 4, name: "", target: "p1", country: "Atlantide" }], snap)[0].status, "INVALID");
});

test("lecture CSV avec guillemets et séparateur point-virgule", () => {
  const rows = parseRows('nom;pays;langues;catégorie;rss\n"Mon; émission";Mali;fr;societe;https://x.test/a.xml\n', "csv");
  assert.equal(rows[0].name, "Mon; émission");
  assert.equal(rows[0].country, "Mali");
});

test("la migration contient chaque pays et langue de référence", () => {
  const sql = fs.readFileSync(new URL("../../prisma/migrations/20261223170000_add_panafrican_countries_languages/migration.sql", import.meta.url), "utf8");
  for (const c of EXTRA_COUNTRIES) assert.ok(sql.includes(`'${c.code}', '${c.name}'`), c.code);
  for (const l of EXTRA_LANGUAGES) assert.ok(sql.includes(`('${l.code}', '${l.name}'`), l.code);
  assert.ok(!/DELETE|DROP|UPDATE/i.test(sql), "migration additive uniquement");
  assert.notEqual(PAN_AFRICAN_CODE, "PA");
});

const EXISTING_COUNTRIES = ["BF", "BJ", "CA", "CI", "FR", "GH", "GN", "ML", "NG", "SN", "UK", "US"];
const EXISTING_LANGUAGES = ["fr", "en", "bm", "snk", "pl"];
const fullSnap: Snapshot = {
  ...snap,
  countries: [...EXISTING_COUNTRIES.map((id) => ({ id, name: id })), ...EXTRA_COUNTRIES.map((c) => ({ id: c.id, name: c.name }))],
  languages: [...EXISTING_LANGUAGES.map((code) => ({ code, name: code })), ...EXTRA_LANGUAGES.map((l) => ({ code: l.code, name: l.name }))],
};

test("après déploiement : 20 pays et 16 langues", () => {
  assert.equal(fullSnap.countries.length, 20);
  assert.equal(fullSnap.languages.length, 16);
  assert.equal(new Set(fullSnap.countries.map((c) => c.id)).size, 20);
});

test("noms français reconnus : Maroc, Suisse, Arabe, Allemand, Pidgin, Twi, Haoussa", () => {
  const ok = (country: string, languages: string) => planImport([row({ country, languages })], fullSnap)[0];
  assert.equal(ok("Maroc", "Arabe").resolved?.countryId, "MA");
  assert.equal(ok("Suisse", "Allemand").resolved?.primaryLanguage, "de");
  assert.equal(ok("ML", "Pidgin").resolved?.primaryLanguage, "pcm");
  assert.equal(ok("GH", "Twi").resolved?.primaryLanguage, "tw");
  assert.equal(ok("Niger", "Haoussa").resolved?.primaryLanguage, "ha");
  assert.equal(ok("ML", "Songhaï;Tamasheq").resolved?.secondaryLanguages[0], "tmh");
});

test("playlist YouTube refusée avec un message lisible", () => {
  for (const url of ["https://www.youtube.com/playlist?list=PLabcdefghijklmnop", "PLabcdefghijklmnop"]) {
    const p = planImport([row({ country: "ML", rssUrl: undefined, youtubeUrl: url })], fullSnap)[0];
    assert.equal(p.status, "INVALID");
    assert.match(p.reasons.join(), /playlist YouTube non prise en charge/);
  }
  assert.equal(planImport([row({ country: "ML", rssUrl: undefined, youtubeUrl: "https://www.youtube.com/@monemission" })], fullSnap)[0].status, "OK");
});
