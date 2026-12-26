import type { Metadata } from "next";
import Link from "next/link";
import { Bullets, ContactLine, LegalPage, LegalSection } from "@/components/legal/legal-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Privacy policy · Diwakar Connect",
  description: "How Diwakar Connect, the internal communication app of Diwakar Solar, handles personal data.",
};

export default function PrivacyPage() {
  return (
    <LegalPage
      title="Privacy policy"
      intro={
        <p>
          Diwakar Connect is the internal messaging and calling app of Diwakar Solar, available on the web and as an Android and
          iPhone app. This policy explains what personal data the app handles, why, who can see it and the choices you have.
          Diwakar Solar decides how this data is used and is responsible for it.
        </p>
      }
    >
      <LegalSection id="who" title="Who can use Diwakar Connect">
        <p>
          The app is for Diwakar Solar employees and people the company invites to work with it. There is no public sign-up:
          administrators create every account by invitation. The app is not intended for anyone under 18.
        </p>
      </LegalSection>

      <LegalSection id="collect" title="What data we collect">
        <Bullets
          items={[
            <>
              <strong>Account and profile:</strong> your name, work email address, and, if added, phone number, job title,
              department, work location, profile photo, availability (for example Available or Busy) and status message. Your
              role in the app (for example member or administrator) is also stored.
            </>,
            <>
              <strong>What you share:</strong> messages, replies, reactions, polls and votes, and the files, photos, videos and
              voice messages you send in chats and team channels, plus meetings you schedule.
            </>,
            <>
              <strong>Attendance:</strong> if your office marks attendance in Connect, the time of your check-in and check-out
              message, your status for the day (present, late, leave or absent) and any correction by HR.
            </>,
            <>
              <strong>Reports and blocks:</strong> messages or people you report, with the reason and a copy of the message, and
              the people you block.
            </>,
            <>
              <strong>Calls and meetings:</strong> who took part, when a call started and ended, and how long it lasted.
              Audio, video and screen sharing are sent live between participants and are <strong>not recorded or stored</strong>.
            </>,
            <>
              <strong>Use and security:</strong> sign-in sessions, when you were last active, read status of messages and
              notifications, and a record of administrative and moderation actions (audit log). Our hosting providers keep
              short-lived technical logs, such as IP address and browser or device type, to keep the service secure.
            </>,
          ]}
        />
        <p>
          The app does <strong>not</strong> collect your location, contacts, call logs, SMS or advertising ID, and it does not
          track you across other apps or websites.
        </p>
      </LegalSection>

      <LegalSection id="permissions" title="Phone permissions">
        <Bullets
          items={[
            <>
              <strong>Camera:</strong> for video calls and to take photos you choose to send.
            </>,
            <>
              <strong>Microphone:</strong> for calls and voice messages.
            </>,
            <>
              <strong>Photos and files:</strong> only the items you pick to send.
            </>,
            <>
              <strong>Bluetooth and audio settings:</strong> to use headsets and switch the speaker during calls.
            </>,
          ]}
        />
        <p>You can turn these off at any time in your phone&apos;s settings; the related features then stop working.</p>
      </LegalSection>

      <LegalSection id="use" title="How we use the data">
        <Bullets
          items={[
            "To run messaging, calls, meetings, approvals and notifications.",
            "To show your profile and availability to colleagues so they can reach you.",
            "To keep the attendance register, where the company uses it.",
            "To review reported messages and people.",
            "To post work reports from Diwakar Suite, the company's operations system, into the right channels.",
            "To keep accounts secure, prevent misuse and investigate problems.",
            "To meet the company's legal and record-keeping obligations.",
          ]}
        />
        <p>
          We do not sell personal data, show advertising, or use your data for profiling or marketing.
        </p>
      </LegalSection>

      <LegalSection id="share" title="Who can see it">
        <p>
          Messages and files are visible only to the members of the chat or channel they were shared in. Your profile is visible
          to other signed-in members. Your attendance is visible to the members of the attendance channel you mark it in, and the
          register to HR and administrators. Reports are visible only to administrators. Authorised administrators can manage accounts, moderate content and review the audit log
          when needed for security or company policy.
        </p>
        <p>We use these service providers, who process data only on our behalf:</p>
        <Bullets
          items={[
            <>
              <strong>Supabase</strong> - database, file storage and sign-in.
            </>,
            <>
              <strong>Cloudflare</strong> - website hosting and network security.
            </>,
            <>
              <strong>LiveKit</strong> - routing live audio and video for calls and meetings.
            </>,
          ]}
        />
        <p>
          These providers may store or process data outside India. We may also disclose data where the law requires it.
        </p>
      </LegalSection>

      <LegalSection id="security" title="How we protect it">
        <p>
          All data is encrypted in transit (HTTPS/TLS) and stored with encryption at rest by our providers. Access is limited by
          role, every conversation is restricted to its members at the database level, and administrative actions are logged.
        </p>
      </LegalSection>

      <LegalSection id="retention" title="How long we keep it">
        <p>
          Your account and profile are kept while you work with Diwakar Solar. Messages and files are company records and are
          kept while they are needed for business or legal reasons. When you delete one of your messages, its content is removed
          for everyone. Technical logs are kept for a short period, usually less than 30 days.
        </p>
      </LegalSection>

      <LegalSection id="rights" title="Your choices and rights">
        <Bullets
          items={[
            "You can see and change your profile, photo, availability and password in Settings at any time.",
            "You can delete messages you have sent.",
            "You can report a message or a person, and block someone from messaging or calling you one to one.",
            <>
              You can ask for a copy of your data, a correction, or deletion of your account. See{" "}
              <Link href="/delete-account" className="font-medium text-brand-700 underline underline-offset-2">
                how to delete your account
              </Link>
              .
            </>,
          ]}
        />
        <p>
          These rights include those under India&apos;s Digital Personal Data Protection Act, 2023. For any privacy question or
          complaint, <ContactLine subject="Diwakar Connect privacy" />. We reply within 30 days.
        </p>
      </LegalSection>

      <LegalSection id="changes" title="Changes to this policy">
        <p>
          If we change this policy we will update the date at the top of this page and, for significant changes, let members know
          in the app.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
