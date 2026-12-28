import { z } from "zod";

// The Content-Security-Policy forbids eval. Zod would otherwise probe for it
// (new Function) and every page would log a harmless CSP violation.
z.config({ jitless: true });

export const email = z.string().trim().toLowerCase().email("Enter a valid email address").max(254);

// Supabase enforces its own minimum too; this keeps the UX consistent.
export const newPassword = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(72, "Use at most 72 characters")
  .refine((v) => /[A-Za-z]/.test(v) && /[0-9]/.test(v), "Include at least one letter and one number");

export const displayName = z.string().trim().min(1, "Name is required").max(80, "Keep it under 80 characters");

export const appRole = z.enum(["owner", "admin", "manager", "employee"]);
export const employmentStatus = z.enum(["active", "suspended", "deactivated"]);

export const inviteSchema = z.object({
  email,
  displayName,
  role: appRole.default("employee"),
  title: z.string().trim().max(100).optional().nullable(),
  departmentId: z.string().uuid().optional().nullable(),
});
export type InviteInput = z.infer<typeof inviteSchema>;

export const updateUserSchema = z
  .object({
    status: employmentStatus.optional(),
    role: appRole.optional(),
    displayName: displayName.optional(),
    title: z.string().trim().max(100).nullable().optional(),
    departmentId: z.string().uuid().nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Nothing to update");
export type UpdateUserInput = z.infer<typeof updateUserSchema>;

export const callTokenSchema = z.object({
  conversationId: z.string().uuid(),
  media: z.enum(["audio", "video"]).default("video"),
});

export const callIdSchema = z.object({ callId: z.string().uuid() });

export const callInviteSchema = z.object({
  callId: z.string().uuid(),
  userIds: z.array(z.string().uuid()).min(1).max(20),
});

/** A call participant: an employee id, or a meeting guest ("guest:<lobby id>"). */
const PARTICIPANT_ID = /^(guest:)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const callModerateSchema = z.discriminatedUnion("action", [
  z.object({ callId: z.string().uuid(), action: z.literal("mute"), userId: z.string().regex(PARTICIPANT_ID) }),
  z.object({ callId: z.string().uuid(), action: z.literal("remove"), userId: z.string().regex(PARTICIPANT_ID) }),
  z.object({ callId: z.string().uuid(), action: z.literal("mute_all") }),
  z.object({ callId: z.string().uuid(), action: z.literal("stop_share"), userId: z.string().regex(PARTICIPANT_ID) }),
]);

export const convertSchema = z.object({ attachmentId: z.string().uuid() });

export const guestJoinSchema = z.object({
  code: z.string().transform((v) => v.replace(/\D/g, "")).pipe(z.string().length(10)),
  passcode: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9]{6}$/, "Passcode is 6 letters or numbers")),
  name: z.string().trim().min(1, "Enter your name").max(60),
});

export const guestRequestSchema = z.object({ requestId: z.string().uuid(), secret: z.string().min(20).max(100) });

export const teamSchema = z.object({
  name: z.string().trim().min(1, "Team name is required").max(80),
  description: z.string().trim().max(500).optional(),
  visibility: z.enum(["public", "private"]),
});

export const channelSchema = z.object({
  name: z.string().trim().min(1, "Channel name is required").max(50),
  description: z.string().trim().max(300).optional(),
  visibility: z.enum(["standard", "private"]),
});

export const domainList = z
  .string()
  .transform((v) =>
    v
      .split(/[\s,]+/)
      .map((d) => d.trim().toLowerCase().replace(/^@/, ""))
      .filter(Boolean),
  )
  .pipe(z.array(z.string().regex(/^[a-z0-9-]+(\.[a-z0-9-]+)+$/, "Enter domains like diwakarsolar.com")).max(20));

/**
 * Only allow same-site relative redirects after sign-in.
 * Browsers silently drop tabs/newlines from URLs, so "/\t/evil.com" would
 * become "//evil.com" (another site). Reject control characters and
 * backslashes outright, then resolve the path and require it to stay on
 * this origin.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || /[\u0000-\u001F\u007F\\]/.test(next) || !next.startsWith("/") || next.startsWith("//")) return fallback;
  try {
    const base = "https://same-origin.invalid";
    const url = new URL(next, base);
    // "/..//evil.com" normalizes to "//evil.com", which a browser treats as another site.
    if (url.origin !== base || url.pathname.startsWith("//")) return fallback;
    return url.pathname + url.search + url.hash;
  } catch {
    return fallback;
  }
}

/** A table card posted by another app through an incoming webhook (e.g. the daily Team Performance). */
const cell = z.union([z.string().max(1000), z.number(), z.null()]).transform((v) => (v === null ? "" : String(v)));
export const tableCardSchema = z.object({
  type: z.literal("table"),
  title: z.string().trim().min(1).max(200),
  subtitle: z.string().trim().max(200).optional(),
  summary: z.array(z.object({ label: z.string().trim().min(1).max(40), value: z.string().trim().max(80) })).max(8).optional(),
  columns: z.array(z.object({ header: z.string().trim().min(1).max(60), align: z.enum(["left", "right", "center"]).optional(), bold: z.boolean().optional() })).min(1).max(24),
  rows: z.array(z.array(cell).max(24)).max(1000),
  /** Cell values to colour, e.g. {"Good": "good", "Average": "warn", "Critical": "bad"}. */
  tones: z.record(z.string().max(60), z.enum(["good", "warn", "bad"])).optional(),
  /** "report": coloured rows under a dark header, every row shown (the all-sites daily report). */
  style: z.literal("report").optional(),
  /** One per row, for the whole row's colour; "total" is a totals row. */
  rowTones: z.array(z.enum(["good", "warn", "bad", "total"]).nullable()).max(1000).optional(),
  /** Rows grouped by how they did, listed above the table (the all-sites daily report). */
  bands: z
    .array(
      z.object({
        tone: z.enum(["good", "warn", "bad"]),
        label: z.string().max(20),
        title: z.string().max(60),
        range: z.string().max(40),
        items: z.array(z.object({ name: z.string().max(80), value: z.string().max(20) })).max(50),
      }),
    )
    .max(3)
    .optional(),
  /** Cells to check, as [row, column] from 0: shown in orange. */
  flags: z.array(z.tuple([z.number().int().min(0), z.number().int().min(0)])).max(500).optional(),
  footer: z.string().trim().max(300).optional(),
  link: z.object({ label: z.string().trim().min(1).max(40), url: z.string().url().max(500).refine((u) => u.startsWith("https://"), "must start with https://") }).optional(),
});
export type TableCard = z.infer<typeof tableCardSchema>;
export const webhookPostSchema = z
  .object({
    text: z.string().trim().max(4000).optional(),
    card: tableCardSchema.optional(),
    /** Same key again from the same webhook: the earlier card is updated instead of posting again. */
    key: z.string().regex(/^[A-Za-z0-9._:-]{1,120}$/, "use up to 120 letters, digits and . _ : -").optional(),
  })
  .refine((v) => !!v.text || !!v.card, "Send text or a card.")
  .refine((v) => !v.key || !!v.card, "A key is only used with a card.");
