import { prisma } from "../../config/prisma.js";
import { AuditService } from "../../services/audit.service.js";
import { hostOf, normalizeTitle, similarity } from "./text-match.js";
import { EpisodeLinkService } from "./episode-link.service.js";

/** Seuil de fusion automatique : strict. En dessous, le candidat reste à valider dans l'admin. */
export const AUTO_MERGE_SCORE = 0.92;
export const DEFAULT_MIN_SCORE = 0.6;

export interface MergeCandidate {
  key: string;
  score: number;
  nameScore: number;
  episodeOverlap: number | null;
  reasons: string[];
  autoMergeEligible: boolean;
  /** Émission à conserver par défaut (celle qui a le RSS, sinon le plus d'épisodes). */
  suggestedPrimaryId: string;
  a: CandidatePodcast;
  b: CandidatePodcast;
}

interface CandidatePodcast {
  id: string;
  slug: string;
  name: string;
  cover: string;
  status: string;
  countryId: string;
  primaryLanguageCode: string;
  website: string | null;
  hasRss: boolean;
  hasYoutube: boolean;
  rssUrl: string | null;
  youtubeChannelId: string | null;
  youtubeChannelTitle: string | null;
  episodesCount: number;
  clipsCount: number;
  followersCount: number;
}

function pairKey(a: string, b: string) {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

export class PodcastMergeService {
  /** Calcule les candidats de fusion (comparaison nom, chaîne YouTube, site, recoupement des titres d'épisodes). */
  static async findCandidates(opts: { minScore?: number; podcastId?: string } = {}): Promise<MergeCandidate[]> {
    const minScore = opts.minScore ?? DEFAULT_MIN_SCORE;
    const podcasts = await prisma.podcast.findMany({
      where: { status: { notIn: ["ARCHIVED"] } },
      select: {
        id: true, slug: true, name: true, cover: true, status: true, countryId: true,
        primaryLanguageCode: true, website: true,
        rssFeed: { select: { url: true } },
        youtubeChannel: { select: { channelId: true, channelTitle: true } },
        alternateTitles: { select: { title: true } },
        _count: { select: { episodes: true, clips: true, followers: true } },
      },
    });

    const decisions = await prisma.podcastMergeDecision.findMany({ select: { podcastAId: true, podcastBId: true } });
    const decided = new Set(decisions.map((d) => pairKey(d.podcastAId, d.podcastBId)));

    const prepared = podcasts.map((p) => ({
      p,
      names: [p.name, p.youtubeChannel?.channelTitle, ...p.alternateTitles.map((t) => t.title)].filter(Boolean) as string[],
      host: hostOf(p.website),
    }));

    const out: MergeCandidate[] = [];
    for (let i = 0; i < prepared.length; i++) {
      for (let j = i + 1; j < prepared.length; j++) {
        const A = prepared[i];
        const B = prepared[j];
        if (opts.podcastId && A.p.id !== opts.podcastId && B.p.id !== opts.podcastId) continue;
        // Incompatibles : deux flux RSS ou deux chaînes YouTube ne se fusionnent pas.
        if (A.p.rssFeed && B.p.rssFeed) continue;
        if (A.p.youtubeChannel && B.p.youtubeChannel) continue;
        if (decided.has(pairKey(A.p.id, B.p.id))) continue;

        let nameScore = 0;
        for (const na of A.names) for (const nb of B.names) nameScore = Math.max(nameScore, similarity(na, nb));
        if (nameScore < 0.55) continue;

        const reasons: string[] = [];
        if (nameScore >= 0.999) reasons.push("NOM_IDENTIQUE");
        else reasons.push("NOM_SIMILAIRE");
        const yt = A.p.youtubeChannel || B.p.youtubeChannel;
        const other = A.p.youtubeChannel ? B.p : A.p;
        if (yt && similarity(yt.channelTitle, other.name) >= 0.9) reasons.push("CHAINE_YOUTUBE_MEME_NOM");

        const sameHost = Boolean(A.host && B.host && A.host === B.host && !/(youtube|spotify|apple|facebook|instagram|linktr)/.test(A.host));
        if (sameHost) reasons.push("MEME_SITE");
        const sameCountry = A.p.countryId === B.p.countryId;
        const sameLang = A.p.primaryLanguageCode === B.p.primaryLanguageCode;
        if (sameCountry) reasons.push("MEME_PAYS");
        if (sameLang) reasons.push("MEME_LANGUE");

        const overlap = await this.episodeOverlap(A.p.id, B.p.id);
        if (overlap !== null && overlap >= 0.3) reasons.push("EPISODES_COMMUNS");

        const overlapTerm = overlap !== null ? overlap : nameScore >= 0.999 ? 0.5 : 0;
        let score = 0.65 * nameScore + 0.35 * overlapTerm;
        if (sameHost) score += 0.1;
        if (!sameCountry) score -= 0.1;
        if (!sameLang) score -= 0.05;
        score = Math.max(0, Math.min(1, score));
        if (score < minScore) continue;

        // Auto strict : nom identique, même pays et langue, sources complémentaires, ET preuve par les épisodes
        // (recoupement >= 30 %) ou, si les deux ont très peu d'épisodes, même site / même nom de chaîne.
        const bothHaveEpisodes = A.p._count.episodes >= 3 && B.p._count.episodes >= 3;
        const proof = bothHaveEpisodes
          ? (overlap ?? 0) >= 0.3
          : sameHost || reasons.includes("CHAINE_YOUTUBE_MEME_NOM");
        const complementary = Boolean((A.p.rssFeed && B.p.youtubeChannel) || (A.p.youtubeChannel && B.p.rssFeed));
        const autoMergeEligible =
          score >= AUTO_MERGE_SCORE && nameScore >= 0.95 && sameCountry && sameLang && complementary && proof;

        const toC = (x: typeof A): CandidatePodcast => ({
          id: x.p.id, slug: x.p.slug, name: x.p.name, cover: x.p.cover, status: x.p.status,
          countryId: x.p.countryId, primaryLanguageCode: x.p.primaryLanguageCode, website: x.p.website,
          hasRss: Boolean(x.p.rssFeed), hasYoutube: Boolean(x.p.youtubeChannel),
          rssUrl: x.p.rssFeed?.url ?? null, youtubeChannelId: x.p.youtubeChannel?.channelId ?? null,
          youtubeChannelTitle: x.p.youtubeChannel?.channelTitle ?? null,
          episodesCount: x.p._count.episodes, clipsCount: x.p._count.clips, followersCount: x.p._count.followers,
        });
        const primary =
          A.p.rssFeed && !B.p.rssFeed ? A : B.p.rssFeed && !A.p.rssFeed ? B : A.p._count.episodes >= B.p._count.episodes ? A : B;
        out.push({
          key: pairKey(A.p.id, B.p.id),
          score: Math.round(score * 1000) / 1000,
          nameScore: Math.round(nameScore * 1000) / 1000,
          episodeOverlap: overlap === null ? null : Math.round(overlap * 1000) / 1000,
          reasons,
          autoMergeEligible,
          suggestedPrimaryId: primary.p.id,
          a: toC(A),
          b: toC(B),
        });
      }
    }
    return out.sort((x, y) => y.score - x.score);
  }

  /** Part des titres d'épisodes de la plus petite émission retrouvés (normalisés) dans l'autre. null si pas assez d'épisodes. */
  private static async episodeOverlap(aId: string, bId: string): Promise<number | null> {
    const [ea, eb] = await Promise.all([
      prisma.episode.findMany({ where: { podcastId: aId }, select: { title: true }, orderBy: { publishedAt: "desc" }, take: 60 }),
      prisma.episode.findMany({ where: { podcastId: bId }, select: { title: true }, orderBy: { publishedAt: "desc" }, take: 60 }),
    ]);
    if (ea.length < 3 || eb.length < 3) return null;
    const [small, big] = ea.length <= eb.length ? [ea, eb] : [eb, ea];
    const bigNorm = big.map((e) => normalizeTitle(e.title));
    const bigSet = new Set(bigNorm);
    let hits = 0;
    for (const e of small) {
      const n = normalizeTitle(e.title);
      if (!n) continue;
      if (bigSet.has(n) || bigNorm.some((o) => similarity(n, o) >= 0.85)) hits++;
    }
    return hits / small.length;
  }

  static async ignore(aId: string, bId: string, adminId?: string) {
    const [x, y] = aId < bId ? [aId, bId] : [bId, aId];
    await prisma.podcastMergeDecision.upsert({
      where: { podcastAId_podcastBId: { podcastAId: x, podcastBId: y } },
      update: { decision: "IGNORED", decidedById: adminId },
      create: { podcastAId: x, podcastBId: y, decision: "IGNORED", decidedById: adminId },
    });
    return { ignored: true };
  }

  /** Fusion automatique : uniquement les candidats au-dessus du seuil strict. dryRun par défaut côté contrôleur. */
  static async autoMerge(opts: { dryRun: boolean; adminId?: string }) {
    const candidates = (await this.findCandidates({ minScore: AUTO_MERGE_SCORE })).filter((c) => c.autoMergeEligible);
    const done: any[] = [];
    const used = new Set<string>();
    for (const c of candidates) {
      if (used.has(c.a.id) || used.has(c.b.id)) continue;
      used.add(c.a.id);
      used.add(c.b.id);
      const primaryId = c.suggestedPrimaryId;
      const duplicateId = primaryId === c.a.id ? c.b.id : c.a.id;
      if (opts.dryRun) {
        done.push({ primaryId, duplicateId, score: c.score, names: [c.a.name, c.b.name] });
        continue;
      }
      const report = await this.merge(primaryId, duplicateId, opts.adminId, c.score);
      done.push({ primaryId, duplicateId, score: c.score, report });
    }
    return { dryRun: opts.dryRun, threshold: AUTO_MERGE_SCORE, count: done.length, items: done };
  }

  /**
   * Fusion sans perte : déplace TOUT ce qui référence l'émission en double (épisodes, abonnés, clips, notes,
   * membres, sources RSS / YouTube, statistiques d'épisodes, favoris et historiques via les épisodes…).
   * Les lignes en conflit d'unicité (ex. même abonné des deux côtés) sont dédoublonnées, pas perdues.
   */
  static async merge(primaryId: string, duplicateId: string, adminId?: string, score?: number) {
    if (primaryId === duplicateId) throw new Error("MERGE_SAME_PODCAST");
    const [primary, duplicate] = await Promise.all([
      prisma.podcast.findUnique({ where: { id: primaryId }, include: { rssFeed: true, youtubeChannel: true, alternateTitles: true } }),
      prisma.podcast.findUnique({ where: { id: duplicateId }, include: { rssFeed: true, youtubeChannel: true } }),
    ]);
    if (!primary || !duplicate) throw new Error("PODCAST_NOT_FOUND");
    if (primary.rssFeed && duplicate.rssFeed) throw new Error("MERGE_CONFLICT_RSS: les deux émissions ont déjà un flux RSS.");
    if (primary.youtubeChannel && duplicate.youtubeChannel) throw new Error("MERGE_CONFLICT_YOUTUBE: les deux émissions ont déjà une chaîne YouTube.");

    const before = await prisma.$transaction([
      prisma.episode.count({ where: { podcastId: primaryId } }),
      prisma.episode.count({ where: { podcastId: duplicateId } }),
      prisma.podcastFollow.count({ where: { podcastId: primaryId } }),
      prisma.podcastFollow.count({ where: { podcastId: duplicateId } }),
      prisma.clip.count({ where: { podcastId: primaryId } }),
      prisma.clip.count({ where: { podcastId: duplicateId } }),
    ]);

    const moved: Record<string, number> = {};
    await prisma.$transaction(
      async (tx) => {
        // 1. Tables qui référencent Podcast.id (découvertes dans le catalogue PostgreSQL : rien n'est oublié).
        const fks = (await tx.$queryRawUnsafe(`
          SELECT c.conrelid::regclass::text AS tbl, a.attname AS col, c.conrelid AS oid
          FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
          WHERE c.contype = 'f' AND c.confrelid = '"Podcast"'::regclass AND array_length(c.conkey,1) = 1`)) as Array<{ tbl: string; col: string; oid: number }>;

        // Saisons : si le même numéro existe chez le principal, les épisodes y sont rattachés.
        await tx.$executeRawUnsafe(
          `UPDATE "Episode" e SET "seasonId" = ps.id FROM "Season" ds JOIN "Season" ps ON ps."podcastId" = $1 AND ps."number" = ds."number"
           WHERE e."seasonId" = ds.id AND ds."podcastId" = $2`, primaryId, duplicateId);
        await tx.$executeRawUnsafe(
          `DELETE FROM "Season" ds USING "Season" ps WHERE ds."podcastId" = $2 AND ps."podcastId" = $1 AND ps."number" = ds."number"`,
          primaryId, duplicateId);

        // Slugs d'épisodes en conflit : suffixe stable.
        await tx.$executeRawUnsafe(
          `UPDATE "Episode" d SET slug = d.slug || '-' || substr(d.id, length(d.id) - 5)
           WHERE d."podcastId" = $2 AND EXISTS (SELECT 1 FROM "Episode" p WHERE p."podcastId" = $1 AND p.slug = d.slug)`,
          primaryId, duplicateId);

        // Embeddings : recalculés plus tard pour l'émission fusionnée.
        await tx.$executeRawUnsafe(`DELETE FROM "PodcastEmbedding" WHERE "podcastId" = $1`, duplicateId);

        for (const fk of fks) {
          const table = fk.tbl; // déjà entre guillemets par regclass
          if (table === '"PodcastEmbedding"') continue;
          // Colonnes d'une contrainte d'unicité contenant la colonne FK (hors clé primaire technique id seule).
          const uniques = (await tx.$queryRawUnsafe(
            `SELECT array_agg(a.attname ORDER BY a.attnum) AS cols
             FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
             WHERE i.indrelid = $1::oid AND i.indisunique GROUP BY i.indexrelid`, fk.oid)) as Array<{ cols: string[] }>;
          for (const u of uniques) {
            if (!u.cols.includes(fk.col) || u.cols.length === 1) continue;
            const others = u.cols.filter((c) => c !== fk.col);
            const cond = others.map((c) => `d."${c}" IS NOT DISTINCT FROM p."${c}"`).join(" AND ");
            await tx.$executeRawUnsafe(
              `DELETE FROM ${table} d WHERE d."${fk.col}" = $2 AND EXISTS (SELECT 1 FROM ${table} p WHERE p."${fk.col}" = $1 AND ${cond})`,
              primaryId, duplicateId);
          }
          const n = await tx.$executeRawUnsafe(`UPDATE ${table} SET "${fk.col}" = $1 WHERE "${fk.col}" = $2`, primaryId, duplicateId);
          if (n > 0) moved[table.replace(/"/g, "")] = n;
        }

        // 2. Titres alternatifs : l'ancien nom reste trouvable.
        const hasAlt = primary.alternateTitles.some((t) => normalizeTitle(t.title) === normalizeTitle(duplicate.name));
        if (!hasAlt && normalizeTitle(duplicate.name) !== normalizeTitle(primary.name)) {
          await tx.podcastAlternateTitle.create({ data: { podcastId: primaryId, title: duplicate.name } });
        }

        // 3. Champs manquants du principal complétés par le doublon.
        const patch: Record<string, any> = {};
        if (!primary.cover && duplicate.cover) patch.cover = duplicate.cover;
        if (!primary.banner && duplicate.banner) patch.banner = duplicate.banner;
        if (!primary.website && duplicate.website) patch.website = duplicate.website;
        if ((!primary.description || primary.description.length < 20) && duplicate.description) patch.description = duplicate.description;
        if (!primary.organizationId && duplicate.organizationId) patch.organizationId = duplicate.organizationId;
        if (Object.keys(patch).length) await tx.podcast.update({ where: { id: primaryId }, data: patch });

        // 4. Redirection de l'ancien slug, puis suppression du doublon (désormais vide).
        await tx.slugRedirect.upsert({
          where: { entityType_oldSlug: { entityType: "PODCAST", oldSlug: duplicate.slug } },
          update: { newSlug: primary.slug, targetId: primaryId },
          create: { entityType: "PODCAST", oldSlug: duplicate.slug, newSlug: primary.slug, targetId: primaryId },
        });
        await tx.podcastMergeDecision.upsert({
          where: { podcastAId_podcastBId: primaryId < duplicateId ? { podcastAId: primaryId, podcastBId: duplicateId } : { podcastAId: duplicateId, podcastBId: primaryId } },
          update: { decision: "MERGED", score, decidedById: adminId },
          create: {
            podcastAId: primaryId < duplicateId ? primaryId : duplicateId,
            podcastBId: primaryId < duplicateId ? duplicateId : primaryId,
            decision: "MERGED", score, decidedById: adminId,
          },
        });
        await tx.podcast.delete({ where: { id: duplicateId } });
      },
      { timeout: 120000, maxWait: 20000 }
    );

    // 5. Rapprochement audio + vidéo des épisodes de l'émission fusionnée (seuil strict, le reste en candidats).
    let link: any = null;
    try {
      link = await EpisodeLinkService.reconcilePodcast(primaryId, { apply: true });
    } catch (e: any) {
      link = { error: e?.message };
    }

    const after = await prisma.$transaction([
      prisma.episode.count({ where: { podcastId: primaryId } }),
      prisma.podcastFollow.count({ where: { podcastId: primaryId } }),
      prisma.clip.count({ where: { podcastId: primaryId } }),
    ]);

    await AuditService.logAction({
      actorId: adminId,
      action: "PODCAST_MERGED",
      entityType: "PODCAST",
      entityId: primaryId,
      previousState: { duplicateId, duplicateName: duplicate.name, duplicateSlug: duplicate.slug },
      newState: { primaryId, moved },
    });

    return {
      success: true,
      message: `« ${duplicate.name} » fusionnée dans « ${primary.name} ».`,
      primaryId,
      duplicateId,
      moved,
      totals: {
        episodes: { before: { primary: before[0], duplicate: before[1] }, after: after[0] },
        followers: { before: { primary: before[2], duplicate: before[3] }, after: after[1] },
        clips: { before: { primary: before[4], duplicate: before[5] }, after: after[2] },
      },
      episodeLinking: link,
    };
  }
}
