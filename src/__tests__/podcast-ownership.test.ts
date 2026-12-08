import test from "node:test";
import assert from "node:assert/strict";
import { PodcastMemberRole } from "@prisma/client";
import { PodcastTeamService, PodcastTeamDeps } from "../modules/creator/podcast-team.service.js";
import { createBookingSchema } from "../modules/studio/studio-booking.controller.js";
import { isStudioSpaceUnavailable } from "../modules/studio/studio-spaces.js";

interface MockUser {
  id: string;
  fullName: string;
  email: string;
  avatar: string | null;
  isSuspended: boolean;
}

interface MockPodcast {
  id: string;
  name: string;
  slug: string;
  ownershipStatus: "UNCLAIMED" | "CLAIMED" | "MANAGED";
}

interface MockMember {
  id: string;
  podcastId: string;
  userId: string;
  role: PodcastMemberRole;
}

function createInMemoryDeps(seed: {
  podcasts: MockPodcast[];
  users: MockUser[];
  members: MockMember[];
}) {
  const podcasts = new Map(seed.podcasts.map((p) => [p.id, { ...p }]));
  const users = new Map(seed.users.map((u) => [u.id, { ...u }]));
  const members: MockMember[] = seed.members.map((m) => ({ ...m }));
  const auditLogs: any[] = [];
  const notifications: any[] = [];
  let seq = 100;

  const hydrateMember = (m: MockMember) => {
    const u = users.get(m.userId)!;
    const p = podcasts.get(m.podcastId)!;
    return {
      ...m,
      user: { id: u.id, fullName: u.fullName, email: u.email, avatar: u.avatar },
      podcast: { id: p.id, name: p.name, slug: p.slug, ownershipStatus: p.ownershipStatus },
    };
  };

  const client: any = {
    podcast: {
      findUnique: async ({ where }: any) => podcasts.get(where.id) ?? null,
      update: async ({ where, data }: any) => {
        const p = podcasts.get(where.id);
        if (!p) throw new Error("NOT_FOUND");
        Object.assign(p, data);
        return { ...p };
      },
    },
    user: {
      findUnique: async ({ where }: any) => {
        if (where.id) return users.get(where.id) ?? null;
        if (where.email) {
          for (const u of users.values()) {
            if (u.email.toLowerCase() === where.email.toLowerCase()) return u;
          }
        }
        return null;
      },
    },
    podcastMember: {
      findUnique: async ({ where }: any) => {
        const { podcastId, userId } = where.podcastId_userId;
        const found = members.find((m) => m.podcastId === podcastId && m.userId === userId);
        return found ? hydrateMember(found) : null;
      },
      findMany: async ({ where }: any) => {
        return members
          .filter((m) => {
            if (where.podcastId && m.podcastId !== where.podcastId) return false;
            if (where.role && m.role !== where.role) return false;
            if (where.userId?.not && m.userId === where.userId.not) return false;
            return true;
          })
          .map(hydrateMember);
      },
      count: async ({ where }: any) => {
        return members.filter(
          (m) =>
            (!where.podcastId || m.podcastId === where.podcastId) &&
            (!where.role || m.role === where.role)
        ).length;
      },
      create: async ({ data }: any) => {
        const created: MockMember = {
          id: `mem-${++seq}`,
          podcastId: data.podcastId,
          userId: data.userId,
          role: data.role,
        };
        members.push(created);
        return hydrateMember(created);
      },
      upsert: async ({ where, create, update }: any) => {
        const { podcastId, userId } = where.podcastId_userId;
        const existing = members.find((m) => m.podcastId === podcastId && m.userId === userId);
        if (existing) {
          Object.assign(existing, update);
          return hydrateMember(existing);
        }
        const created: MockMember = {
          id: `mem-${++seq}`,
          podcastId: create.podcastId,
          userId: create.userId,
          role: create.role,
        };
        members.push(created);
        return hydrateMember(created);
      },
      updateMany: async ({ where, data }: any) => {
        let count = 0;
        for (const m of members) {
          if (m.podcastId === where.podcastId && where.userId.in.includes(m.userId)) {
            Object.assign(m, data);
            count++;
          }
        }
        return { count };
      },
      deleteMany: async ({ where }: any) => {
        let count = 0;
        for (let i = members.length - 1; i >= 0; i--) {
          const m = members[i];
          if (m.podcastId === where.podcastId && where.userId.in.includes(m.userId)) {
            members.splice(i, 1);
            count++;
          }
        }
        return { count };
      },
    },
    $transaction: async (fn: (tx: any) => Promise<any>) => fn(client),
  };

  const deps: PodcastTeamDeps = {
    db: client,
    audit: {
      logAction: async (entry: any) => {
        auditLogs.push(entry);
        return undefined;
      },
    },
    notify: {
      notify: async (userIds: string[], input: any) => {
        notifications.push({ userIds, input });
      },
    },
  };

  return { deps, podcasts, members, auditLogs, notifications };
}

