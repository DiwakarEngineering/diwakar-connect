# Publishing Diwakar Connect on Google Play (Android)

The Android app is the native app in `mobile/` (Expo / React Native), package
`com.diwakarsolar.connect`. Website changes reach the phone app only where they
run on the server; anything on the phone's screens needs a new build.

## 1. Build

```bash
cd mobile
ANDROID_HOME=/path/to/android-sdk JAVA_HOME=/path/to/jdk-17 \
ANDROID_KEYSTORE=/path/to/signing.keystore ANDROID_KEY_ALIAS=diwakar-connect \
ANDROID_KEYSTORE_PASSWORD=... ANDROID_KEY_PASSWORD=... \
npm run build:android
```

It takes about 10 minutes and writes to `mobile/dist-android/`:

- `diwakar-connect-<version>.aab`: upload this to Google Play.
- `diwakar-connect-<version>.apk`: install this directly on a phone to test.

Before every new upload raise `version` and `android.versionCode` in
`mobile/app.json`. Google refuses a version code it has seen before. After
removing a permission or plugin, delete the generated `mobile/android/` folder
first, or the old setting stays in the app.

**The upload key.** Its SHA-256 fingerprint is
`9D:2A:E1:DD:9F:24:AB:8D:C8:AB:4B:F4:E6:8F:01:15:DE:74:6B:2A:7E:B9:65:56:14:85:05:D3:CF:79:29:4E`.
Keep the keystore file and its passwords in a safe place outside this repository.
With Play App Signing on, a lost upload key can be reset in Play Console.

## 2. Create the app in Play Console

1. **Create app**: name *Diwakar Connect*, language English (India), type *App*, *Free*.
2. **Test and release → Testing → Internal testing → Create new release**. Accept
   Play App Signing, upload the `.aab`, and save. Add testers by email (up to 100)
   and send them the opt-in link.
3. Phones that have the app from a directly installed `.apk` must uninstall it first:
   Google signs the store version with a different key.

## 3. Link the app to the website

In Play Console open the **App signing** page and copy the SHA-256 of the *App signing key
certificate*. In Cloudflare (**Workers & Pages → diwakar-connect → Settings →
Variables and Secrets**) set these runtime variables and deploy:

| Name | Value |
| --- | --- |
| `ANDROID_PACKAGE_NAME` | `com.diwakarsolar.connect` |
| `ANDROID_SHA256_FINGERPRINTS` | the App signing key's SHA-256, a comma, then the upload key's SHA-256 above |
| `SUPPORT_EMAIL` | the address shown on the privacy and delete-account pages |

Check <https://connect.diwakarsolar.com/.well-known/assetlinks.json>: both
fingerprints must be listed. Meeting links then open in the app.

## 4. Store listing

| Field | Text |
| --- | --- |
| App name | Diwakar Connect |
| Short description | Chat, calls, meetings and daily work for the Diwakar Solar team. |
| Category | Business |
| Privacy policy | `https://connect.diwakarsolar.com/privacy` |

Full description:

```
Diwakar Connect is the internal communication app of Diwakar Solar. It keeps office and site teams in touch in one place.

What you can do:
• Chat one to one or in groups, with photos, videos, files and voice messages
• Post in team channels for sites, projects and departments
• Make audio and video calls, and share your screen
• Schedule and join meetings
• Mark attendance in the attendance channel, where your office uses it
• Fill in work forms and read daily reports in the right channel
• Send and answer approval requests
• Find colleagues in the staff directory

You need a Diwakar Solar account to use this app. Accounts are created by the company, and there is no public sign-up. If you work with us and need access, ask your HR or IT team.

The app has no ads.
```

Pictures: icon 512×512, feature graphic 1024×500, at least 2 phone screenshots
(4 or more at 1080×1920 are better). Use example data, never real staff or customer data.

## 5. App content answers

| Section | Answer |
| --- | --- |
| Ads | No |
| App access | Some or all functionality is restricted. Give a test account (see below) |
| Content rating | Category *Social or communication*. Users can interact and share content: **Yes**. Shares users' location with others: **No**. Violence, sexual content, gambling, drugs: **No** |
| Target audience | 18 and over |
| News, government, financial features, health | No |
| Advertising ID | Not used |

**Test account for Google's reviewers.** Create it in **Admin → Users** with a strong
password, as an ordinary member. Any member can see the staff directory (names,
titles, work contact details), so Google's reviewers can too. Put the account only in a
separate team with example messages, and deactivate it if you stop publishing. Text to give Google:

```
Company-only app. Sign in with the email and password above; there is no code or second step. To check reporting: hold a message and choose "Report message", or open a person's profile and choose Report or Block. To check calls: open a chat and tap the phone or camera icon.
```

**Data safety**

- Collects or shares required user data: **Yes**. Encrypted in transit: **Yes**.
- Account creation: accounts are created outside the app, by the company.
- Delete account URL: `https://connect.diwakarsolar.com/delete-account`
- Everything below is **collected**, **not shared**, and used for *App functionality*
  and, where marked, *Account management*.

| Data type | Required? |
| --- | --- |
| Name, email address, user IDs (also Account management) | Required |
| Phone number | Optional |
| Other personal info (job title, department, work location, attendance) | Optional |
| Photos, videos | Optional |
| Voice or sound recordings (voice messages) | Optional |
| Files and documents | Optional |
| Other in-app messages | Optional |
| App interactions (last active, read status, call history) | Required |

Not collected: location, contacts, SMS, call logs, advertising ID, payment or health data.
Live call audio, video and screen sharing is not stored.

**Foreground service: media projection**

```
Used only when a person taps "Share screen" during a call or meeting and accepts Android's own screen-share prompt. The service keeps the share running, with a visible notification, while they switch to the app they want to show. It stops when they tap "Stop sharing screen" or leave the call. Without it, sharing would stop as soon as they left Diwakar Connect.
```

Google also asks for a video link (YouTube *Unlisted* works). Record 20 to 30 seconds with
the test account: open a call, tap the share button, accept Android's prompt, switch to
another app, show the notification, come back, stop sharing. Show no real chats.

## 6. Release to everyone

- **Personal** Play Console accounts created after 13 November 2023 must first run a
  *closed* test with at least 12 testers who stay in for 14 days in a row, then apply
  for production. Internal testing does not count.
- **Organization** accounts can go to **Production** once the sections above are complete.
- Country: India only is enough.
- For staff only, with no public store page: **managed Google Play** can publish the
  app privately to the company's own Google Workspace.

## 7. Google's rules this app follows

- Chat apps need reporting and blocking inside the app, also when only a company uses
  them: *Report message*, *Report* and *Block* (administrators review at **Admin → Reports**).
  Look at the reports regularly.
- Target Android version: API 36 (needed since 31 August 2026).
