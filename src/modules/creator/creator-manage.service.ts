import { PodcastMemberRole, EpisodeStatus, Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma.js";
import { StorageFactory } from "../../services/storage/storage.factory.js";
import { SsrfProtectionService } from "../../services/ssrf-protection.service.js";
import { MediaResolverService } from "./media-resolver.service.js";
import { formatEpisodeLanguages, resolveLanguageMutation } from "../../utils/language.js";

const WRITERS: PodcastMemberRole[] = ["OWNER", "ADMIN", "EDITOR"];
const MANAGERS: PodcastMemberRole[] = ["OWNER", "ADMIN"];
const ANY: PodcastMemberRole[] = ["OWNER", "ADMIN", "EDITOR", "ANALYST"];

async function assertMember(userId: string, podcastId: string, allowed: PodcastMemberRole[]) {
  const member = await prisma.podcastMember.findUnique({ where: { podcastId_userId: { podcastId, userId } } });
  if (!member || !allowed.includes(member.role)) throw new Error("FORBIDDEN");
  return member;
}

async function loadEpisode(episodeId: string) {
  const episode = await prisma.episode.findUnique({ where: { id: episodeId } });
  if (!episode) throw new Error("EPISODE_NOT_FOUND");
  return episode;
}

/** Annule les jobs de publication en attente pour un épisode. */
async function cancelPublishJobs(episodeId: string) {
  await prisma.jobQueueItem.updateMany({
    where: { queueName: "episodes-publisher", status: "PENDING", payload: { path: ["episodeId"], equals: episodeId } },
    data: { status: "CANCELLED" },
  });
}

export class CreatorManageService {
  // ───────────────────────── ÉPISODES ─────────────────────────

  /** Vue complète pour l'équipe (brouillons inclus) : alimente l'écran d'édition. */
  static async getEpisode(userId: string, episodeId: string) {
    const episode = await prisma.episode.findUnique({
      where: { id: episodeId },
      include: {
        podcast: {
          select: {
            id: true,
            name: true,
            slug: true,
            cover: true,
            status: true,
            countryId: true,
            primaryLanguageCode: true,
            primaryLanguage: true,
            secondaryLanguages: { include: { language: true } },
          },
        },
        language: true,
        secondaryLanguages: { include: { language: true } },
        season: true,
        mediaSources: { include: { mediaAsset: { select: { id: true, status: true, sizeBytes: true, durationSeconds: true } } }, orderBy: { createdAt: "asc" } },
        people: { include: { person: true } },
        topics: { include: { topic: true } },
        _count: { select: { transcripts: true, chapters: true } },
      },
    });
    if (!episode) throw new Error("EPISODE_NOT_FOUND");
    await assertMember(userId, episode.podcastId, ANY);
    // BigInt non sérialisable en JSON
    return formatEpisodeLanguages({
      ...episode,
      mediaSources: episode.mediaSources.map((m) => ({
        ...m,
        mediaAsset: m.mediaAsset ? { ...m.mediaAsset, sizeBytes: Number(m.mediaAsset.sizeBytes) } : null,
      })),
    });
  }

  static async updateEpisode(
    userId: string,
    episodeId: string,
    data: {
      title?: string;
      summary?: string | null;
      description?: string;
      cover?: string | null;
      seasonId?: string | null;
      seasonNumber?: number | null;
      episodeNumber?: number | null;
      episodeType?: any;
      explicit?: boolean;
      languageCode?: string | null;
      language?: any;
      languageId?: string | null;
      languageCodes?: string[];
      languages?: any[];
      secondaryLanguageCodes?: string[];
      secondaryLanguages?: any[];
      topicIds?: string[];
      people?: Array<{ personId: string; role?: any }>;
    }
  ) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);

    if (data.seasonId) {
      const season = await prisma.season.findUnique({ where: { id: data.seasonId } });
      if (!season || season.podcastId !== episode.podcastId) throw new Error("SEASON_NOT_FOUND");
    }

    const langMutation = await resolveLanguageMutation(data, {
      currentPrimary: episode.languageCode,
      allowNullPrimary: true,
    });

    const {
      topicIds,
      people,
      seasonNumber,
      languageCode: _lc,
      language: _l,
      languageId: _lid,
      languageCodes: _lcs,
      languages: _ls,
      secondaryLanguageCodes: _slcs,
      secondaryLanguages: _sls,
      ...scalar
    } = data;

    const updateScalar: Record<string, any> = { ...scalar };
    if (langMutation) {
      updateScalar.languageCode = langMutation.primaryCode;
    }

    if (seasonNumber !== undefined && updateScalar.seasonId === undefined) {
      if (seasonNumber === null) {
        updateScalar.seasonId = null;
      } else {
        const sNum = Number(seasonNumber);
        if (Number.isInteger(sNum) && sNum > 0) {
          const season = await prisma.season.upsert({
            where: { podcastId_number: { podcastId: episode.podcastId, number: sNum } },
            update: {},
            create: { podcastId: episode.podcastId, number: sNum, title: `Saison ${sNum}` },
          });
          updateScalar.seasonId = season.id;
        }
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      if (langMutation) {
        if (langMutation.secondaryCodes !== undefined) {
          await tx.episodeLanguage.deleteMany({ where: { episodeId } });
          if (langMutation.secondaryCodes.length > 0) {
            await tx.episodeLanguage.createMany({
              data: langMutation.secondaryCodes.map((languageCode) => ({ episodeId, languageCode })),
              skipDuplicates: true,
            });
          }
        } else if (langMutation.removePrimaryFromSecondary && langMutation.primaryCode) {
          await tx.episodeLanguage.deleteMany({
            where: { episodeId, languageCode: langMutation.primaryCode },
          });
        }
      }
      if (topicIds) {
        await tx.episodeTopic.deleteMany({ where: { episodeId } });
        await tx.episodeTopic.createMany({ data: topicIds.map((topicId) => ({ episodeId, topicId })), skipDuplicates: true });
      }
      if (people) {
        await tx.episodePerson.deleteMany({ where: { episodeId } });
        await tx.episodePerson.createMany({
          data: people.map((p) => ({ episodeId, personId: p.personId, role: p.role || "GUEST" })),
          skipDuplicates: true,
        });
      }
      // Le slug reste stable : renommer un épisode ne casse pas les liens déjà partagés.
      return tx.episode.update({
        where: { id: episodeId },
        data: { ...updateScalar, isManuallyEdited: true },
        include: {
          language: true,
          secondaryLanguages: { include: { language: true } },
          season: true,
          people: { include: { person: true } },
          topics: { include: { topic: true } },
        },
      });
    });

    return formatEpisodeLanguages(updated);
  }

  /** Dépublie : l'épisode redevient un brouillon (et toute programmation est annulée). */
  static async unpublishEpisode(userId: string, episodeId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);
    const allowed: EpisodeStatus[] = ["PUBLISHED", "SCHEDULED", "PENDING_REVIEW", "UNLISTED"];
    if (!allowed.includes(episode.status)) throw new Error("INVALID_STATE");
    await cancelPublishJobs(episodeId);
    return prisma.episode.update({ where: { id: episodeId }, data: { status: "DRAFT" } });
  }

  /** Annule une programmation sans perdre l'épisode. */
  static async unscheduleEpisode(userId: string, episodeId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);
    if (episode.status !== "SCHEDULED") throw new Error("INVALID_STATE");
    await cancelPublishJobs(episodeId);
    return prisma.episode.update({ where: { id: episodeId }, data: { status: "DRAFT", publishedAt: null } });
  }

  static async archiveEpisode(userId: string, episodeId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, MANAGERS);
    await cancelPublishJobs(episodeId);
    return prisma.episode.update({ where: { id: episodeId }, data: { status: "ARCHIVED" } });
  }

  static async restoreEpisode(userId: string, episodeId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, MANAGERS);
    if (episode.status !== "ARCHIVED") throw new Error("INVALID_STATE");
    return prisma.episode.update({ where: { id: episodeId }, data: { status: "DRAFT" } });
  }

  // ───────────────────────── SOURCES MÉDIA ─────────────────────────

  static async removeMediaSource(userId: string, episodeId: string, sourceId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);
    const source = await prisma.mediaSource.findUnique({ where: { id: sourceId } });
    if (!source || source.episodeId !== episodeId) throw new Error("SOURCE_NOT_FOUND");

    // Un épisode en ligne doit toujours garder au moins une source lisible.
    if (["PUBLISHED", "SCHEDULED"].includes(episode.status)) {
      const count = await prisma.mediaSource.count({ where: { episodeId } });
      if (count <= 1) throw new Error("EPISODE_NEEDS_MEDIA");
    }

    await prisma.mediaSource.delete({ where: { id: sourceId } });

    // Fichier hébergé : on libère le quota et on supprime l'objet (si plus aucune source ne l'utilise).
    if (source.mediaAssetId) {
      const stillUsed = await prisma.mediaSource.count({ where: { mediaAssetId: source.mediaAssetId } });
      if (!stillUsed) {
        const asset = await prisma.mediaAsset.update({ where: { id: source.mediaAssetId }, data: { status: "DELETED" } });
        await StorageFactory.getProvider().deleteObject(asset.key).catch(() => {});
      }
    }
    return { id: sourceId };
  }

  static async setPrimarySource(userId: string, episodeId: string, sourceId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);
    const source = await prisma.mediaSource.findUnique({ where: { id: sourceId } });
    if (!source || source.episodeId !== episodeId) throw new Error("SOURCE_NOT_FOUND");

    const field = source.type === "AUDIO" ? "isPrimaryAudio" : "isPrimaryVideo";
    await prisma.$transaction([
      prisma.mediaSource.updateMany({ where: { episodeId, type: source.type }, data: { [field]: false } }),
      prisma.mediaSource.update({ where: { id: sourceId }, data: { [field]: true } }),
    ]);
    return { id: sourceId };
  }

  /**
   * Secours manuel Studio : attache ou remplace la vidéo YouTube d'un épisode existant
   * sans jamais altérer sa source audio.
   */
  static async setYoutube(
    userId: string,
    episodeId: string,
    data: { url: string; durationSeconds?: number }
  ) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);

    const resolved = MediaResolverService.resolveUrl(data.url, "VIDEO");
    if (resolved.provider !== "YOUTUBE" || !resolved.externalId) {
      throw new Error("INVALID_YOUTUBE_URL");
    }

    const videoId = resolved.externalId;
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
    const embedUrl = `https://www.youtube-nocookie.com/embed/${videoId}`;
    let thumbnail: string | null = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
    let status: "ACTIVE" | "EMBED_BLOCKED" = "ACTIVE";
    let lastError: string | null = null;

    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`, {
          signal: ctrl.signal,
        });
        if (res.status === 401 || res.status === 403) {
          status = "EMBED_BLOCKED";
          lastError = "Le propriétaire de la vidéo n'autorise pas sa lecture sur d'autres sites.";
        } else if (res.ok) {
          const j: any = await res.json();
          if (j?.thumbnail_url) thumbnail = j.thumbnail_url;
        }
      } finally {
        clearTimeout(t);
      }
    } catch {
      // Vérification oEmbed non bloquante
    }

    await prisma.$transaction(async (tx) => {
      await tx.mediaSource.updateMany({
        where: { episodeId: episode.id, type: "VIDEO", isPrimaryVideo: true },
        data: { isPrimaryVideo: false },
      });
      await tx.mediaSource.deleteMany({
        where: { episodeId: episode.id, type: "VIDEO", provider: "YOUTUBE" },
      });
      await tx.mediaSource.create({
        data: {
          episodeId: episode.id,
          type: "VIDEO",
          sourceType: "EXTERNAL",
          provider: "YOUTUBE",
          playbackMode: "EMBED",
          externalId: videoId,
          externalUrl: watchUrl,
          embedUrl,
          durationSeconds: data.durationSeconds ? Math.round(Number(data.durationSeconds)) : null,
          isPrimaryVideo: true,
          isPrimaryAudio: false,
          status,
          lastError,
          lastCheckedAt: new Date(),
        },
      });
      if (!episode.cover && thumbnail) {
        await tx.episode.update({
          where: { id: episode.id },
          data: { cover: thumbnail },
        });
      }
    });

    return this.getEpisode(userId, episode.id);
  }

  /**
   * Retire la source YouTube d'un épisode Studio (en conservant la source audio).
   */
  static async removeYoutube(userId: string, episodeId: string) {
    const episode = await loadEpisode(episodeId);
    await assertMember(userId, episode.podcastId, WRITERS);

    if (["PUBLISHED", "SCHEDULED"].includes(episode.status)) {
      const remaining = await prisma.mediaSource.count({
        where: {
          episodeId: episode.id,
          NOT: { type: "VIDEO", provider: "YOUTUBE" },
        },
      });
      if (remaining === 0) throw new Error("EPISODE_NEEDS_MEDIA");
    }

    await prisma.mediaSource.deleteMany({
      where: { episodeId: episode.id, type: "VIDEO", provider: "YOUTUBE" },
    });

    return this.getEpisode(userId, episode.id);
  }

  /**
   * Prévisualise un lien collé par le créateur : fournisseur détecté + titre/vignette
   * (oEmbed) pour pré-remplir le formulaire. Les échecs oEmbed ne sont jamais bloquants.
   */
  static async previewLink(rawUrl: string, mediaTypePreference?: "AUDIO" | "VIDEO") {
    const resolved = MediaResolverService.resolveUrl(rawUrl, mediaTypePreference);
    const oembedUrl: Record<string, string> = {
      YOUTUBE: `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(resolved.externalUrl)}`,
      VIMEO: `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(resolved.externalUrl)}`,
      SPOTIFY: `https://open.spotify.com/oembed?url=${encodeURIComponent(resolved.externalUrl)}`,
      SOUNDCLOUD: `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(resolved.externalUrl)}`,
    };
    let meta: { title?: string; author?: string; thumbnail?: string } = {};
    const endpoint = oembedUrl[resolved.provider];
    if (endpoint) {
      try {
        const res = await SsrfProtectionService.safeFetch(endpoint, { Accept: "application/json" });
        const j = JSON.parse(res.text);
        meta = { title: j.title, author: j.author_name, thumbnail: j.thumbnail_url };
      } catch {
        /* le lien reste utilisable sans métadonnées */
      }
    }
    return { ...resolved, meta };
  }

  // ───────────────────────── SAISONS ─────────────────────────

  static async listSeasons(userId: string, podcastId: string) {
    await assertMember(userId, podcastId, ANY);
    return prisma.season.findMany({ where: { podcastId }, orderBy: { number: "asc" }, include: { _count: { select: { episodes: true } } } });
  }

  static async createSeason(userId: string, podcastId: string, data: { number?: number; title?: string; description?: string; cover?: string }) {
    await assertMember(userId, podcastId, WRITERS);
    let number = data.number;
    if (!number) {
      const last = await prisma.season.findFirst({ where: { podcastId }, orderBy: { number: "desc" } });
      number = (last?.number ?? 0) + 1;
    } else if (await prisma.season.findUnique({ where: { podcastId_number: { podcastId, number } } })) {
      throw new Error("SEASON_EXISTS");
    }
    return prisma.season.create({ data: { podcastId, number, title: data.title, description: data.description, cover: data.cover } });
  }

  static async updateSeason(userId: string, seasonId: string, data: { title?: string | null; description?: string | null; cover?: string | null }) {
    const season = await prisma.season.findUnique({ where: { id: seasonId } });
    if (!season) throw new Error("SEASON_NOT_FOUND");
    await assertMember(userId, season.podcastId, WRITERS);
    return prisma.season.update({ where: { id: seasonId }, data });
  }

  static async deleteSeason(userId: string, seasonId: string) {
    const season = await prisma.season.findUnique({ where: { id: seasonId } });
    if (!season) throw new Error("SEASON_NOT_FOUND");
    await assertMember(userId, season.podcastId, MANAGERS);
    // Les épisodes sont conservés (seasonId → null).
    await prisma.season.delete({ where: { id: seasonId } });
    return { id: seasonId };
  }

  // ───────────────────────── STATISTIQUES ─────────────────────────

  static async getAnalytics(userId: string, podcastId: string, days: number) {
    await assertMember(userId, podcastId, ANY);
    const since = new Date();
    since.setUTCHours(0, 0, 0, 0);
    since.setUTCDate(since.getUTCDate() - (days - 1));

    const where: Prisma.EpisodeDailyStatsWhereInput = { date: { gte: since }, episode: { podcastId } };
    const [daily, perEpisode, followers, newFollowers, episodes] = await Promise.all([
      prisma.episodeDailyStats.groupBy({
        by: ["date"],
        where,
        _sum: { plays: true, qualifiedPlays: true, completedPlays: true, totalPlayTimeSeconds: true, uniqueListeners: true },
        orderBy: { date: "asc" },
      }),
      prisma.episodeDailyStats.groupBy({
        by: ["episodeId"],
        where,
        _sum: { plays: true, completedPlays: true },
        orderBy: { _sum: { plays: "desc" } },
        take: 5,
      }),
      prisma.podcastFollow.count({ where: { podcastId } }),
      prisma.podcastFollow.count({ where: { podcastId, createdAt: { gte: since } } }),
      prisma.episode.groupBy({ by: ["status"], where: { podcastId }, _count: { id: true } }),
    ]);

    const titles = await prisma.episode.findMany({
      where: { id: { in: perEpisode.map((e) => e.episodeId) } },
      select: { id: true, title: true },
    });
    const titleOf = new Map(titles.map((t) => [t.id, t.title]));
    const n = (v: number | bigint | null | undefined) => Number(v ?? 0);

    const series = daily.map((d) => ({
      date: d.date.toISOString().slice(0, 10),
      plays: n(d._sum.plays),
      qualifiedPlays: n(d._sum.qualifiedPlays),
      completedPlays: n(d._sum.completedPlays),
      listeningMinutes: Math.round(n(d._sum.totalPlayTimeSeconds) / 60),
      uniqueListeners: n(d._sum.uniqueListeners),
    }));
    const total = (k: "plays" | "qualifiedPlays" | "completedPlays" | "listeningMinutes") => series.reduce((s, d) => s + d[k], 0);

    return {
      days,
      totals: {
        plays: total("plays"),
        qualifiedPlays: total("qualifiedPlays"),
        completedPlays: total("completedPlays"),
        listeningMinutes: total("listeningMinutes"),
        followers,
        newFollowers,
      },
      series,
      topEpisodes: perEpisode.map((e) => ({
        episodeId: e.episodeId,
        title: titleOf.get(e.episodeId) ?? "Épisode supprimé",
        plays: n(e._sum.plays),
        completedPlays: n(e._sum.completedPlays),
      })),
      episodesByStatus: episodes.map((e) => ({ status: e.status, count: e._count.id })),
    };
  }
}