test("directAddMember: owner and staff admin can add a co-owner (OWNER) and claim UNCLAIMED podcast", async () => {
  const { deps, podcasts, members, auditLogs } = createInMemoryDeps({
    podcasts: [{ id: "pod-1", name: "Bamako Tech", slug: "bamako-tech", ownershipStatus: "UNCLAIMED" }],
    users: [
      { id: "u-owner", fullName: "Awa Traoré", email: "awa@bko.ml", avatar: null, isSuspended: false },
      { id: "u-co", fullName: "Moussa Diallo", email: "moussa@bko.ml", avatar: null, isSuspended: false },
      { id: "u-editor", fullName: "Fatou Coulibaly", email: "fatou@bko.ml", avatar: null, isSuspended: false },
    ],
    members: [
      { id: "m-1", podcastId: "pod-1", userId: "u-owner", role: "OWNER" },
      { id: "m-2", podcastId: "pod-1", userId: "u-editor", role: "EDITOR" },
    ],
  });

  // Non-owner cannot add a co-owner
  await assert.rejects(
    () => PodcastTeamService.directAddMember("u-editor", "pod-1", { userId: "u-co", role: "OWNER" }, false, undefined, deps),
    /FORBIDDEN/
  );

  // Existing owner can add a co-owner
  const res = await PodcastTeamService.directAddMember("u-owner", "pod-1", { userId: "u-co", role: "OWNER" }, false, "127.0.0.1", deps);
  assert.equal(res.success, true);
  assert.equal(res.alreadyMember, false);
  assert.equal(res.member.role, "OWNER");
  assert.equal(podcasts.get("pod-1")!.ownershipStatus, "CLAIMED");
  assert.equal(members.filter((m) => m.role === "OWNER").length, 2);
  assert.equal(auditLogs.length, 1);

  // Idempotent when adding the same co-owner again
  const idem = await PodcastTeamService.directAddMember("u-owner", "pod-1", { userId: "u-co", role: "OWNER" }, false, undefined, deps);
  assert.equal(idem.alreadyMember, true);

  // Rejects when user already exists with a different role
  await assert.rejects(
    () => PodcastTeamService.directAddMember("u-admin", "pod-1", { userId: "u-editor", role: "OWNER" }, true, undefined, deps),
    /MEMBER_ALREADY_EXISTS_WITH_ROLE/
  );
});

test("transferOwnership: Studio owner transfers ownership atomically (demote to ADMIN or REMOVE)", async () => {
  const { deps, members, auditLogs } = createInMemoryDeps({
    podcasts: [{ id: "pod-2", name: "Culture Mali", slug: "culture-mali", ownershipStatus: "CLAIMED" }],
    users: [
      { id: "u-owner", fullName: "Awa Traoré", email: "awa@bko.ml", avatar: null, isSuspended: false },
      { id: "u-next", fullName: "Oumar Koné", email: "oumar@bko.ml", avatar: null, isSuspended: false },
      { id: "u-editor", fullName: "Fatou Coulibaly", email: "fatou@bko.ml", avatar: null, isSuspended: false },
    ],
    members: [
      { id: "m-1", podcastId: "pod-2", userId: "u-owner", role: "OWNER" },
      { id: "m-2", podcastId: "pod-2", userId: "u-editor", role: "EDITOR" },
    ],
  });

  // Self-transfer blocked in Studio
  await assert.rejects(
    () => PodcastTeamService.transferOwnership("u-owner", "pod-2", { newOwnerUserId: "u-owner" }, false, undefined, deps),
    /CANNOT_TRANSFER_TO_SELF/
  );

  // Editor cannot transfer ownership
  await assert.rejects(
    () => PodcastTeamService.transferOwnership("u-editor", "pod-2", { newOwnerUserId: "u-next" }, false, undefined, deps),
    /FORBIDDEN/
  );

  // Owner transfers to external user (previous owner becomes ADMIN)
  const res = await PodcastTeamService.transferOwnership(
    "u-owner",
    "pod-2",
    { newOwnerUserId: "u-next", previousOwnerRole: "ADMIN" },
    false,
    "127.0.0.1",
    deps
  );
  assert.equal(res.newOwner.userId, "u-next");
  assert.equal(res.newOwner.role, "OWNER");
  assert.equal(members.find((m) => m.userId === "u-next")?.role, "OWNER");
  assert.equal(members.find((m) => m.userId === "u-owner")?.role, "ADMIN");
  assert.equal(auditLogs.at(-1)?.action, "PODCAST_OWNERSHIP_TRANSFERRED");

  // New owner transfers to u-editor and removes self
  const res2 = await PodcastTeamService.transferOwnership(
    "u-next",
    "pod-2",
    { email: "fatou@bko.ml", previousOwnerRole: "REMOVE" },
    false,
    "127.0.0.1",
    deps
  );
  assert.equal(res2.newOwner.userId, "u-editor");
  assert.equal(members.find((m) => m.userId === "u-editor")?.role, "OWNER");
  assert.equal(members.find((m) => m.userId === "u-next"), undefined);
});

