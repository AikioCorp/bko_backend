import test from "node:test";
import assert from "node:assert/strict";
import { StudioBookingNeed, StudioBookingStatus } from "@prisma/client";
import { prisma } from "../src/config/prisma.js";
import { MailService } from "../src/services/mail/mail.service.js";
import {
  getBusinessHoursUntil,
  subtractBusinessHours,
  validateStudioBookingSlot,
  isBusinessDateString,
  STUDIO_OPEN_MINUTES,
  STUDIO_CLOSE_MINUTES,
  STUDIO_VISIT_LATEST_START_MINUTES,
  RESCHEDULE_MIN_BUSINESS_HOURS,
  CANCEL_FREE_MIN_BUSINESS_HOURS,
} from "../src/modules/studio/studio-business-hours.js";
import {
  StudioBookingService,
  assertSessionOutsideRescheduleWindow,
  getRescheduleEligibility,
} from "../src/modules/studio/studio-booking.service.js";
import { StudioDraftReminderService } from "../src/modules/studio/studio-draft-reminder.service.js";
import {
  NotificationService,
  inferNotificationCategory,
  resolveNotificationActionUrl,
  resolveNotificationActionLabel,
} from "../src/services/notification.service.js";
import { generateStudioInvoicePdf } from "../src/utils/pdf-invoice.js";

test("studio business hours: 72h reschedule & 48h cancel exclude weekends", () => {
  // Vendredi 2026-12-11 10:00 UTC -> Lundi 2026-12-14 10:00 UTC = 24h ouvrées (sam/dim exclus)
  const fri10 = new Date("2026-12-11T10:00:00.000Z");
  const mon10 = new Date("2026-12-14T10:00:00.000Z");
  const wed10 = new Date("2026-12-16T10:00:00.000Z");
  const thu10 = new Date("2026-12-10T10:00:00.000Z");

  assert.equal(getBusinessHoursUntil(mon10, fri10), 24);
  assert.equal(getBusinessHoursUntil(wed10, fri10), 72);
  assert.equal(getBusinessHoursUntil(mon10, thu10), 48);

  assert.equal(
    subtractBusinessHours(wed10, RESCHEDULE_MIN_BUSINESS_HOURS).toISOString(),
    fri10.toISOString()
  );
  assert.equal(
    subtractBusinessHours(mon10, CANCEL_FREE_MIN_BUSINESS_HOURS).toISOString(),
    thu10.toISOString()
  );

  // < 72h ouvrées doit bloquer le reschedule
  assert.throws(
    () => assertSessionOutsideRescheduleWindow("2026-12-14", "10:00", fri10.getTime()),
    (err: any) => err?.code === "RESCHEDULE_WINDOW_CLOSED" && err?.statusCode === 400
  );

  // Exactement 72h ouvrées autorise le reschedule
  assert.doesNotThrow(() =>
    assertSessionOutsideRescheduleWindow("2026-12-16", "10:00", fri10.getTime())
  );

  // Éligibilité : 24h ouvrées avant séance => ni reschedule, ni annulation gratuite
  const eligLate = getRescheduleEligibility(
    {
      status: StudioBookingStatus.CONFIRMED,
      needType: StudioBookingNeed.VIDEO_PODCAST,
      preferredDate: "2026-12-14",
      timeSlot: "10:00",
    },
    fri10.getTime()
  );
  assert.equal(eligLate.canReschedule, false);
  assert.equal(eligLate.canCancelFree, false);
  assert.equal(eligLate.businessHoursUntilSession, 24);

  // 48h ouvrées avant séance => annulation gratuite OK, mais reschedule bloqué (< 72h)
  const elig48 = getRescheduleEligibility(
    {
      status: StudioBookingStatus.CONFIRMED,
      needType: StudioBookingNeed.VIDEO_PODCAST,
      preferredDate: "2026-12-14",
      timeSlot: "10:00",
    },
    thu10.getTime()
  );
  assert.equal(elig48.canReschedule, false);
  assert.equal(elig48.canCancelFree, true);
  assert.equal(elig48.businessHoursUntilSession, 48);
});

