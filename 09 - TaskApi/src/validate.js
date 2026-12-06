// validate.js — validation at the boundary for the TaskApi case.
// Why a separate module: the server's job is HTTP, not knowing
// what a valid task looks like. Every check lives here, so the
// routes stay short and the rules can be tested without starting
// a server. The rule is strict: a body with a field the API does
// not know is a 422, not a silent ignore — silently dropping a
// field the client thought it sent (say, a due date for a job)
// is how jobs lose their deadline and the list goes quiet.
// The validator returns an array of detail strings; empty means
// valid. The server returns those details in the 422 body, so
// the client can fix the request instead of guessing what was
// wrong.

const TASK_FIELDS = ['title', 'dueDate', 'priority', 'status'];
const PRIORITIES = ['low', 'medium', 'high'];
const STATUSES = ['todo', 'doing', 'done'];

function isPlainObject(body) {
  return body !== null && typeof body === 'object' && !Array.isArray(body);
}

function unknownFields(body, allowed) {
  return Object.keys(body).filter((field) => !allowed.includes(field));
}

// A due date must be a real calendar date in YYYY-MM-DD form.
// "2026-02-30" matches the shape but is not a date, and
// "tomorrow" is not a date at all — both are caller mistakes
// worth a 422, not dates to store and discover later.
function isValidDate(value) {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

// POST /tasks body: { title, dueDate?, priority?, status? }.
// - title: a string that is not blank once trimmed (the store
//   keeps the trimmed title, so "  Fix switchboard  " and
//   "Fix switchboard" are the same job).
// - dueDate: optional; when given it must be a real YYYY-MM-DD
//   date, or null for no deadline.
// - priority: optional, defaults to "medium"; when given it must
//   be low, medium or high.
// - status: optional, defaults to "todo"; when given it must be
//   todo, doing or done.
function validateNewTask(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, TASK_FIELDS)) {
    details.push(`unknown field: ${field}`);
  }
  if (typeof body.title !== 'string' || body.title.trim() === '') {
    details.push('title must be a non-empty string');
  }
  if (body.dueDate !== undefined && body.dueDate !== null && !isValidDate(body.dueDate)) {
    details.push('dueDate must be a valid date in YYYY-MM-DD format');
  }
  if (body.priority !== undefined && !PRIORITIES.includes(body.priority)) {
    details.push('priority must be one of: low, medium, high');
  }
  if (body.status !== undefined && !STATUSES.includes(body.status)) {
    details.push('status must be one of: todo, doing, done');
  }
  return details;
}

// PATCH /tasks/:id body: { status } — status only, nothing else.
// A status change is a deliberate step in the job's life, not a
// general edit: the title and due date stay as created (day 3
// has no edit endpoint), so a body with any other field is a 422
// rather than a silent ignore, same strictness as POST.
// - status: required, must be todo, doing or done. Whether the
//   move is legal from the task's current status is the state
//   machine's job (src/transitions.js), not this validator's —
//   an illegal move is a 409, not a 422, because the body itself
//   is well-formed.
// A task can never move to done with an empty title: titles are
// validated non-empty at creation and there is no endpoint that
// edits a title, so no empty title can exist to be moved.
function validateStatusChange(body) {
  const details = [];
  if (!isPlainObject(body)) return ['body must be a JSON object'];
  for (const field of unknownFields(body, ['status'])) {
    details.push(`unknown field: ${field}`);
  }
  if (body.status === undefined) {
    details.push('status is required');
  } else if (!STATUSES.includes(body.status)) {
    details.push('status must be one of: todo, doing, done');
  }
  return details;
}

// Exported so the server can validate the GET /tasks query
// filters against the same lists — one source of truth, so a
// status the validator accepts is never one the filter rejects.
export { validateNewTask, validateStatusChange, PRIORITIES, STATUSES };
