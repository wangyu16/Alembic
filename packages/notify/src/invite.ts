/** The invitation email (design §17, migration 0036 invitations). */
import { esc, type Email } from "./mailer";

export interface InviteInput {
  invitationId: string;
  to: string;
  inviterName: string;
  courseTitle: string;
  role: "co-author";
  /** The accept page, carrying the one-time token. */
  acceptUrl: string;
  expiresAt: Date;
}

export function buildInvitation(i: InviteInput): Email {
  const until = i.expiresAt.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  const subject = `${i.inviterName} invited you to work on “${i.courseTitle}”`;
  const lines = [
    `${i.inviterName} invited you to be a co-author of “${i.courseTitle}” on Alembic.`,
    "As a co-author you write the course's pages with them and mark pages completed; they publish the course website.",
    "",
    `Accept: ${i.acceptUrl}`,
    "",
    `You sign in with your GitHub account. The invitation works until ${until}.`,
    "If you weren't expecting this, you can ignore it.",
  ];
  const html = [
    `<p>${esc(i.inviterName)} invited you to be a co-author of “${esc(i.courseTitle)}” on Alembic.</p>`,
    `<p>As a co-author you write the course's pages with them and mark pages completed; they publish the course website.</p>`,
    `<p><a href="${esc(i.acceptUrl)}">Accept the invitation</a></p>`,
    `<p>You sign in with your GitHub account. The invitation works until ${esc(until)}.</p>`,
    `<p style="color:#666;font-size:12px">If you weren't expecting this, you can ignore it.</p>`,
  ];
  return { to: i.to, subject, text: lines.join("\n"), html: html.join("\n"), idempotencyKey: `invite:${i.invitationId}` };
}
