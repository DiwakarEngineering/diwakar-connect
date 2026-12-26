/** Why something is reported. The same words as in the phone app (mobile/src/lib/safety.ts). */
export const REPORT_REASONS = {
  harassment: "Bullying or harassment",
  inappropriate: "Sexual, violent or hateful content",
  spam: "Spam or scam",
  other: "Something else",
} as const;
export type ReportReason = keyof typeof REPORT_REASONS;
