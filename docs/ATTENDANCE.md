# Attendance from chat

Staff mark attendance by posting in the office's attendance channel. Connect
records who and when, and the team's owners (HR) see and correct the register.

## What staff do

- Post any message in the attendance channel between 9:00 and 11:00 AM, or press
  **Mark attendance** above the messages. The first message counts; later ones
  change nothing. The mark appears under the message: `✓ Present · 9:42 AM`.
  Nothing is marked Late.
- A message in the check-out window records leaving:
  `✓ Check-out · 6:15 PM · 8 h 33 min`. Check-out is optional.
- A message outside the window doesn't count, and the person is told so
  privately.
- Editing or deleting the message doesn't change the attendance. Only HR can.
- Marking happens in the database, so it works from the website and from any
  version of the phone app. The bar and the ✓ marks in the phone app need a
  version built after this change.

## Coming late, leaving early, half day and leave

Press **Late, early or leave** above the messages, choose, and send. The message
marks the register when it is posted. Typing it by hand works too, in any version
of the app:

| Message | What happens |
| --- | --- |
| `Coming late on 29 Dec 2026. I will reach the office at 12:00 PM. Reason: Doctor visit` or `I will come to office at 12` | Marking attendance by that time (plus 15 minutes) is Present; after that check-in is closed |
| `Leaving early on 29 Dec 2026. I will leave the office at 5:00 PM.` or `I will leave early at 5` | Check-out opens 15 minutes before that time |
| `Half day on 29 Dec 2026, first half off.` or `second half off` | Register: Half day |
| `Leave on 29 Dec 2026.`, `Leave on 28 and 29 Dec 2026.` or `Leave on 28 to 31 Dec 2026.` | Register: Leave on each working day |

- Coming late and leaving early are counted together: **4 times a month, up to 2 hours
  each**. HR can change this, and the office hours (10:00 AM to 7:00 PM), in the rules.
- Without a date the message is for today. A time without AM or PM is taken as office
  time ("at 5" is 5 PM).
- A message that can't be counted (a fifth time, more than 2 hours, a day that is over)
  isn't marked. Only its sender is told why.
- The message itself is not a check-in: on arrival the person still marks attendance.
  Check-in opens an hour before the time they gave.
- The newest message counts if someone sends two for the same day. Until its time comes
  it can be cancelled in the same window; after that only HR can change it.
- A half day starts or ends at 2:00 PM. HR can change this in the rules.
- Leave and half days are marked without an approval step. HR can **Correct** the day.

The server's clock and India time decide, not the phone's clock.

## Setting it up

1. Apply `supabase/migrations/20261226000100_attendance.sql`. Until then nothing
   changes in Connect. For late, early, half day and leave messages also apply
   `supabase/migrations/20261229000100_attendance_notices.sql` and then
   `20261229000200_half_day_and_leave_days.sql`, `20261229000300_present_nine_to_eleven.sql` and
   `20261229000400_second_shift.sql`.
2. Create a team for the office (or use one), with the staff as members and HR
   as team owner. Add a channel, for example **Attendance**.
3. An administrator opens the channel's menu in the Teams list → **Attendance**,
   checks the rules and presses **Save rules**. After that HR can change the
   rules without an administrator.

| Rule | Filled in at first |
| --- | --- |
| Check-out | 5:30 PM to 8:00 PM, optional |
| Office hours | 10:00 AM to 7:00 PM |
| Half day changes at | 2:00 PM |
| Late or early | up to 2 hours, 4 times a month |
| Working days | Monday to Saturday |
| Holidays | none; add the year's list |

Check-in is 9:00 to 11:00 AM and isn't among the rules on the website. It is set in the
database (`checkin_from`, `present_until` and `late_until` in `attendance_settings`;
keep the last two the same, or a time between them is marked Late).

### The 12:00 PM to 8:00 PM shift

HR chooses the shift under each person's name in the **Register**; the person is told.
Everyone starts on the office hours. The rules are the same, with these times:

| | 10 to 7 | 12 to 8 |
| --- | --- | --- |
| Present | 9:00 to 11:00 AM | 11:00 AM to 1:00 PM |
| Coming late, up to | 12:00 PM | 2:00 PM |
| Leaving early, from | 5:00 PM | 6:00 PM |
| Half day changes at | 2:00 PM | 4:00 PM |
| Check-out | 5:30 to 8:00 PM | 6:30 to 9:00 PM |

The hours are `shift2_start` and `shift2_end` in `attendance_settings`; the other times
move with them (`attendance_for`).

A person has one record per day, even with attendance channels in two offices.

## What HR does

**Register** (in the bar of the channel, or the channel menu → Attendance):

- one day at a time, with how many of the staff are at work;
- the messages about coming late or leaving early, with how many are used this
  month and **Remove**, and leave on the days to come;
- **Correct** sets Present, Half day, Leave or Absent. A reason is required, the
  person is told and the change is written to the audit log;
- **Month in Excel** has one row per person and one column per day, and how often each person came late or left early.

Nobody is set to Absent automatically: a day without a message is "Not marked".

## Not included

- No location or office-network check: someone can mark from home.
- Records stay in Connect. They are not sent to Diwakar Suite.
