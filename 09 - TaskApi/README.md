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
- Jobs move forward, never sideways: a job goes `todo` →
  `doing` → `done`, and only a finished job can go back — to
  `todo` when the customer rings again. An illegal move is a
  409 naming the allowed next step, so a half-finished job can
  never be marked done by mistake.
- The overdue list is always right: a job is overdue when its
  due date has passed and it is not done, worked out fresh on
  every read — so yesterday's job shows up on this morning's
  overdue list with no extra step, and a finished job drops
  off it the moment it is marked done.
- Only the trader changes the list: adding a job or moving one
  needs the API key in the `x-api-key` header, so a leaked read
  URL cannot mark jobs done or invent work that was never
  booked. Reading the list stays public — the morning list is
  read on the trader's own laptop.

## 2026-12-07 — Day 3: status transitions + overdue

`src/transitions.js` (new) holds the state machine and the
overdue maths, so the store only persists and the server only
turns HTTP into store calls — same split as `src/validate.js`.
Legal moves: `todo` → `doing` → `done`, plus `done` → `todo`
to reopen a job. Anything else is a 409 naming the allowed
next status. Overdue is derived at read time, never stored: a
task is overdue when its due date is before today (UTC
calendar date) and its status is not `done`; every task
response carries `overdue` and `daysOverdue` (whole days past
due, 0 when not overdue). A task can never move to done with
an empty title — titles are validated non-empty at creation
and no endpoint edits a title, so no empty title can exist.
Tests: 31 new (8 state-machine + 7 overdue-maths unit tests,
12 PATCH + 4 overdue-listing HTTP tests), all dates computed
from "today" so they cannot go stale.

## 2026-12-08 — Day 4: API key auth

`src/auth.js` (new) holds the key check, so the server only
turns HTTP into store calls — same split as `src/validate.js`
and `src/transitions.js`, and the same pattern as the
InventoryApi case. Writes need the key in the `x-api-key`
header: `POST /tasks` and `PATCH /tasks/:id` return 401
`missing or invalid API key (x-api-key header)` when it is
missing or wrong, checked before the body is read — an
unauthorised request can neither add a job nor move one, and
cannot even learn whether its (possibly malformed) body would
have validated. Reads stay public: `GET /health`, `/tasks`,
`/tasks/:id`, `/tasks/overdue` need no key. The key comes from
`TASK_API_KEY`; when it is not set the server uses the
documented dev default `dev-key-change-me` — convenient for
local development, deliberately obvious so nobody mistakes it
for a real secret. Set `TASK_API_KEY` before this API is
reachable from anywhere but localhost. Comparison is
constant-time (`crypto.timingSafeEqual`, length checked first):
a plain `===` leaks, through response time, how many leading
characters matched, which lets an attacker guess the key one
character at a time. Tests: 17 new in `test/auth.test.js` (4
`isValidKey` + 2 `apiKeyFromEnv` unit tests, 5 POST + 3 PATCH +
1 reads-stay-public + 2 key-source HTTP tests). The three older
test files now pass a known key (`{ apiKey: TEST_KEY }`) and
send it in their write helpers, same shape as the InventoryApi
tests. Note: the day-3 log said 47 tests, but the suite on main
held 57 (16 server + 10 filter + 31 transition — the day-3
count forgot the filter file); 57 + 17 new = 74 `node --test`.

## Endpoints

