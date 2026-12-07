# Statistiques et recommandations PostHog

Les exemples ci-dessous utilisent des valeurs fictives. Toutes les réponses suivent
le format habituel `{ "success": true, "data": ... }`.

## Configuration serveur

```dotenv
POSTHOG_PERSONAL_API_KEY=""
POSTHOG_PROJECT_ID="797046"
POSTHOG_HOST="https://us.posthog.com"
```

La clé personnelle doit avoir la permission **Query Read** sur ce projet. Elle reste
uniquement sur le serveur. Sans clé, ou lors d'une erreur, d'une réponse invalide ou
d'un délai dépassé (8 secondes), les routes utilisent Prisma. Aucun changement de
schéma ni nouvelle dépendance ne sont nécessaires.

Les agrégats PostHog sont conservés en mémoire 10 minutes pour l'admin et une heure
pour les tendances. Les requêtes simultanées identiques sont regroupées ; les échecs
sont conservés 30 secondes pour éviter de surcharger PostHog. Le cache est propre à
chaque processus serveur. Les données personnelles ne sont jamais mises en cache
dans une réponse HTTP partagée.

## Routes

| Méthode | Adresse | Accès |
| --- | --- | --- |
| GET | `/api/admin/analytics/posthog?days=7` | Jeton et permission existante `dashboard.view` |
| GET | `/api/recommendations/trending?limit=12` | Public, authentification facultative |
| GET | `/api/recommendations/for-you?topics=culture,tech&recentEpisodeIds=ep1,ep2&limit=12` | Public, authentification facultative |

Les mêmes routes sont disponibles sous `/api/v1` pour les clients existants.
L'identité provient exclusivement du jeton `Authorization: Bearer …`, jamais d'un
paramètre utilisateur fourni dans l'URL.

## Statistiques admin

`days=30` sélectionne 30 jours ; toute autre valeur sélectionne 7 jours.

```json
{
  "success": true,
  "data": {
    "configured": true,
    "source": "posthog",
    "periodDays": 7,
    "overview": {
      "activeUsers": 120,
      "totalPlays": 340,
      "webEvents": 900,
      "mobileEvents": 400
    },
    "topEpisodes": [{ "episodeId": "ep1", "title": "Exemple", "plays": 50 }],
    "topTopics": [{ "topic": "culture", "count": 25 }],
    "funnel": {
      "tarifsViews": 30,
      "premiumViews": 20,
      "becomeCreatorViews": 10,
      "studioBookings": 2
    },
    "replayUrl": "https://us.posthog.com/project/797046/replay/home"
  }
}
```

`activeUsers` compte les identifiants distincts sur la période. `totalPlays` et les
tendances comptent `episode_played` avec `episodeId` (ou `episode_id`). Les titres
viennent de Prisma ; les épisodes supprimés sont retirés du classement. Les deux
classements admin sont limités à 10 entrées.

`webEvents` reconnaît `$lib` web/js/posthog-js et `platform=web` ; `mobileEvents`
reconnaît les bibliothèques Flutter/Android/iOS et les plateformes mobiles. Les
événements sans ces propriétés restent dans le total mais ne sont pas classés par
plateforme. `topTopics` compte `topic_selected` avec `topic`.

`funnel` contient des volumes indépendants : vues `$pageview` des pages publiques
`/tarifs`, `/premium`, `/become-creator` (ou `/devenir-createur`) et événements
`studio_booking_submitted`. Il ne représente pas un parcours ordonné de conversion.

En repli : `configured=false`, `source=database`, écoutes et classement issus de
`EpisodeDailyStats`, utilisateurs actifs issus des comptes distincts de
`PlaybackHistory`, réservations issues de `StudioBooking`. Les statistiques
journalières ne permettent pas une précision à l'heure. Les utilisateurs anonymes
ne sont pas comptés dans ce repli. Les vues/pages et événements par plateforme
indisponibles valent 0, `topTopics=[]`. Afficher un indicateur « Données de la base »
pour éviter de présenter ces zéros comme des mesures PostHog.

## Tendances et suggestions

`limit` vaut 12 par défaut, entre 1 et 50. Une valeur invalide revient à 12.
Les tendances portent sur les 7 derniers jours. Les épisodes PostHog sont enrichis
depuis Prisma ; les places restantes sont remplies avec les écoutes des 7 derniers
jours en base, puis les publications récentes.

```json
{
  "success": true,
  "data": {
    "configured": true,
    "source": "mixed",
    "periodDays": 7,
    "limit": 12,
    "items": [{
      "id": "ep1",
      "title": "Exemple",
      "slug": "exemple",
      "summary": null,
      "cover": null,
      "durationSeconds": 1800,
      "publishedAt": "2026-12-01T12:00:00.000Z",
      "episodeType": "FULL",
      "isPremium": false,
      "podcastId": "pod1",
      "podcast": {
        "id": "pod1", "name": "Émission", "slug": "emission",
        "cover": "https://example.com/cover.jpg", "isPremium": false
      },
      "topics": [{ "topic": { "id": "t1", "name": "Culture", "slug": "culture" } }]
    }]
  }
}
```

`source` vaut `posthog`, `mixed` ou `database`. `configured` indique que la lecture
PostHog a réussi, même si elle n'a retourné aucun événement. Un catalogue trop petit
peut retourner moins de `limit` épisodes, et un catalogue vide retourne `items=[]`.
Seuls les épisodes et podcasts publiés sont proposés, sans publication future.
Les cartes ne contiennent ni URL de média premium ni informations de stockage.
Le lecteur utilise les routes de lecture existantes à partir des identifiants.

Pour **for-you**, `items` garde exactement le même format. L'enveloppe `data` devient :

```json
{
  "configured": false,
  "source": "personalized",
  "limit": 12,
  "topics": ["culture", "tech"],
  "items": []
}
```

Le tableau vide de cet exemple décrit uniquement le format. Les suggestions combinent
les thèmes demandés (identifiant, slug ou nom), les podcasts suivis lorsque le compte
autorise la personnalisation, puis les tendances. Les thèmes et suivis ont des quotas
pour conserver les deux sources. Si le compte désactive la personnalisation, ses
suivis ne sont pas utilisés. Les thèmes explicitement demandés restent pris en compte.

`source=personalized` signale qu'au moins une carte vient des thèmes/suivis ; sinon
les valeurs des tendances s'appliquent. `configured` porte toujours sur PostHog.
Les thèmes sont limités à 20 et les identifiants récents à 100 (128 caractères par
valeur, doublons retirés). Les épisodes de `recentEpisodeIds`, de l'historique et des
sessions du compte connecté sont exclus, ainsi que ses épisodes et podcasts masqués.
Pour un visiteur anonyme, le client doit fournir les identifiants déjà écoutés.

## Vérification et référence

```powershell
npx tsc --noEmit
npx tsx --test tests/posthog-analytics.test.ts tests/recommendations.test.ts
```

Documentation officielle consultée le 7 décembre 2026 :
[PostHog Query API](https://posthog.com/docs/api/queries).
Le corps utilisé est `{ "query": { "kind": "HogQLQuery", "query": "SELECT …" } }`
sur `/api/projects/:id/query/`, avec authentification Bearer. Le contrat demandé
utilise cette API ; les appels récurrents restent bornés par les caches ci-dessus.
