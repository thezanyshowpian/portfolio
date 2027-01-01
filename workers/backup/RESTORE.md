# Backup Worker: deploy, check, restore

All commands run from the repository root by the site owner, logged in with `npx wrangler login`.

## Deploy
    npx wrangler d1 migrations apply portfolio-db --remote      # includes 0008
    npx wrangler deploy -c workers/backup/wrangler.toml

Also confirm in the dashboard (R2 > portfolio-assets > Settings) that public access through r2.dev and custom
domains is OFF. The site never serves `backups/`, but public bucket access would.

## Check
    npx wrangler tail adnankhalid-backup                        # one "backup ..." line per working tick at night
    npx wrangler d1 execute portfolio-db --remote --command "SELECT id,name,status,parts,rows,bytes,error FROM backup_runs ORDER BY id DESC LIMIT 5"

Or open Admin > Dashboard and press "Back up now".

## What is kept
The newest automatic backup of each of the last 14 days that have one and, separately, the newest 5 manual ones ("Back up now"),
whatever their age. A manual backup therefore keeps what was in the database then until 5 newer manual ones exist.

## Get a backup
Admin > Dashboard > Download gives one file. If the admin page is down, take the run name from the query above and:

    mkdir backup && RUN=<name>
    npx wrangler r2 object get portfolio-assets/backups/$RUN/manifest.json --remote --file backup/manifest.json
    # then, for n = 00001 .. the number of parts in manifest.json:
    npx wrangler r2 object get portfolio-assets/backups/$RUN/part-00001.jsonl --remote --file backup/part-00001.jsonl

## Restore
Restore into a NEW database, check it, then point the site at it. The old one stays untouched.

    node --experimental-strip-types workers/backup/restore.ts <file-or-folder> restore.sql
    npx wrangler d1 create portfolio-db-restore

Put the new `database_id` (and name `portfolio-db-restore`) in `wrangler.toml` and `workers/backup/wrangler.toml`, then:

    npx wrangler d1 migrations apply portfolio-db-restore --remote
    npx wrangler d1 execute portfolio-db-restore --remote --file restore.sql
    npx wrangler d1 execute portfolio-db-restore --remote --command "PRAGMA foreign_key_check"    # expect no rows

Deploy the site and the backup Worker. To rehearse without touching anything remote, replace `--remote` with
`--local --persist-to /tmp/restore-test` in the migrate and execute commands.

Notes:
- Use the repository at a commit with the same migration files the restore script lists.
- Uploaded images, videos and résumé files live in R2, not in D1: this backup holds their records, not the files.
- The D1 free plan allows 100,000 row writes a day; a restore of N rows costs a few times N (indexes, search).
- Visitor counters and their salts are deliberately not in backups.
- The list of backup runs is not in backups either: after a restore, older `backups/` objects in R2 are neither
  listed on the dashboard nor removed automatically. Delete them by hand once you no longer need them.
