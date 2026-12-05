# TaskApi — job list for a sole-trader electrician

A task API for a sole-trader electrician tracking jobs: what is
booked, what is due, and what is done. The electrician checks the
list in the morning, adds a job when a customer rings, and marks
jobs done as the day goes on — instead of a notebook that stays
in the van.

## What it does for the business

- One true job list: every job, its deadline and its priority in
  one place, instead of a notebook that is out of date by
  Tuesday.
- Deadlines that are real dates: a due date must be a valid
  calendar date (`YYYY-MM-DD`), so "tomorrow" or 30 February
  never gets stored and discovered later.
- Priorities that mean something: `low`, `medium` or `high` —
  the urgent switchboard job sorts above the quote that can
  wait.
- Tasks survive a restart: jobs live in `data/tasks.json`, so
  the list is still there after the laptop reboots.
- The morning list reads in the right order: soonest due first,
  no deadline last, and on the same day the high-priority job
  above the low one — so the trader sees what to do first
  without re-sorting in their head.
- Writes that really reach disk: every save is fsynced before
  the atomic rename, so a power cut after a job is added does
  not lose it.

## Endpoints

| Method | Path | What it does |
|---|---|---|
|GET|`/health`|Liveness check — `{ "status": "ok" }`|
|GET|`/tasks`|List tasks, sorted by due date (no deadline last), then priority high first, then id. Filter with `?status=` (`todo`, `doing`, `done`) and/or `?priority=` (`low`, `medium`, `high`) — an invalid filter value is a 400 naming the bad value and the allowed values|
|GET|`/tasks/:id`|One task, or 404 when the id is unknown|
|POST|`/tasks`|Add a task — body { title, dueDate?, priority?, status? }|

POST defaults: `dueDate` null (no deadline), `priority`
`"medium"`, `status` `"todo"`. A body that fails validation is
a 422 with a `details` array naming every problem, so the
client can fix the request instead of guessing what was wrong.
A body that is not valid JSON is a 400. A body with a field the
API does not know is a 422, not a silent ignore — silently
dropping a field the client thought it sent (say, a due date
for a job) is how jobs lose their deadline.

## Run it (day 2 — persistence polish + filters)

```bash
cd "09 - TaskApi"
node src/server.js            # -> http://127.0.0.1:3001
```

```bash
curl http://localhost:3001/health
curl -X POST http://localhost:3001/tasks -H "Content-Type: application/json" \
  -d '{"title": "Replace switchboard", "dueDate": "2026-12-09", "priority": "high"}'
curl http://localhost:3001/tasks
curl "http://localhost:3001/tasks?status=todo&priority=high"
curl http://localhost:3001/tasks/1
```

```bash
cd "09 - TaskApi"
node --test                    # 26 tests
```

Node's built-in `http` module only (no framework, no Express),
ESM throughout (`"type": "module"`). `data/` is gitignored — the
task list is the trader's own data, not part of the repo.

## Build plan

1. **Scaffold + tasks CRUD + JSON store (done 2026-12-05):**
   routes, `src/store.js` (JSON file store, atomic writes,
   corrupt-file guard — same pattern as the InventoryApi case),
   `src/validate.js` (title, due date, priority, status,
   unknown-field rejection). Tests: 16 `node --test`.
2. **Persistence polish + filters (done 2026-12-06):**
   `?status=` and `?priority=` on `GET /tasks`, tasks sorted
   by due date (no deadline last), then priority high first,
   then id; `src/store.js` `save()` now fsyncs the temp file
   before the atomic rename, so a crash after the rename cannot
   lose the write. Tests: 16 + 10 new filter/sort tests = 26
   `node --test`.
3. **Status transitions + overdue list:** `PATCH /tasks/:id`
   (status only, `todo` → `doing` → `done`, no going
   backwards), `GET /overdue`.
4. **Validation + API key auth:** writes need a key in the
   `x-api-key` header (same pattern as InventoryApi); reads
   stay public.
5. **Summary + export:** `GET /summary` (counts by status,
   overdue count) and `GET /export.csv` for the week's jobs.
   **CASE FINISHED.**

## Not yet

- No way to change a task after creating it — no PATCH, no
  DELETE (day 3).
- No overdue list (day 3).
- No API key auth — reads and writes are both public, so run
  this on localhost only until day 4.
- No summary or CSV export (day 5).
