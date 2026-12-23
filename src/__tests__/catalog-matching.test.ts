import test from "node:test";
import assert from "node:assert/strict";
import { normalizeTitle, similarity, hostOf } from "../modules/catalog/text-match.js";
import { extractYoutubeIds } from "../modules/catalog/clip-match.service.js";

test("normalizeTitle retire accents et casse", () => {
  assert.equal(normalizeTitle("  Épisode ÉTÉ !! "), normalizeTitle("episode ete"));
});

test("similarity : identique = 1, différent < 0.5", () => {
  assert.equal(similarity("Business Expertiz", "business expertiz"), 1);
  assert.ok(similarity("Business Expertiz", "Cuisine du Mali") < 0.5);
});

test("hostOf extrait le domaine", () => {
  assert.equal(hostOf("https://www.example.com/a"), hostOf("http://example.com/b"));
});

test("extractYoutubeIds trouve les liens de la vidéo longue", () => {
  const ids = extractYoutubeIds("Épisode complet : https://www.youtube.com/watch?v=dQw4w9WgXcQ et https://youtu.be/abcdefghijk");
  assert.deepEqual(ids.sort(), ["abcdefghijk", "dQw4w9WgXcQ"]);
  assert.deepEqual(extractYoutubeIds(null), []);
});
