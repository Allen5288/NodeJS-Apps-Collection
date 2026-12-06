// transitions.js — status state machine + overdue math for the TaskApi case.
// Why a separate module, same as validate.js: the store's job is
// persistence, not knowing which status changes are legal. Every
// rule lives here, so the routes stay short and the rules can be
// tested without starting a server.
//
// Status values come from validate.js: todo, doing, done. The
// machine is deliberately small — a job only ever moves forward
// (todo -> doing -> done), with one way back: a done job can be
// reopened to todo when the customer rings again about the same
// fault. Anything else is a caller mistake, not a state to store:
// the store rejects it with a 409 naming the allowed next states,
// so the client can fix the request instead of guessing.
//
// Overdue is derived, never stored: a task is overdue when it has
// a due date before today and is not done. Deriving it at read
// time means it is always right — a job due yesterday becomes
// overdue overnight with no write, no cron job, no stale flag.
// "Today" is the UTC calendar date, the same day boundary the
// YYYY-MM-DD due dates use, so a job due today is not overdue
// until tomorrow.

const ALLOWED_TRANSITIONS = {
  todo: ['doing'],
  doing: ['done'],
  done: ['todo'],
};

// The UTC calendar date (YYYY-MM-DD) for "now". Due dates are
// plain dates with no time zone, so the comparison has to be
// date-to-date: comparing a due date against a timestamp would
// make a job due today look overdue after midnight UTC.
function todayString(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function allowedNext(status) {
  return [...(ALLOWED_TRANSITIONS[status] ?? [])];
}

function canTransition(from, to) {
  return (ALLOWED_TRANSITIONS[from] ?? []).includes(to);
}

// Whole days between the due date and today. Positive means past
// due, zero means due today, negative means still in the future.
// Both sides are midnight UTC, so the result is a plain calendar
// difference — no time-of-day edge cases.
function daysOverdue(task, today = todayString()) {
  if (task.dueDate === null || task.dueDate === undefined) return 0;
  const due = Date.parse(`${task.dueDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (Number.isNaN(due) || Number.isNaN(now)) return 0;
  return Math.floor((now - due) / 86_400_000);
}

function isOverdue(task, today = todayString()) {
  return task.status !== 'done' && daysOverdue(task, today) > 0;
}

// Enrich a stored task with its derived overdue fields for the
// response. The stored row keeps only the fields the trader
// entered; overdue is computed fresh on every read.
function withOverdue(task, today = todayString()) {
  const overdueDays = daysOverdue(task, today);
  return {
    ...task,
    overdue: task.status !== 'done' && overdueDays > 0,
    daysOverdue: overdueDays > 0 && task.status !== 'done' ? overdueDays : 0,
  };
}

export { ALLOWED_TRANSITIONS, allowedNext, canTransition, daysOverdue, isOverdue, todayString, withOverdue };
