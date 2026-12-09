import type { Metadata } from "next";
import Link from "next/link";
import { Bullets, ContactLine, LegalPage, LegalSection, supportEmail } from "@/components/legal/legal-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Delete your account · Diwakar Connect",
  description: "How to ask for your Diwakar Connect account and its data to be deleted.",
};

export default function DeleteAccountPage() {
  return (
    <LegalPage
      title="Delete your Diwakar Connect account"
      intro={
        <p>
          Diwakar Connect accounts are created by Diwakar Solar for its staff and invited partners. You can ask for your account
          and its personal data to be deleted at any time, from the app or from this page.
        </p>
      }
    >
      <LegalSection id="how" title="How to ask">
        <ol className="list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-brand-600">
          {supportEmail() ? (
            <li>
              <ContactLine capital subject="Delete my Diwakar Connect account" /> from the email address you use to sign in, with
              the subject &quot;Delete my Diwakar Connect account&quot;. You can also ask a Diwakar Connect administrator in the app.
            </li>
          ) : (
            <li>
              Ask your HR team or a Diwakar Connect administrator, in the app or by email from the address you use to sign in, to
              delete your account.
            </li>
          )}
          <li>We may reply to confirm it is really you.</li>
          <li>Your account is deleted within 30 days and we let you know when it is done.</li>
        </ol>
      </LegalSection>

      <LegalSection id="deleted" title="What is deleted">
        <Bullets
          items={[
            "Your sign-in and password, so the account can no longer be used.",
            "Your profile photo, phone number, job title, work location, availability and status message.",
            "Your place in the people directory and in new-chat and @mention suggestions.",
          ]}
        />
      </LegalSection>

      <LegalSection id="kept" title="What is kept, and why">
        <Bullets
          items={[
            "Messages and files you shared in work chats and channels stay visible to the people in those conversations, because they are company records. Delete any of your own messages you don't want kept before you ask.",
            "Call and meeting history (who took part, time and duration) is kept as part of company records.",
            "Audit log entries are kept for security and legal reasons for as long as the company is required to keep them.",
          ]}
        />
      </LegalSection>

      <LegalSection id="more" title="More information">
        <p>
          Read the{" "}
          <Link href="/privacy" className="font-medium text-brand-700 underline underline-offset-2">
            privacy policy
          </Link>{" "}
          for everything the app collects and how it is used.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
