# Attendance from chat

Staff mark attendance by posting in the office's attendance channel. Connect
records who and when, and the team's owners (HR) see and correct the register.

## What staff do

- Post any message in the attendance channel, or press **Mark attendance** above the
  messages. The first message of a working day marks Present, **at any time**; later ones
  change nothing. The mark appears under the message: `✓ Present · 9:42 AM`.
- There are no check-in times, nothing is marked Late, and leaving isn't recorded.
  The day changes at midnight.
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
| `Coming late on 29 Dec 2026. I will reach the office at 12:00 PM. Reason: Doctor visit` or `I will come to office at 12` | It counts as one of the four; the next message marks Present |
| `Leaving early on 29 Dec 2026. I will leave the office at 5:00 PM.` or `I will leave early at 5` | It counts as one of the four |
| `Half day on 29 Dec 2026, first half off.` or `second half off` | Register: Half day |
| `Leave on 29 Dec 2026.`, `Leave on 28 and 29 Dec 2026.` or `Leave on 28 to 31 Dec 2026.` | Register: Leave on each working day |

- Coming late and leaving early are counted together: **4 times a month, up to 2 hours
  each**. HR can change this, and the office hours (10:00 AM to 7:00 PM), in the rules.
- Without a date the message is for today. A time without AM or PM is taken as office
  time ("at 5" is 5 PM).
- On a late shift day the two hours count from that shift's hours.
- A message that can't be counted (a fifth time, more than 2 hours, a day that is over)
  isn't marked. Only its sender is told why.
- The message itself is not a check-in: on arrival the person still marks attendance.
- The newest message counts if someone sends two for the same day. Until its time comes
  it can be cancelled in the same window; after that only HR can change it.
- A half day starts or ends at 2:00 PM. HR can change this in the rules.
- Leave and half days are marked without an approval step. HR can **Correct** the day.

The server's clock and India time decide, not the phone's clock.

## Setting it up

1. Apply `supabase/migrations/20261226000100_attendance.sql`. Until then nothing
   changes in Connect. For late, early, half day and leave messages also apply
   `supabase/migrations/20261229000100_attendance_notices.sql` and then
   `20261229000200_half_day_and_leave_days.sql`, `20261229000300_present_nine_to_eleven.sql`,
   `20261229000400_second_shift.sql` and `20270102000100_attendance_any_time_and_rota.sql`.
2. Create a team for the office (or use one), with the staff as members and HR
   as team owner. Add a channel, for example **Attendance**.
3. An administrator opens the channel's menu in the Teams list → **Attendance**,
   checks the rules and presses **Save rules**. After that HR can change the
   rules without an administrator.

| Rule | Filled in at first |
| --- | --- |
| Office hours | 10:00 AM to 7:00 PM |
| Half day changes at | 2:00 PM |
| Late or early | up to 2 hours, 4 times a month |
| Working days | Monday to Saturday |
| Holidays | none; add the year's list |

### The late hours shift, by rota

Attendance → **Late shift** has the shift's hours and, for each weekday, who is on it. HR
adds and removes people and presses **Save late shift**; everyone whose days changed is
told. On the other days, and for everyone else, the office hours count.

| | 10:00 AM to 7:00 PM | 11:30 AM to 8:30 PM |
| --- | --- | --- |
| Coming late, up to | 12:00 PM | 1:30 PM |
| Leaving early, from | 5:00 PM | 6:30 PM |
| Half day changes at | 2:00 PM | 3:30 PM |

The register shows the late shift by the rota as it is now, also for days that are over.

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