test("strict studio opening hours: Mon-Fri 09:00-18:00, never weekend, never same day, min 7h advance, visit max 17:30", () => {
  assert.equal(STUDIO_OPEN_MINUTES, 9 * 60);
  assert.equal(STUDIO_CLOSE_MINUTES, 18 * 60);
  assert.equal(STUDIO_VISIT_LATEST_START_MINUTES, 17 * 60 + 30);

  // 2026-12-12 = Samedi, 2026-12-13 = Dimanche, 2026-12-14 = Lundi
  assert.equal(isBusinessDateString("2026-12-12"), false);
  assert.equal(isBusinessDateString("2026-12-13"), false);
  assert.equal(isBusinessDateString("2026-12-14"), true);

  const mondayMorning = new Date("2026-12-14T08:00:00.000Z");

  // 1. Week-end refusé
  const satRes = validateStudioBookingSlot({
    date: "2026-12-19",
    startMinutes: 10 * 60,
    endMinutes: 11 * 60,
    now: mondayMorning,
  });
  assert.equal(satRes.valid, false);
  if (!satRes.valid) assert.equal(satRes.code, "WEEKEND_CLOSED");

  // 2. Même jour refusé (même si > 7h plus tard)
  const sameDayRes = validateStudioBookingSlot({
    date: "2026-12-14",
    startMinutes: 16 * 60,
    endMinutes: 17 * 60,
    now: mondayMorning,
  });
  assert.equal(sameDayRes.valid, false);
  if (!sameDayRes.valid) assert.equal(sameDayRes.code, "SAME_DAY_NOT_ALLOWED");

  // 3. Aucun créneau ne démarre à 18h00
  const start18 = validateStudioBookingSlot({
    date: "2026-12-15",
    startMinutes: 18 * 60,
    endMinutes: 19 * 60,
    now: mondayMorning,
  });
  assert.equal(start18.valid, false);
  if (!start18.valid) assert.equal(start18.code, "OUTSIDE_OPENING_HOURS");

  // 4. 1h à 17h00 => fin 18h00 => OK ; 2h à 17h00 => fin 19h00 => refusé ; 2h à 16h00 => fin 18h00 => OK
  assert.equal(
    validateStudioBookingSlot({
      date: "2026-12-15",
      startMinutes: 17 * 60,
      endMinutes: 18 * 60,
      now: mondayMorning,
    }).valid,
    true
  );
  const twoHoursAt17 = validateStudioBookingSlot({
    date: "2026-12-15",
    startMinutes: 17 * 60,
    endMinutes: 19 * 60,
    now: mondayMorning,
  });
  assert.equal(twoHoursAt17.valid, false);
  if (!twoHoursAt17.valid) assert.equal(twoHoursAt17.code, "OUTSIDE_OPENING_HOURS");

  assert.equal(
    validateStudioBookingSlot({
      date: "2026-12-15",
      startMinutes: 16 * 60,
      endMinutes: 18 * 60,
      now: mondayMorning,
    }).valid,
    true
  );

  // 5. Visite 15-30 min : 17h30 OK, 17h45 refusé
  assert.equal(
    validateStudioBookingSlot({
      date: "2026-12-15",
      startMinutes: 17 * 60 + 30,
      endMinutes: 18 * 60,
      isVisit: true,
      now: mondayMorning,
    }).valid,
    true
  );
  const visit1745 = validateStudioBookingSlot({
    date: "2026-12-15",
    startMinutes: 17 * 60 + 45,
    endMinutes: 18 * 60,
    isVisit: true,
    now: mondayMorning,
  });
  assert.equal(visit1745.valid, false);
  if (!visit1745.valid) assert.equal(visit1745.code, "OUTSIDE_OPENING_HOURS");
});