test("transferOwnership: Admin transfers ownership, demotes all previous owners, claims UNCLAIMED podcast, rejects suspended users", async () => {
  const { deps, podcasts, members } = createInMemoryDeps({
    podcasts: [{ id: "pod-3", name: "Business Sahel", slug: "business-sahel", ownershipStatus: "UNCLAIMED" }],
    users: [
      { id: "u-o1", fullName: "Owner 1", email: "o1@bko.ml", avatar: null, isSuspended: false },
      { id: "u-o2", fullName: "Owner 2", email: "o2@bko.ml", avatar: null, isSuspended: false },
      { id: "u-target", fullName: "Salika", email: "salika@bko.ml", avatar: null, isSuspended: false },
      { id: "u-susp", fullName: "Suspended", email: "susp@bko.ml", avatar: null, isSuspended: true },
    ],
    members: [
      { id: "m-1", podcastId: "pod-3", userId: "u-o1", role: "OWNER" },
      { id: "m-2", podcastId: "pod-3", userId: "u-o2", role: "OWNER" },
    ],
  });

  await assert.rejects(
    () => PodcastTeamService.transferOwnership("staff-admin", "pod-3", { newOwnerUserId: "u-susp" }, true, undefined, deps),
    /USER_SUSPENDED/
  );

  const res = await PodcastTeamService.transferOwnership(
    "staff-admin",
    "pod-3",
    { userId: "u-target", previousOwnerRole: "EDITOR" },
    true,
    "127.0.0.1",
    deps
  );
  assert.equal(res.newOwner.userId, "u-target");
  assert.equal(podcasts.get("pod-3")!.ownershipStatus, "CLAIMED");
  assert.equal(members.find((m) => m.userId === "u-target")?.role, "OWNER");
  assert.equal(members.find((m) => m.userId === "u-o1")?.role, "EDITOR");
  assert.equal(members.find((m) => m.userId === "u-o2")?.role, "EDITOR");
});

test("StudioBooking: mobile payload with null optionals and numeric price parses cleanly, and SALLE_VIP is blocked", () => {
  const parsed = createBookingSchema.parse({
    needType: "AUDIO_PODCAST",
    offerId: null,
    contactName: "  Moussa Traoré  ",
    podcastName: null,
    company: "",
    email: " moussa@bamako.ml ",
    phone: " 76 12 34 56 ",
    countryCode: null,
    preferredDate: "2026-12-15",
    timeSlot: "10:00",
    durationHours: 2,
    scheduledSessions: null,
    participantsCount: null,
    studioLocation: "STUDIO_PRINCIPAL",
    snippetsCount: null,
    aspectRatios: null,
    subtitlesNeeded: null,
    notes: null,
    estimatedPrice: 40000,
  });

  assert.equal(parsed.contactName, "Moussa Traoré");
  assert.equal(parsed.email, "moussa@bamako.ml");
  assert.equal(parsed.phone, "76 12 34 56");
  assert.equal(parsed.countryCode, "+223");
  assert.equal(parsed.estimatedPrice, "40000");
  assert.equal(parsed.offerId, undefined);
  assert.equal(parsed.participantsCount, undefined);

  const vipCheck = isStudioSpaceUnavailable("Salle VIP");
  assert.ok(vipCheck);
  assert.equal(vipCheck?.bookable, false);
});
