---
name: antsle-backup-cleanup
description: Clean up old antlet backups using a retention policy - keep dailies for N days (default 7), plus the nearest backup to the 2-week and 1-month marks. Takes an optional antlet name, or runs against all antlets. Invoke with /antsle-backup-cleanup [antlet] [days].
---

# Antlet Backup Cleanup

Remove old antlet backups using a tiered retention policy.

## Retention policy

For each antlet, keep:

1. **Daily window**: all backups from the last N days (default 7).
2. **2-week milestone**: the single backup whose date is closest to 14 days ago, if any exist outside the daily window.
3. **1-month milestone**: the single backup whose date is closest to 30 days ago, if any exist outside the daily window and are not already the 2-week pick.

Everything else is a candidate for removal. The milestones keep one older backup near each target age, so there is always a recent restore point, a ~2 week fallback, and a ~1 month fallback when history allows.

## Parameters

Parse the invocation arguments as: `/antsle-backup-cleanup [antletName] [days] [full]`

- **antletName** (optional): a single antlet to clean up. Omit to clean up all antlets.
- **days** (optional): number of days for the daily retention window. Default **7**. The 2-week and 1-month milestones are always 14 and 30 days regardless of this value.
- **full** (optional): the literal word `full`. Skips milestone retention and removes everything outside the daily window.

Positional and order-flexible. A bare number is days; `full` is the mode flag; anything else is an antlet name. Examples:
- `/antsle-backup-cleanup` - all antlets, 7-day window, keep milestones
- `/antsle-backup-cleanup phabricator` - phabricator only, 7-day window, keep milestones
- `/antsle-backup-cleanup 14` - all antlets, 14-day window, keep milestones
- `/antsle-backup-cleanup phabricator 14` - phabricator, 14-day window, keep milestones
- `/antsle-backup-cleanup full` - all antlets, 7-day window, no milestones
- `/antsle-backup-cleanup phabricator full` - phabricator, 7-day window, no milestones
- `/antsle-backup-cleanup phabricator 14 full` - phabricator, 14-day window, no milestones

## Procedure

1. Call `antsle_list_backups` to fetch all backups (the tool includes cloud backups automatically).

2. Group backups by `antlet-name`. If an antlet name was given, keep only that group. If none match, say so and stop.

3. For each antlet, sort its backups by `created` (epoch milliseconds) and apply the retention policy:

   a. **Daily window**: compute the cutoff (now minus N days). Every backup at or after the cutoff is kept.

   b. **Milestone picks** (skip this step when `full` is set): from the backups *outside* the daily window, find:
      - The backup closest to exactly 14 days ago (minimize `abs(created - target_14d)`).
      - The backup closest to exactly 30 days ago (minimize `abs(created - target_30d)`), excluding the 2-week pick so the same backup is not counted twice.
      - If a milestone target falls inside the daily window (e.g. daily window is 14 days), skip that milestone since those backups are already kept.

   c. Mark the milestone picks as kept. Everything else outside the daily window is a removal candidate. In `full` mode there are no milestone picks, so everything outside the daily window is a candidate.

4. **Safety check**: for each antlet, if removing every candidate would leave zero backups, move the most recent candidate back to the keep list. The server-side guard also enforces this, but surface it in the plan so there are no surprises.

5. Present a summary per antlet:

   ```
   phabricator: 23 backups
     Keep:    7 dailies (Dec 21 - Dec 27)
            + 1 two-week milestone (Dec 13, ID 57590)
            = 8 kept
     Remove: 15 (Nov 30 - Dec 20)
   ```

   If a milestone was not available (no backups old enough), note it. If nothing qualifies for removal, say so and stop.

6. Ask for confirmation before deleting anything. This is a bulk destructive operation.

7. On confirmation, delete each backup with `antsle_delete_backup`, oldest first. Report each deletion (ID, date) as it succeeds. If a deletion fails (including a server-side guard refusal), report the error and continue with the rest.

8. After all deletions, summarize: how many deleted, how many remain per antlet, any failures.

## Notes

- The `created` field is epoch milliseconds, not an ISO date. Convert to a readable date for display.
- Backup IDs are numeric (e.g. 57414). Pass them as strings to `antsle_delete_backup`.
- The server-side guard in `antsle_delete_backup` independently refuses to delete the most recent backup for any antlet. This skill's own check in step 4 avoids hitting that guard, but if it does fire, treat it as expected safety behavior, not an error.
- Do not use `antsle_delete_local_backup` here. This skill removes the full backup, not just local copies.