test("getAvailability enforces 09:00-18:00 Mon-Fri, max start times, and weekend closure", async () => {
  const originalFindMany = prisma.studioBooking.findMany;
  try {
    prisma.studioBooking.findMany = (async () => []) as any;

    // Futur samedi (2027-01-02 est un samedi)
    const weekend = await StudioBookingService.getAvailability({
      date: "2027-01-02",
      durationHours: 1,
    });
    assert.equal(weekend.isOpenDay, false);
    assert.equal(weekend.slots.every((s) => !s.available && s.reason === "WEEKEND_CLOSED"), true);

    // Futur lundi (2027-01-04) — 1h : créneaux de 09:00 à 17:00, jamais 18:00
    const mon1h = await StudioBookingService.getAvailability({
      date: "2027-01-04",
      durationHours: 1,
    });
    assert.equal(mon1h.isOpenDay, true);
    assert.equal(mon1h.openingHours.start, "09:00");
    assert.equal(mon1h.openingHours.end, "18:00");
    assert.equal(mon1h.slots[0].start, "09:00");
    assert.equal(mon1h.slots[mon1h.slots.length - 1].start, "17:00");
    assert.equal(mon1h.slots.some((s) => s.start === "18:00"), false);

    // Futur lundi — 2h : 16:00 dispo, 17:00 indispo (dépasse 18h00)
    const mon2h = await StudioBookingService.getAvailability({
      date: "2027-01-04",
      durationHours: 2,
    });
    const slot16 = mon2h.slots.find((s) => s.start === "16:00");
    const slot17 = mon2h.slots.find((s) => s.start === "17:00");
    assert.equal(slot16?.available, true);
    assert.equal(slot17?.available, false);
    assert.equal(slot17?.reason, "EXCEEDS_CLOSING_HOURS");

    // Visite gratuite 30 min : dernier départ 17:30
    const visit = await StudioBookingService.getAvailability({
      date: "2027-01-04",
      needType: "STUDIO_VISIT",
      durationHours: 0.5,
    });
    assert.equal(visit.slots[visit.slots.length - 1].start, "17:30");
    assert.equal(visit.slots[visit.slots.length - 1].available, true);
  } finally {
    prisma.studioBooking.findMany = originalFindMany;
  }
});

test("StudioDraftReminderService sends exactly one email after 24h inactivity", async () => {
  const originalFindMany = prisma.studioBookingDraft.findMany;
  const originalUpdateMany = prisma.studioBookingDraft.updateMany;
  const originalEnqueue = MailService.enqueue;

  const sentMails: any[] = [];
  let claimedOnce = false;

  try {
    prisma.studioBookingDraft.findMany = (async () => [
      {
        id: "draft-1",
        userId: "user-1",
        needType: StudioBookingNeed.VIDEO_PODCAST,
        offerId: "offer-1",
        studioLocation: "STUDIO_PRINCIPAL",
        preferredDate: "2027-01-05",
        timeSlot: "10:00",
        durationHours: 2,
        scheduledSessions: null,
        items: [{ name: "Formule Express", quantity: 2, unitPrice: 35000, subtotal: 70000 }],
        estimatedTotal: 70000,
        estimatedPrice: "70 000 FCFA",
        contactName: "Amadou",
        email: "amadou@example.com",
        notes: null,
        reminderSentAt: null,
        user: { id: "user-1", email: "amadou@example.com", fullName: "Amadou" },
        offer: { id: "offer-1", name: "Formule Express", price: "35 000", unit: "FCFA / h" },
      },
    ]) as any;

    prisma.studioBookingDraft.updateMany = (async () => {
      if (claimedOnce) return { count: 0 };
      claimedOnce = true;
      return { count: 1 };
    }) as any;

    MailService.enqueue = (async (mail: any) => {
      sentMails.push(mail);
    }) as any;

    const firstRun = await StudioDraftReminderService.processPendingReminders(
      new Date("2027-01-04T12:00:00.000Z")
    );
    assert.equal(firstRun.sent, 1);
    assert.equal(sentMails.length, 1);
    assert.equal(sentMails[0].to, "amadou@example.com");

    // Second run: claim atomic returns 0 => aucun doublon
    const secondRun = await StudioDraftReminderService.processPendingReminders(
      new Date("2027-01-04T13:00:00.000Z")
    );
    assert.equal(secondRun.sent, 0);
    assert.equal(secondRun.skipped, 1);
    assert.equal(sentMails.length, 1);
  } finally {
    prisma.studioBookingDraft.findMany = originalFindMany;
    prisma.studioBookingDraft.updateMany = originalUpdateMany;
    MailService.enqueue = originalEnqueue;
  }
});