| Method | Path | What it does |
|---|---|---|
|GET|`/health`|Liveness check — `{ "status": "ok" }`|
|GET|`/tasks`|List tasks, sorted by due date (no deadline last), then priority high first, then id. Filter with `?status=` (`todo`, `doing`, `done`) and/or `?priority=` (`low`, `medium`, `high`) and/or `?overdue=true|false` — an invalid filter value is a 400 naming the bad value and the allowed values. Every task carries `overdue` and `daysOverdue`|
|GET|`/tasks/overdue`|Only jobs past their due date and not done, in the same read order as `GET /tasks`|
|GET|`/tasks/:id`|One task, or 404 when the id is unknown|
|POST|`/tasks`|Add a task — body { title, dueDate?, priority?, status? }. Needs the API key (see below)|
|PATCH|`/tasks/:id`|Move a task one step — body { status } only. Legal: `todo` → `doing` → `done`, plus `done` → `todo` (reopen). An illegal move is a 409 naming the allowed next status; a bad body is a 422; an unknown id is a 404. Needs the API key (see below)|

POST defaults: `dueDate` null (no deadline), `priority`
`"medium"`, `status` `"todo"`. A body that fails validation is
a 422 with a `details` array naming every problem, so the
client can fix the request instead of guessing what was wrong.
A body that is not valid JSON is a 400. A body with a field the
API does not know is a 422, not a silent ignore — silently
dropping a field the client thought it sent (say, a due date
for a job) is how jobs lose their deadline.

## API key (writes only)

`POST /tasks` and `PATCH /tasks/:id` need the key in the
`x-api-key` header; a missing or wrong key is a 401. Reads
(`GET /health`, `/tasks`, `/tasks/:id`, `/tasks/overdue`) need
no key. The key comes from `TASK_API_KEY`; without it the
server uses the dev default `dev-key-change-me` — set
`TASK_API_KEY` before the API is reachable from anywhere but
localhost.

## Run it (day 4 — API key auth)

```bash
cd "09 - TaskApi"
TASK_API_KEY=your-key-here node src/server.js   # -> http://127.0.0.1:3001
# or without TASK_API_KEY, the dev default dev-key-change-me applies
```

```bash
curl http://localhost:3001/health
curl -X POST http://localhost:3001/tasks -H "Content-Type: application/json" \
  -H "x-api-key: dev-key-change-me" \
  -d '{"title": "Replace switchboard", "dueDate": "2026-12-09", "priority": "high"}'
curl http://localhost:3001/tasks
curl "http://localhost:3001/tasks?status=todo&priority=high"
curl http://localhost:3001/tasks/1
curl -X PATCH http://localhost:3001/tasks/1 -H "Content-Type: application/json" \
  -H "x-api-key: dev-key-change-me" \
  -d '{"status": "doing"}'
curl http://localhost:3001/tasks/overdue
curl "http://localhost:3001/tasks?overdue=true"
```

```bash
cd "09 - TaskApi"
node --test                    # 74 tests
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
   lose the write. Tests: 16 `node --test` (the day-2 log
   said 26, but the file on main holds 16 test blocks —
   corrected here 2026-12-07).
3. **Status transitions + overdue list (done 2026-12-07):**
   `src/transitions.js` (new) — state machine (`todo` →
   `doing` → `done`, plus `done` → `todo` to reopen) and
   overdue maths derived at read time; `PATCH /tasks/:id`
   (status only, illegal move is a 409 naming the allowed next
   status); `GET /tasks/overdue` and `?overdue=true|false` on
   `GET /tasks`; every task response carries `overdue` and
   `daysOverdue`. Tests: 16 + 31 new = 47 `node --test`.
4. **Validation + API key auth (done 2026-12-08):**
   `src/auth.js` (new) — writes (`POST /tasks`, `PATCH
   /tasks/:id`) need the key in the `x-api-key` header (401
   when missing or wrong, checked before the body is read);
   reads stay public. Key from `TASK_API_KEY`, dev default
   `dev-key-change-me`; constant-time comparison
   (`crypto.timingSafeEqual`). Tests: 57 + 17 new = 74
   `node --test`.
5. **Summary + export:** `GET /summary` (counts by status,
   overdue count) and `GET /export.csv` for the week's jobs.
   **CASE FINISHED.**

## Not yet

- No way to delete a task, or edit its title/due date (day 3
  added status changes only).
- No summary or CSV export (day 5).
