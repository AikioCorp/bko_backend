import type { Mail } from "./mail.service.js";

export const APP_URL = (process.env.APP_URL ?? "https://www.bamakopodcast.studio").replace(/\/$/, "");

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function emailShell(opts: {
  preheader: string;
  badge?: string;
  title: string;
  contentHtml: string;
  cta?: { label: string; url: string };
  footerNote?: string;
}) {
  const ctaHtml = opts.cta
    ? `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center" style="margin: 28px auto 16px auto;">
      <tr>
        <td align="center" bgcolor="#FFBF00" style="background-color: #FFBF00 !important; border-radius: 12px; padding: 0;">
          <a href="${esc(opts.cta.url)}" target="_blank" style="display: inline-block; padding: 14px 32px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 700; color: #09090B !important; text-decoration: none; border-radius: 12px; letter-spacing: 0.3px; background-color: #FFBF00 !important;">
            ${esc(opts.cta.label)} &rarr;
          </a>
        </td>
      </tr>
    </table>
    <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 12px; line-height: 18px; color: #71717A; text-align: center;">
      Si le bouton ne s'ouvre pas, suivez ce lien :<br>
      <a href="${esc(opts.cta.url)}" target="_blank" style="color: #FFBF00; text-decoration: underline; word-break: break-all;">
        ${esc(opts.cta.url)}
      </a>
    </p>
  `
    : "";

  return `<!doctype html>
<html lang="fr" xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light only">
  <meta name="supported-color-schemes" content="light only">
  <title>${esc(opts.title)}</title>
  <style>
    :root { color-scheme: light only; supported-color-schemes: light only; }
    html, body { margin: 0 !important; padding: 0 !important; background-color: transparent !important; }
    body { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table { border-collapse: collapse; mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    u + .body { background-color: transparent !important; }
    div[style*="margin: 16px 0"] { margin: 0 !important; }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: transparent !important; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; -webkit-font-smoothing: antialiased;">
  <!-- Preheader text for inbox preview -->
  <span style="display: none; font-size: 1px; color: #09090B; line-height: 1px; max-height: 0px; max-width: 0px; opacity: 0; overflow: hidden;">
    ${esc(opts.preheader)}
  </span>

  <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: transparent !important; margin: 0; padding: 0;">
    <tr>
      <td align="center" style="padding: 20px 8px; background-color: transparent !important;">
        <!-- Card Container -->
        <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="max-width: 540px; background-color: #141416; border: 1px solid #27272A; border-radius: 18px; overflow: hidden; box-shadow: 0 4px 20px rgba(0, 0, 0, 0.4);">
          <!-- Top Header -->
          <tr>
            <td align="center" style="padding: 32px 32px 12px 32px;">
              <table role="presentation" border="0" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center">
                    <div style="display: inline-block; background-color: #1F1F23; border: 1px solid #333338; border-radius: 100px; padding: 6px 16px;">
                      <span style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 11px; font-weight: 800; letter-spacing: 2px; color: #FFBF00; text-transform: uppercase;">
                        ${esc(opts.badge ?? "BAMAKO PODCAST")}
                      </span>
                    </div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Content -->
          <tr>
            <td style="padding: 12px 32px 28px 32px;">
              <h1 style="margin: 0 0 18px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 22px; font-weight: 700; color: #FFFFFF; line-height: 1.35; letter-spacing: -0.3px; text-align: center;">
                ${esc(opts.title)}
              </h1>

              ${opts.contentHtml}

              ${ctaHtml}
            </td>
          </tr>

          <!-- Divider -->
          <tr>
            <td style="padding: 0 32px;">
              <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="border-top: 1px solid #27272A; font-size: 1px; line-height: 1px;">&nbsp;</td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td align="center" style="padding: 24px 32px 28px 32px; text-align: center;">
              <p style="margin: 0 0 8px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 12px; font-weight: 600; color: #A1A1AA;">
                Bamako Podcast &bull; La voix du Mali et d'Afrique
              </p>
              <p style="margin: 0 0 12px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 11px; color: #71717A;">
                ${esc(opts.footerNote ?? "Vous recevez cet email car vous avez un compte sur Bamako Podcast.")}
              </p>
              <p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 11px; color: #52525B;">
                <a href="${APP_URL}" target="_blank" style="color: #A1A1AA; text-decoration: underline;">bamakopodcast.studio</a>
                &nbsp;&bull;&nbsp;
                <a href="${APP_URL}/privacy" target="_blank" style="color: #A1A1AA; text-decoration: underline;">Confidentialité</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function renderOtpBox(code: string) {
  return `
    <table role="presentation" border="0" cellpadding="0" cellspacing="0" align="center" style="margin: 24px auto;">
      <tr>
        <td align="center" bgcolor="#1C1C1F" style="background-color: #1C1C1F; border: 1px solid #333338; border-radius: 14px; padding: 22px 32px; text-align: center;">
          <span style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 11px; font-weight: 700; letter-spacing: 2px; color: #A1A1AA; text-transform: uppercase; display: block; margin-bottom: 8px;">CODE DE VÉRIFICATION</span>
          <span style="font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Segoe UI', Roboto, sans-serif; font-size: 38px; font-weight: 800; letter-spacing: 10px; color: #FFBF00; display: block; margin-bottom: 8px; padding-left: 10px;">${esc(code)}</span>
          <span style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 12px; font-weight: 500; color: #71717A; display: block;">Valable 15 minutes &bull; Usage unique</span>
        </td>
      </tr>
    </table>

    <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="margin: 20px 0;">
      <tr>
        <td bgcolor="#18181B" style="background-color: #18181B; border-left: 3px solid #FFBF00; border-radius: 8px; padding: 12px 16px;">
          <p style="margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 18px; color: #D4D4D8;">
            &#128274; <strong>Sécurité :</strong> Ne partagez jamais ce code. L'équipe de Bamako Podcast ne vous le demandera jamais.
          </p>
        </td>
      </tr>
    </table>
  `;
}

function text(title: string, paragraphs: string[], url?: string) {
  return [title, "", ...paragraphs, ...(url ? ["", url] : []), "", "— Bamako Podcast"].join("\n");
}

export const Emails = {
  async otp(to: string, code: string, userName?: string | null): Promise<Mail> {
    const greeting = userName?.trim() ? `Bonjour ${userName.trim().split(" ")[0]},` : "Bonjour,";
    const paragraphs = [
      greeting,
      "Pour sécuriser votre compte et finaliser votre inscription, veuillez saisir le code de vérification ci-dessous :",
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Pour sécuriser votre compte et finaliser votre inscription, veuillez saisir le code de vérification ci-dessous :
      </p>
      ${renderOtpBox(code)}
      <p style="margin: 16px 0 0 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 18px; color: #71717A;">
        Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet email en toute sécurité : votre compte reste protégé.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `${code} est votre code de vérification Bamako Podcast`,
      badge: "VÉRIFICATION",
      title: "Vérifiez votre compte",
      contentHtml,
    });

    return {
      to,
      subject: `${code} est votre code de vérification Bamako Podcast`,
      html: htmlContent,
      text: text("Vérifiez votre compte", paragraphs),
    };
  },

  async loginOtp(to: string, code: string, userName?: string | null): Promise<Mail> {
    const greeting = userName?.trim() ? `Bonjour ${userName.trim().split(" ")[0]},` : "Bonjour,";
    const paragraphs = [
      greeting,
      "Voici votre code de connexion instantanée pour accéder directement à votre compte Bamako Podcast :",
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Voici votre code de connexion instantanée pour accéder directement à votre compte Bamako Podcast :
      </p>
      ${renderOtpBox(code)}
      <p style="margin: 16px 0 0 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 18px; color: #71717A;">
        Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet email en toute sécurité.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `${code} est votre code de connexion instantanée`,
      badge: "CONNEXION",
      title: "Connexion instantanée",
      contentHtml,
    });

    return {
      to,
      subject: `${code} est votre code de connexion Bamako Podcast`,
      html: htmlContent,
      text: text("Connexion instantanée", paragraphs),
    };
  },

  async resetPassword(to: string, otpCode: string, userName?: string | null): Promise<Mail> {
    const url = `${APP_URL}/reset-password?email=${encodeURIComponent(to)}&code=${encodeURIComponent(otpCode)}`;
    const greeting = userName?.trim() ? `Bonjour ${userName.trim().split(" ")[0]},` : "Bonjour,";
    const paragraphs = [
      greeting,
      "Vous avez demandé à réinitialiser le mot de passe de votre compte Bamako Podcast.",
      `Votre code de réinitialisation est : ${otpCode}`,
      "Ce code est valable 15 minutes.",
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Vous avez demandé à réinitialiser votre mot de passe. Voici votre code sécurisé à usage unique :
      </p>
      ${renderOtpBox(otpCode)}
      <p style="margin: 16px 0 0 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 18px; color: #71717A;">
        Si vous n'êtes pas à l'origine de cette demande, ignorez cet email : votre mot de passe reste inchangé.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `Code ${otpCode} — Réinitialisation de votre mot de passe`,
      badge: "SÉCURITÉ",
      title: "Réinitialisation du mot de passe",
      contentHtml,
      cta: { label: "Réinitialiser mon mot de passe", url },
    });

    return {
      to,
      subject: `${otpCode} est votre code de réinitialisation Bamako Podcast`,
      html: htmlContent,
      text: text("Réinitialisation du mot de passe", paragraphs, url),
    };
  },

  invitation(to: string, o: { podcastName: string; inviterName: string; roleLabel: string; token: string }): Mail {
    const url = `${APP_URL}/invitations/accept?token=${encodeURIComponent(o.token)}`;
    const paragraphs = [
      `${o.inviterName} vous invite à rejoindre l'équipe du podcast « ${o.podcastName} » en tant que ${o.roleLabel}.`,
      "Connectez-vous avec cette adresse email pour accepter l'invitation. Le lien est valable 7 jours.",
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        <strong>${esc(o.inviterName)}</strong> vous invite à rejoindre l'équipe du podcast <strong>« ${esc(o.podcastName)} »</strong> en tant que <strong>${esc(o.roleLabel)}</strong>.
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Rejoignez le studio pour collaborer à la production et à la publication des épisodes.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `Invitation : rejoignez l'équipe de « ${o.podcastName} »`,
      badge: "INVITATION STUDIO",
      title: "Rejoignez l'équipe",
      contentHtml,
      cta: { label: "Voir et accepter l'invitation", url },
    });

    return {
      to,
      subject: `Invitation : rejoignez « ${o.podcastName} »`,
      html: htmlContent,
      text: text("Invitation à rejoindre une équipe", paragraphs, url),
    };
  },

  teamMemberAdded(to: string, o: { podcastName: string; roleLabel: string; podcastId: string; inviterName?: string }): Mail {
    const url = `${APP_URL}/studio/podcasts/${o.podcastId}`;
    const inviterNote = o.inviterName ? ` par ${esc(o.inviterName)}` : "";
    const paragraphs = [
      `Vous avez été ajouté à l'équipe du podcast « ${o.podcastName} » en tant que ${o.roleLabel}.`,
      "Votre accès est immédiatement actif dans votre Studio Bamako Podcast. Aucune validation ni jeton n'est nécessaire.",
      "Accédez directement à votre émission : " + url,
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Vous faites désormais partie de l'équipe de l'émission <strong>« ${esc(o.podcastName)} »</strong>${inviterNote} avec le rôle de <strong>${esc(o.roleLabel)}</strong>.
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Vos autorisations sont immédiatement actives dans votre Studio. Vous pouvez commencer à gérer l'émission dès maintenant sans aucune acceptation préalable.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `Vous avez rejoint l'équipe de « ${o.podcastName} »`,
      badge: "STUDIO",
      title: "Accès actif à l'émission",
      contentHtml,
      cta: { label: "Ouvrir l’émission", url },
    });

    return {
      to,
      subject: `Vous avez rejoint l'équipe de « ${o.podcastName} »`,
      html: htmlContent,
      text: text("Accès actif à l'émission", paragraphs, url),
    };
  },

  notification(to: string, o: { title: string; body?: string | null; link?: string | null }): Mail {
    const url = o.link ? (o.link.startsWith("http") ? o.link : `${APP_URL}${o.link}`) : undefined;
    const paragraphs = o.body ? [o.body] : [];

    const contentHtml = paragraphs
      .map(
        (p) =>
          `<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">${esc(
            p
          )}</p>`
      )
      .join("");

    const htmlContent = emailShell({
      preheader: o.title,
      badge: "BAMAKO PODCAST",
      title: o.title,
      contentHtml,
      cta: url ? { label: "Écouter sur Bamako Podcast", url } : undefined,
    });

    return {
      to,
      subject: o.title,
      html: htmlContent,
      text: text(o.title, paragraphs, url),
    };
  },

  welcome(to: string, userName?: string | null): Mail {
    const greeting = userName?.trim() ? `Bonjour ${userName.trim()},` : "Bonjour,";
    const personalizeUrl = `${APP_URL}/onboarding`;
    const exploreUrl = `${APP_URL}/podcasts`;
    const supportUrl = `${APP_URL}/support`;

    const paragraphs = [
      greeting,
      "Bienvenue sur Bamako Podcast, la plateforme de référence pour découvrir, écouter et soutenir les podcasts et les voix du Mali et d'Afrique.",
      "Pour profiter d'une expérience adaptée à vos goûts, choisissez vos langues d'écoute et vos centres d'intérêt favoris.",
      "Personnaliser mes écoutes : " + personalizeUrl,
      "Découvrir les émissions : " + exploreUrl,
      "Besoin d'aide ? Notre support est à votre disposition : " + supportUrl,
    ];

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Bienvenue sur <strong>Bamako Podcast</strong>, la plateforme de référence pour découvrir, écouter et soutenir les podcasts et les voix du Mali et d'Afrique.
      </p>
      <p style="margin: 0 0 20px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Pour profiter dès maintenant d'une expérience sur mesure, configurez vos langues d'écoute et vos thématiques préférées.
      </p>

      <table role="presentation" border="0" cellpadding="0" cellspacing="0" width="100%" style="margin: 24px 0 12px 0;">
        <tr>
          <td align="center" style="padding: 0 0 12px 0;">
            <a href="${esc(personalizeUrl)}" target="_blank" style="display: block; width: 100%; max-width: 320px; padding: 14px 24px; text-align: center; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 15px; font-weight: 700; color: #09090B !important; text-decoration: none; border-radius: 12px; background-color: #FFBF00 !important; box-sizing: border-box;">
              Personnaliser mes écoutes &rarr;
            </a>
          </td>
        </tr>
        <tr>
          <td align="center">
            <a href="${esc(exploreUrl)}" target="_blank" style="display: block; width: 100%; max-width: 320px; padding: 12px 24px; text-align: center; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 14px; font-weight: 600; color: #E4E4E7 !important; text-decoration: none; border-radius: 12px; background-color: #27272A; border: 1px solid #3F3F46; box-sizing: border-box;">
              Découvrir les émissions
            </a>
          </td>
        </tr>
      </table>

      <p style="margin: 24px 0 0 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; font-size: 13px; line-height: 18px; color: #71717A; text-align: center;">
        Besoin d'assistance ? Consultez notre <a href="${esc(supportUrl)}" target="_blank" style="color: #FFBF00; text-decoration: underline;">centre d'aide</a> ou répondez directement à cet email.
      </p>
    `;

    const htmlContent = emailShell({
      preheader: `Bienvenue sur Bamako Podcast, ${esc(userName || "cher auditeur")}`,
      badge: "BIENVENUE",
      title: "Bienvenue sur Bamako Podcast",
      contentHtml,
    });

    return {
      to,
      subject: "Bienvenue sur Bamako Podcast",
      html: htmlContent,
      text: text("Bienvenue sur Bamako Podcast", paragraphs),
    };
  },

  studioBookingClientConfirmation(
    to: string,
    o: {
      reference: string;
      contactName: string;
      needLabel: string;
      isVisit?: boolean;
      offerName?: string | null;
      spaceLabel: string;
      preferredDate?: string | null;
      timeSlot?: string | null;
      durationLabel?: string | null;
      scheduledSessionsSummary?: string[];
      optionsSummary?: string[];
      estimatedPrice?: string | null;
      notes?: string | null;
    }
  ): Mail {
    const trackingUrl = `${APP_URL}/tarifs`;
    const rows: Array<[string, string]> = [
      ["Référence", o.reference],
      ["Type", o.needLabel],
    ];
    if (o.offerName) rows.push(["Formule", o.offerName]);
    rows.push(["Espace", o.spaceLabel]);
    if (o.preferredDate) rows.push(["Date souhaitée", o.preferredDate]);
    if (o.timeSlot) rows.push(["Créneau", o.timeSlot]);
    if (o.durationLabel) rows.push(["Durée", o.durationLabel]);
    if (o.optionsSummary && o.optionsSummary.length > 0) {
      rows.push(["Options", o.optionsSummary.join(", ")]);
    }
    if (o.estimatedPrice) rows.push(["Total estimé", o.estimatedPrice]);

    const rowsHtml = rows
      .map(
        ([k, v]) => `
        <tr>
          <td style="padding: 8px 12px; font-size: 13px; color: #A1A1AA; border-bottom: 1px solid #27272A; width: 38%;">${esc(k)}</td>
          <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #FFFFFF; border-bottom: 1px solid #27272A;">${esc(v)}</td>
        </tr>`
      )
      .join("");

    const sessionsHtml =
      o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Jours de tournage sélectionnés</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.scheduledSessionsSummary.map((s) => `<li>${esc(s)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const title = o.isVisit
      ? "Demande de visite Studio reçue"
      : "Demande de réservation reçue";

    const intro = o.isVisit
      ? "Nous avons bien reçu votre demande de visite gratuite du studio Bamako Podcast. Elle est actuellement en attente de confirmation par notre équipe."
      : "Nous avons bien reçu votre demande de réservation studio. Elle est actuellement en attente de confirmation par notre équipe.";

    const contentHtml = `
      <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Bonjour <strong>${esc(o.contactName)}</strong>,
      </p>
      <p style="margin: 0 0 18px 0; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(intro)}
      </p>
      <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 16px 0;">
        ${rowsHtml}
      </table>
      ${sessionsHtml}
      ${
        o.notes
          ? `<div style="background-color: #18181B; border-left: 3px solid #FFBF00; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
               <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Votre message</p>
               <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #D4D4D8; white-space: pre-line;">${esc(o.notes)}</p>
             </div>`
          : ""
      }
      <p style="margin: 16px 0 0 0; font-size: 13px; line-height: 1.6; color: #A1A1AA;">
        Notre équipe vérifie le planning et vous confirmera votre créneau sous 24h par email ou téléphone/WhatsApp. Vos créneaux restent modifiables en ligne jusqu'à 72h ouvrées (lundi à vendredi, hors week-end) avant chaque séance. Toute annulation à moins de 48h ouvrées est décomptée.
      </p>
    `;

    const paragraphs = [
      `Bonjour ${o.contactName},`,
      intro,
      ...rows.map(([k, v]) => `${k} : ${v}`),
      ...(o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? ["", "Jours de tournage sélectionnés :", ...o.scheduledSessionsSummary.map((s) => `- ${s}`)]
        : []),
      ...(o.notes ? [`Votre message : ${o.notes}`] : []),
      "Notre équipe vérifie le planning et vous confirmera votre créneau sous 24h par email ou WhatsApp. Vos créneaux restent modifiables en ligne jusqu'à 72h ouvrées (lundi à vendredi, hors week-end) avant chaque séance. Toute annulation à moins de 48h ouvrées est décomptée.",
    ];

    const htmlContent = emailShell({
      preheader: `${title} — Référence ${o.reference}`,
      badge: o.isVisit ? "VISITE STUDIO" : "RÉSERVATION STUDIO",
      title,
      contentHtml,
      cta: { label: "Suivre ma demande", url: trackingUrl },
      footerNote: "Cet accusé de réception fait suite à votre demande sur Bamako Podcast Studio.",
    });

    return {
      to,
      subject: `${title} — Référence ${o.reference}`,
      html: htmlContent,
      text: text(title, paragraphs, trackingUrl),
    };
  },

  studioBookingTeamNotification(
    to: string,
    o: {
      reference: string;
      needLabel: string;
      isVisit?: boolean;
      offerName?: string | null;
      spaceLabel: string;
      preferredDate?: string | null;
      timeSlot?: string | null;
      durationLabel?: string | null;
      scheduledSessionsSummary?: string[];
      optionsSummary?: string[];
      estimatedPrice?: string | null;
      contactName: string;
      podcastName?: string | null;
      company?: string | null;
      clientEmail: string;
      clientPhone: string;
      notes?: string | null;
    }
  ): Mail {
    const adminUrl = `${APP_URL}/admin/studio`;
    const bookingRows: Array<[string, string]> = [
      ["Référence", o.reference],
      ["Type", o.needLabel],
    ];
    if (o.offerName) bookingRows.push(["Formule", o.offerName]);
    bookingRows.push(["Espace", o.spaceLabel]);
    if (o.preferredDate) bookingRows.push(["Date souhaitée", o.preferredDate]);
    if (o.timeSlot) bookingRows.push(["Créneau", o.timeSlot]);
    if (o.durationLabel) bookingRows.push(["Durée", o.durationLabel]);
    if (o.optionsSummary && o.optionsSummary.length > 0) {
      bookingRows.push(["Options", o.optionsSummary.join(", ")]);
    }
    bookingRows.push(["Total estimé", o.estimatedPrice || (o.isVisit ? "Gratuit" : "Sur devis")]);

    const clientRows: Array<[string, string]> = [
      ["Nom", o.contactName],
      ["Email", o.clientEmail],
      ["Téléphone", o.clientPhone],
    ];
    if (o.podcastName) clientRows.push(["Podcast / Émission", o.podcastName]);
    if (o.company) clientRows.push(["Organisation", o.company]);

    const renderTable = (rows: Array<[string, string]>) =>
      rows
        .map(
          ([k, v]) => `
          <tr>
            <td style="padding: 8px 12px; font-size: 13px; color: #A1A1AA; border-bottom: 1px solid #27272A; width: 38%;">${esc(k)}</td>
            <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #FFFFFF; border-bottom: 1px solid #27272A;">${esc(v)}</td>
          </tr>`
        )
        .join("");

    const sessionsHtml =
      o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 0 0 18px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Jours de tournage choisis</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.scheduledSessionsSummary.map((s) => `<li>${esc(s)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const title = o.isVisit
      ? `Nouvelle demande de visite (${o.reference})`
      : `Nouvelle réservation Studio (${o.reference})`;

    const contentHtml = `
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #D4D4D8;">
        Une nouvelle demande vient d'être enregistrée et attend la confirmation de l'équipe.
      </p>
      <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase; letter-spacing: 1px;">
        Détails de la demande
      </p>
      <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 0 0 18px 0;">
        ${renderTable(bookingRows)}
      </table>
      ${sessionsHtml}
      <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase; letter-spacing: 1px;">
        Coordonnées client
      </p>
      <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 0 0 16px 0;">
        ${renderTable(clientRows)}
      </table>
      ${
        o.notes
          ? `<div style="background-color: #18181B; border-left: 3px solid #FFBF00; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
               <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Notes du client</p>
               <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #D4D4D8; white-space: pre-line;">${esc(o.notes)}</p>
             </div>`
          : ""
      }
    `;

    const paragraphs = [
      "Nouvelle demande studio à traiter :",
      ...bookingRows.map(([k, v]) => `${k} : ${v}`),
      ...(o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? ["", "Jours de tournage choisis :", ...o.scheduledSessionsSummary.map((s) => `- ${s}`)]
        : []),
      "",
      "Coordonnées client :",
      ...clientRows.map(([k, v]) => `${k} : ${v}`),
      ...(o.notes ? ["", `Notes : ${o.notes}`] : []),
    ];

    const htmlContent = emailShell({
      preheader: `${o.contactName} — ${o.spaceLabel} ${o.preferredDate ?? ""} ${o.timeSlot ?? ""}`.trim(),
      badge: "ÉQUIPE STUDIO",
      title,
      contentHtml,
      cta: { label: "Ouvrir le backoffice Studio", url: adminUrl },
      footerNote: "Notification interne automatique — Bamako Podcast Studio.",
    });

    return {
      to,
      subject: `[Studio] ${o.isVisit ? "Demande de visite" : "Nouvelle réservation"} ${o.reference} — ${o.contactName}`,
      html: htmlContent,
      text: text(title, paragraphs, adminUrl),
    };
  },

  studioBookingStatusUpdate(
    to: string,
    o: {
      reference: string;
      contactName: string;
      status: string;
      statusLabel: string;
      statusColor: string;
      needLabel: string;
      offerName?: string | null;
      spaceLabel: string;
      preferredDate?: string | null;
      timeSlot?: string | null;
      durationLabel?: string | null;
      scheduledSessionsSummary?: string[];
      estimatedPrice?: string | null;
      assignedToName?: string | null;
      teamMessage?: string | null;
    }
  ): Mail {
    const trackingUrl = `${APP_URL}/tarifs`;
    const rows: Array<[string, string]> = [
      ["Référence", o.reference],
      ["Statut", o.statusLabel],
      ["Type", o.needLabel],
    ];
    if (o.offerName) rows.push(["Formule", o.offerName]);
    rows.push(["Espace", o.spaceLabel]);
    if (o.preferredDate) rows.push(["Date", o.preferredDate]);
    if (o.timeSlot) rows.push(["Créneau", o.timeSlot]);
    if (o.durationLabel) rows.push(["Durée", o.durationLabel]);
    if (o.estimatedPrice) rows.push(["Total estimé", o.estimatedPrice]);
    if (o.assignedToName) rows.push(["Interlocuteur studio", o.assignedToName]);

    const rowsHtml = rows
      .map(
        ([k, v]) => `
        <tr>
          <td style="padding: 8px 12px; font-size: 13px; color: #A1A1AA; border-bottom: 1px solid #27272A; width: 38%;">${esc(k)}</td>
          <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #FFFFFF; border-bottom: 1px solid #27272A;">${esc(v)}</td>
        </tr>`
      )
      .join("");

    const sessionsHtml =
      o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Jours de tournage planifiés</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.scheduledSessionsSummary.map((s) => `<li>${esc(s)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const title = `Réservation ${o.statusLabel} — ${o.reference}`;

    const contentHtml = `
      <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        Bonjour <strong>${esc(o.contactName)}</strong>,
      </p>
      <div style="text-align: center; margin: 16px 0 20px 0;">
        <span style="display: inline-block; padding: 8px 18px; border-radius: 999px; background-color: #1C1C1F; border: 1px solid ${esc(o.statusColor)}; color: ${esc(o.statusColor)}; font-size: 13px; font-weight: 700; letter-spacing: 0.5px;">
          Statut : ${esc(o.statusLabel)}
        </span>
      </div>
      ${
        o.teamMessage
          ? `<div style="background-color: #18181B; border-left: 3px solid ${esc(o.statusColor)}; border-radius: 8px; padding: 14px 16px; margin: 0 0 18px 0;">
               <p style="margin: 0 0 6px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Message de l'équipe Bamako Podcast</p>
               <p style="margin: 0; font-size: 14px; line-height: 1.6; color: #F4F4F5; white-space: pre-line;">${esc(o.teamMessage)}</p>
             </div>`
          : ""
      }
      <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 12px 0;">
        ${rowsHtml}
      </table>
      ${sessionsHtml}
      <p style="margin: 16px 0 0 0; font-size: 13px; line-height: 1.6; color: #A1A1AA;">
        Pour toute question ou ajustement, vous pouvez répondre à cet email ou consulter vos réservations depuis votre espace Bamako Podcast.
      </p>
    `;

    const paragraphs = [
      `Bonjour ${o.contactName},`,
      `Le statut de votre demande studio (${o.reference}) est désormais : ${o.statusLabel}.`,
      ...(o.teamMessage ? ["", `Message de l'équipe : ${o.teamMessage}`, ""] : []),
      ...rows.map(([k, v]) => `${k} : ${v}`),
      ...(o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? ["", "Jours de tournage planifiés :", ...o.scheduledSessionsSummary.map((s) => `- ${s}`)]
        : []),
    ];

    const htmlContent = emailShell({
      preheader: `Statut ${o.statusLabel} pour votre demande ${o.reference}`,
      badge: "MISE À JOUR STUDIO",
      title,
      contentHtml,
      cta: { label: "Voir mes réservations", url: trackingUrl },
      footerNote: "Mise à jour envoyée par l'équipe Bamako Podcast Studio.",
    });

    return {
      to,
      subject: `Studio Bamako Podcast — Demande ${o.statusLabel} (${o.reference})`,
      html: htmlContent,
      text: text(title, paragraphs, trackingUrl),
    };
  },

  studioBookingModified(
    to: string,
    o: {
      audience: "CLIENT" | "TEAM" | "ASSIGNEE";
      modifiedBy: "CLIENT" | "ADMIN";
      actorLabel?: string | null;
      reference: string;
      contactName: string;
      clientEmail?: string | null;
      clientPhone?: string | null;
      podcastName?: string | null;
      company?: string | null;
      status: string;
      statusLabel: string;
      statusColor: string;
      needLabel: string;
      offerName?: string | null;
      spaceLabel: string;
      preferredDate?: string | null;
      timeSlot?: string | null;
      durationLabel?: string | null;
      scheduledSessionsSummary?: string[];
      estimatedPrice?: string | null;
      assignedToName?: string | null;
      changes: string[];
      reason?: string | null;
      teamMessage?: string | null;
      adminNotes?: string | null;
    }
  ): Mail {
    const isClientAudience = o.audience === "CLIENT";
    const actionUrl = isClientAudience ? `${APP_URL}/tarifs` : `${APP_URL}/admin/studio`;
    const ctaLabel = isClientAudience ? "Voir ma réservation" : "Ouvrir le backoffice Studio";

    const originText =
      o.modifiedBy === "CLIENT"
        ? `Modification effectuée par le client (${o.actorLabel || o.contactName})`
        : `Modification effectuée par l'équipe studio${o.actorLabel ? ` (${o.actorLabel})` : ""}`;

    const greeting =
      o.audience === "CLIENT"
        ? `Bonjour ${o.contactName},`
        : o.audience === "ASSIGNEE" && o.assignedToName
          ? `Bonjour ${o.assignedToName},`
          : "Bonjour l'équipe Studio,";

    const intro =
      o.audience === "CLIENT"
        ? o.modifiedBy === "CLIENT"
          ? "Votre demande de modification de créneau a bien été enregistrée. Notre équipe va reconfirmer votre nouveau planning."
          : "Votre réservation studio a été mise à jour par notre équipe. Voici le récapitulatif des modifications :"
        : o.audience === "ASSIGNEE"
          ? `Une réservation qui vous est assignée (${o.reference}) vient d'être modifiée.`
          : `La réservation studio ${o.reference} (${o.contactName}) vient d'être modifiée.`;

    const rows: Array<[string, string]> = [
      ["Référence", o.reference],
      ["Statut actuel", o.statusLabel],
      ["Origine", originText],
      ["Type", o.needLabel],
    ];
    if (o.offerName) rows.push(["Formule / Pack", o.offerName]);
    rows.push(["Espace", o.spaceLabel]);
    if (o.preferredDate) rows.push(["Date principale", o.preferredDate]);
    if (o.timeSlot) rows.push(["Créneau", o.timeSlot]);
    if (o.durationLabel) rows.push(["Durée", o.durationLabel]);
    if (o.estimatedPrice) rows.push(["Total estimé", o.estimatedPrice]);
    if (o.assignedToName) rows.push(["Interlocuteur assigné", o.assignedToName]);

    const renderTable = (tableRows: Array<[string, string]>) =>
      tableRows
        .map(
          ([k, v]) => `
          <tr>
            <td style="padding: 8px 12px; font-size: 13px; color: #A1A1AA; border-bottom: 1px solid #27272A; width: 38%;">${esc(k)}</td>
            <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #FFFFFF; border-bottom: 1px solid #27272A;">${esc(v)}</td>
          </tr>`
        )
        .join("");

    const changesHtml =
      o.changes.length > 0
        ? `<div style="background-color: #18181B; border-left: 3px solid #FFBF00; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Ce qui a changé</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.changes.map((c) => `<li>${esc(c)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const sessionsHtml =
      o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Séances de tournage planifiées</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.scheduledSessionsSummary.map((s) => `<li>${esc(s)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const clientInfoRows: Array<[string, string]> = [];
    if (!isClientAudience) {
      clientInfoRows.push(["Client", o.contactName]);
      if (o.clientEmail) clientInfoRows.push(["Email", o.clientEmail]);
      if (o.clientPhone) clientInfoRows.push(["Téléphone", o.clientPhone]);
      if (o.podcastName) clientInfoRows.push(["Podcast", o.podcastName]);
      if (o.company) clientInfoRows.push(["Organisation", o.company]);
    }

    const clientInfoHtml =
      clientInfoRows.length > 0
        ? `<p style="margin: 18px 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase; letter-spacing: 1px;">
             Coordonnées client
           </p>
           <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 0 0 14px 0;">
             ${renderTable(clientInfoRows)}
           </table>`
        : "";

    const reasonHtml = o.reason
      ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
           <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #A1A1AA; text-transform: uppercase;">Motif précisé par le client</p>
           <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #F4F4F5; white-space: pre-line;">${esc(o.reason)}</p>
         </div>`
      : "";

    const teamMessageHtml = o.teamMessage
      ? `<div style="background-color: #18181B; border-left: 3px solid ${esc(o.statusColor)}; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
           <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Message de l'équipe Studio</p>
           <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #F4F4F5; white-space: pre-line;">${esc(o.teamMessage)}</p>
         </div>`
      : "";

    const adminNotesHtml =
      !isClientAudience && o.adminNotes
        ? `<div style="background-color: #18181B; border: 1px solid #3F3F46; border-radius: 8px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 700; color: #A1A1AA; text-transform: uppercase;">Notes internes studio</p>
             <p style="margin: 0; font-size: 13px; line-height: 1.5; color: #D4D4D8; white-space: pre-line;">${esc(o.adminNotes)}</p>
           </div>`
        : "";

    const title =
      o.modifiedBy === "CLIENT"
        ? `Créneau modifié — ${o.reference}`
        : `Réservation mise à jour — ${o.reference}`;

    const contentHtml = `
      <p style="margin: 0 0 12px 0; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 16px 0; font-size: 14px; line-height: 1.6; color: #D4D4D8;">
        ${esc(intro)}
      </p>
      <div style="text-align: center; margin: 12px 0 18px 0;">
        <span style="display: inline-block; padding: 7px 16px; border-radius: 999px; background-color: #1C1C1F; border: 1px solid ${esc(o.statusColor)}; color: ${esc(o.statusColor)}; font-size: 13px; font-weight: 700;">
          Statut : ${esc(o.statusLabel)}
        </span>
      </div>
      ${changesHtml}
      ${reasonHtml}
      ${teamMessageHtml}
      <table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 12px 0;">
        ${renderTable(rows)}
      </table>
      ${sessionsHtml}
      ${clientInfoHtml}
      ${adminNotesHtml}
      ${
        isClientAudience
          ? `<p style="margin: 16px 0 0 0; font-size: 12px; line-height: 1.6; color: #A1A1AA;">
               Rappel : toute modification en ligne reste possible jusqu'à 72h ouvrées (lundi à vendredi, hors week-end) avant le début de la séance. Toute annulation à moins de 48h ouvrées est décomptée.
             </p>`
          : ""
      }
    `;

    const paragraphs = [
      greeting,
      intro,
      ...(o.changes.length > 0 ? ["", "Ce qui a changé :", ...o.changes.map((c) => `- ${c}`)] : []),
      ...(o.reason ? ["", `Motif client : ${o.reason}`] : []),
      ...(o.teamMessage ? ["", `Message de l'équipe : ${o.teamMessage}`] : []),
      "",
      ...rows.map(([k, v]) => `${k} : ${v}`),
      ...(o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? ["", "Séances de tournage planifiées :", ...o.scheduledSessionsSummary.map((s) => `- ${s}`)]
        : []),
      ...(clientInfoRows.length > 0
        ? ["", "Coordonnées client :", ...clientInfoRows.map(([k, v]) => `${k} : ${v}`)]
        : []),
      ...(!isClientAudience && o.adminNotes ? ["", `Notes internes : ${o.adminNotes}`] : []),
    ];

    const badge =
      o.audience === "CLIENT"
        ? "MISE À JOUR STUDIO"
        : o.audience === "ASSIGNEE"
          ? "SESSION ASSIGNÉE"
          : "ÉQUIPE STUDIO";

    const subjectPrefix = isClientAudience ? "Studio Bamako Podcast" : "[Studio]";
    const subject =
      o.modifiedBy === "CLIENT"
        ? `${subjectPrefix} — Modification de créneau (${o.reference})`
        : `${subjectPrefix} — Réservation ${o.statusLabel} (${o.reference})`;

    const htmlContent = emailShell({
      preheader: `${title} — ${o.changes[0] || o.statusLabel}`,
      badge,
      title,
      contentHtml,
      cta: { label: ctaLabel, url: actionUrl },
      footerNote: isClientAudience
        ? "Notification automatique envoyée à chaque modification de votre réservation Bamako Podcast Studio."
        : "Notification interne automatique envoyée à toutes les parties concernées — Bamako Podcast Studio.",
    });

    return {
      to,
      subject,
      html: htmlContent,
      text: text(title, paragraphs, actionUrl),
    };
  },

  studioDraftReminder(
    to: string,
    o: {
      contactName: string;
      offerName?: string | null;
      needLabel?: string | null;
      spaceLabel?: string | null;
      preferredDate?: string | null;
      timeSlot?: string | null;
      durationLabel?: string | null;
      itemsSummary?: string[];
      scheduledSessionsSummary?: string[];
      estimatedPrice?: string | null;
      resumeUrl?: string;
    }
  ): Mail {
    const resumeUrl = o.resumeUrl || `${APP_URL}/tarifs?resumeDraft=1`;
    const firstName = o.contactName?.trim().split(/\s+/)[0] || "Bonjour";
    const greeting = o.contactName?.trim() ? `Bonjour ${firstName},` : "Bonjour,";

    const rows: Array<[string, string]> = [];
    if (o.offerName) rows.push(["Formule / Pack", o.offerName]);
    else if (o.needLabel) rows.push(["Besoin", o.needLabel]);
    if (o.spaceLabel) rows.push(["Espace", o.spaceLabel]);
    if (o.preferredDate) rows.push(["Date souhaitée", o.preferredDate]);
    if (o.timeSlot) rows.push(["Créneau", o.timeSlot]);
    if (o.durationLabel) rows.push(["Durée", o.durationLabel]);
    if (o.estimatedPrice) rows.push(["Total estimé", o.estimatedPrice]);

    const rowsHtml =
      rows.length > 0
        ? `<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0" style="background-color: #1C1C1F; border: 1px solid #27272A; border-radius: 12px; overflow: hidden; margin: 16px 0;">
            ${rows
              .map(
                ([k, v]) => `
                <tr>
                  <td style="padding: 8px 12px; font-size: 13px; color: #A1A1AA; border-bottom: 1px solid #27272A; width: 38%;">${esc(k)}</td>
                  <td style="padding: 8px 12px; font-size: 13px; font-weight: 600; color: #FFFFFF; border-bottom: 1px solid #27272A;">${esc(v)}</td>
                </tr>`
              )
              .join("")}
          </table>`
        : "";

    const itemsHtml =
      o.itemsSummary && o.itemsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Votre sélection enregistrée</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.itemsSummary.map((item) => `<li>${esc(item)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const sessionsHtml =
      o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? `<div style="background-color: #18181B; border: 1px solid #27272A; border-radius: 10px; padding: 12px 14px; margin: 14px 0;">
             <p style="margin: 0 0 8px 0; font-size: 12px; font-weight: 700; color: #FFBF00; text-transform: uppercase;">Dates présélectionnées</p>
             <ul style="margin: 0; padding-left: 18px; color: #F4F4F5; font-size: 13px; line-height: 1.6;">
               ${o.scheduledSessionsSummary.map((s) => `<li>${esc(s)}</li>`).join("")}
             </ul>
           </div>`
        : "";

    const title = "Votre réservation Studio vous attend";

    const contentHtml = `
      <p style="margin: 0 0 14px 0; font-size: 15px; line-height: 1.65; color: #D4D4D8;">
        ${esc(greeting)}
      </p>
      <p style="margin: 0 0 14px 0; font-size: 14px; line-height: 1.65; color: #D4D4D8;">
        Vous avez commencé une réservation au Studio Bamako Podcast. Votre panier a bien été sauvegardé afin que vous puissiez reprendre exactement là où vous vous êtes arrêté(e).
      </p>
      ${rowsHtml}
      ${itemsHtml}
      ${sessionsHtml}
      <p style="margin: 14px 0 0 0; font-size: 13px; line-height: 1.6; color: #A1A1AA;">
        Si vous avez une question ou souhaitez d'abord planifier une visite gratuite du studio (15 à 30 min), notre équipe reste à votre écoute.
      </p>
    `;

    const paragraphs = [
      greeting,
      "Vous avez commencé une réservation au Studio Bamako Podcast. Votre sélection a été sauvegardée pour vous permettre de reprendre facilement.",
      ...rows.map(([k, v]) => `${k} : ${v}`),
      ...(o.itemsSummary && o.itemsSummary.length > 0
        ? ["", "Votre sélection :", ...o.itemsSummary.map((item) => `- ${item}`)]
        : []),
      ...(o.scheduledSessionsSummary && o.scheduledSessionsSummary.length > 0
        ? ["", "Dates présélectionnées :", ...o.scheduledSessionsSummary.map((s) => `- ${s}`)]
        : []),
      "Reprendre ma réservation :",
    ];

    const htmlContent = emailShell({
      preheader: "Votre sélection Studio est sauvegardée — reprenez votre réservation en un clic",
      badge: "STUDIO BAMAKO PODCAST",
      title,
      contentHtml,
      cta: { label: "Reprendre ma réservation", url: resumeUrl },
      footerNote: "Rappel unique envoyé automatiquement pour votre panier studio non finalisé.",
    });

    return {
      to,
      subject: "Votre réservation Studio Bamako Podcast vous attend",
      html: htmlContent,
      text: text(title, paragraphs, resumeUrl),
    };
  },
};
