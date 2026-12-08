// summary.js — the morning numbers for the TaskApi case.
// Why a separate module, same as validate.js and transitions.js:
// the store's job is persistence, the server's job is HTTP —
// neither should know what "the week's shape" means. The rule
// lives here, so it can be tested without starting a server.
//
// The summary answers the question the trader asks over coffee:
// how many jobs are open, how many are late, and what is due
// today. It takes the task list as the store returns it (already
// carrying the derived overdue flag from src/transitions.js),
// so overdue is the same read-time fact the list endpoint uses —
// a job due yesterday counts as overdue this morning with no
// write, and a finished job drops out the moment it is done.
// "Today" is the UTC calendar date, the same day boundary the
// due dates use, so a job due today counts as due today, not
// overdue, until tomorrow.
//
// byStatus / byPriority always carry all three known keys (0 when
// a bucket is empty) so a client can read summary.byStatus.todo
// without checking the key exists first. A status or priority the
// API never issues still gets counted under its own key rather
// than silently dropped, so the buckets always add up to total.

import { STATUSES, PRIORITIES } from './validate.js';
import { todayString } from './transitions.js';

function summarize(tasks, today = todayString()) {
  const byStatus = Object.fromEntries(STATUSES.map((status) => [status, 0]));
  const byPriority = Object.fromEntries(PRIORITIES.map((priority) => [priority, 0]));
  let overdue = 0;
  let dueToday = 0;
  for (const task of tasks) {
    byStatus[task.status] = (byStatus[task.status] ?? 0) + 1;
    byPriority[task.priority] = (byPriority[task.priority] ?? 0) + 1;
    if (task.overdue) overdue += 1;
    if (task.dueDate === today && task.status !== 'done') dueToday += 1;
  }
  return {
    total: tasks.length,
    byStatus,
    byPriority,
    overdue,
    dueToday,
  };
}

export { summarize };