test("NotificationService guarantees actionUrl, category inference, and unreadCount", () => {
  assert.equal(inferNotificationCategory("STUDIO_BOOKING_CONFIRMED"), "STUDIO");
  assert.equal(inferNotificationCategory("NEW_EPISODE"), "EPISODE");
  assert.equal(inferNotificationCategory("TEAM_MEMBER_ADDED"), "TEAM");

  // Même sans link fourni, actionUrl est toujours une route interne valide
  const studioUrl = resolveNotificationActionUrl("STUDIO_BOOKING_CONFIRMED", "STUDIO", null, null);
  assert.equal(studioUrl, "/tarifs?tab=bookings");
  assert.equal(
    resolveNotificationActionLabel("STUDIO_BOOKING_CONFIRMED", "STUDIO", studioUrl),
    "Voir ma réservation"
  );

  // Lien externe non sûr est ignoré au profit du fallback interne
  const safeUrl = resolveNotificationActionUrl(
    "STUDIO_BOOKING_NEW",
    "STUDIO",
    "https://evil.example/phish",
    null
  );
  assert.equal(safeUrl, "/admin/studio");
  assert.equal(typeof NotificationService.markOneRead, "function");
});

test("generateStudioInvoicePdf produces branded Bamako Podcast PDF with Aikio Corp legal footer", () => {
  const buf = generateStudioInvoicePdf({
    reference: "BKO-STU-20261207-AB12",
    createdAt: "07/12/2026",
    contactName: "Amadou Diallo",
    email: "amadou@example.com",
    phone: "+223 70 00 00 00",
    company: "Studio Mali",
    podcastName: "Voix de Bamako",
    offerName: "Pack Créateur",
    needType: "VIDEO_PODCAST",
    studioLocation: "Studio Principal",
    preferredDate: "2027-01-05",
    timeSlot: "10:00",
    durationHours: 1,
    scheduledSessions: [
      { index: 1, date: "2027-01-05", timeSlot: "10:00", durationHours: 1 },
      { index: 2, date: "2027-01-12", timeSlot: "10:00", durationHours: 1 },
    ],
    participantsCount: 3,
    snippetsCount: 4,
    subtitlesNeeded: true,
    estimatedPrice: "145 000 FCFA",
    depositAmount: 50000,
    depositStatus: "PAID",
    depositMethod: "ORANGE_MONEY",
    depositRef: "BKO-DEP-XYZ9",
    depositPaidAt: "07/12/2026",
    status: "CONFIRMED",
    statusLabel: "Confirmée",
  });

  const text = buf.toString("latin1");
  assert.equal(text.startsWith("%PDF-1.4\n"), true);
  assert.equal(text.endsWith("%%EOF"), true);
  assert.equal(text.includes("/Encoding /WinAnsiEncoding"), true);
  assert.equal(text.includes("BAMAKO PODCAST"), true);
  assert.equal(text.includes("Aikio Corp. S.A.S"), true);
  assert.equal(text.includes("MA.BKO.2017.B.8613"), true);
  assert.equal(text.includes("084130402C"), true);
  assert.equal(text.includes("Rue 839, Porte 99"), true);
  assert.equal(text.includes("Rue 826, Porte 272"), true);
  assert.equal(text.includes("+223 90 75 90 90"), true);
  assert.equal(text.includes("hello@aikio.co"), true);
  assert.equal(text.includes("BKO-STU-20261207-AB12"), true);
  assert.equal(text.includes("95 000 FCFA"), true); // Solde restant : 145 000 - 50 000
});
