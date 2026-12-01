// Tool definitions for the Telegram bot's agent loop (lib/agent.js). Single
// source of truth: the JSON-schema tool defs Claude sees, the executor that
// actually performs each one, and (for write tools) a deterministic one-line
// summary used to build the Confirm/Cancel card.
//
// Every executor calls the SAME Express API the React dashboard itself calls
// -- never Supabase directly -- so there's exactly one place each piece of
// app logic lives, same rule the Telegram bot has followed since Phase 7.
//
// Read tools execute immediately (nothing changes, confirming a question
// would be strange UX). Write tools always stop for a Confirm/Cancel card --
// see lib/agent.js for how the loop enforces that split.

const { localDateStr } = require('./dates');
const { INTERNAL_SECRET } = require('./internalAuth');

const API_BASE = 'http://localhost:' + (process.env.PORT || 5050);
// Guarantees these internal calls work regardless of Elo's own browser
// session state (PIN entered / Google logged in or not) -- see
// lib/internalAuth.js for why this exists instead of relying solely on
// loopback-IP detection.
const INTERNAL_HEADERS = { 'X-Internal-Secret': INTERNAL_SECRET };

// Shared by log_missed_sleep's preview resolver and its executor (and
// mirrored by lib/scheduler.js's missedSleepCheck nudge) so "which night"
// is always answered the same way: real yesterday, the one deterministic
// meaning of "last night" when no date is named. /api/sleep/last-missing-
// night answers null when yesterday is already logged with real data --
// the fallback below still targets yesterday in that case too (a harmless
// re-save/correction of the same night, exactly what Elo is usually doing
// when he repeats himself), rather than ever leaving logged_date blank.
async function resolveMissingNight() {
  const { date } = await apiGet('/api/sleep/last-missing-night');
  if (date) return date;
  const now = new Date();
  return localDateStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
}

async function apiGet(path) {
  const res = await fetch(API_BASE + path, { headers: INTERNAL_HEADERS });
  if (!res.ok) throw new Error('GET ' + path + ' failed: ' + res.status);
  return res.json();
}

// Used only for genuinely optional lookups (health goals may not exist yet,
// same pre-migration-tolerant pattern as the rest of this app) -- returns
// null instead of throwing so one missing table doesn't sink a whole tool.
async function apiGetSoft(path) {
  try {
    const res = await fetch(API_BASE + path, { headers: INTERNAL_HEADERS });
    if (!res.ok) return null;
    return await res.json();
  } catch (e) {
    return null;
  }
}

async function apiSend(method, path, body) {
  const res = await fetch(API_BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...INTERNAL_HEADERS },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data && data.error) || (method + ' ' + path + ' failed: ' + res.status));
  return data;
}

// journal_entries.day/date are display-formatted strings (e.g. "TODAY" /
// "AUG 23, 2026"), computed once at creation by the dashboard's own add form
// -- there's no bot-side equivalent of that form, so this recreates the same
// format from a plain entry_date string. Accepted simplification for
// bot-originated entries, not a gap in the existing /api/journal route.
// effectiveTodayStr is the bedtime-aware "today" (GET /api/today,
// lib/habitDay.js on the server), not a plain `new Date()` -- so a voice
// note journaled right after midnight, before going to bed, still labels
// correctly as "TODAY"/"YESTERDAY" relative to the day it's actually about.
function journalDisplayFields(entryDateStr, effectiveTodayStr) {
  const entryDate = new Date(entryDateStr + 'T00:00:00');
  const date = entryDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }).toUpperCase();
  const yesterday = new Date(effectiveTodayStr + 'T00:00:00');
  yesterday.setDate(yesterday.getDate() - 1);
  let day;
  if (entryDateStr === effectiveTodayStr) day = 'TODAY';
  else if (entryDateStr === localDateStr(yesterday)) day = 'YESTERDAY';
  else day = entryDate.toLocaleDateString('en-US', { weekday: 'long' }).toUpperCase();
  return { day, date };
}

const TIMEFRAME_ENUM = ['TODAY', 'THIS WEEK', 'THIS MONTH', 'SOMEDAY'];

const TOOL_DEFINITIONS = [
  // ---------------- READ (execute immediately, no confirm) ----------------
  {
    name: 'get_habits',
    description: 'List every habit with a `done_today` flag (already computed against Elo\'s real bedtime-aware "today" -- trust it, it is the ONLY completion signal) ' +
      'and its `habit_subtasks` (each with its own `done_today`) if any. Use this to resolve a habit name (e.g. "workout") to its real id before proposing a habit toggle, ' +
      'and to answer whether something is done. A habit is only done if `done_today` is true -- never infer completion from anything else.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_tasks',
    description: 'List tasks. Defaults to open (non-archived) tasks. Use this to find a task\'s real id/title before proposing a task update, or to answer questions about what\'s open/urgent/key.',
    input_schema: {
      type: 'object',
      properties: { archived: { type: 'boolean', description: 'true for archived/completed tasks, false (default) for open tasks' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_calendar_events',
    description: "List calendar events for a given date (defaults to today).",
    input_schema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'YYYY-MM-DD, defaults to today if omitted' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_entities',
    description: 'List every life-area entity (UCLA, HEMS, WORK, FINANCE, HEALTH, LEARNING, PERSONAL) with their real ids. Use this to resolve an entity name to its id before creating a task.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'get_health_summary',
    description: "Get sleep/nutrition/health-habit data for the trailing N days, plus Elo's personal macro/calorie goals. Use this to answer questions like \"what have I eaten today\" or \"am I on track with my goals.\"",
    input_schema: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'How many trailing days of data, default 7' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_insight',
    description: 'Get an AI-generated plain-English callout of any real cross-domain pattern (habits/tasks/mood) over the trailing N days.',
    input_schema: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'How many trailing days, default 14' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_correlation_data',
    description: 'Get raw day-by-day habit completion / task completion / mood data for the trailing N days, for answering specific questions yourself rather than using the canned insight.',
    input_schema: {
      type: 'object',
      properties: { days: { type: 'integer', description: 'How many trailing days, default 14' } },
      additionalProperties: false,
    },
  },
  {
    name: 'get_sleep_status',
    description: 'Check whether Elo currently has an in-progress night logged (went to bed but hasn\'t woken up yet).',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },

  // ---------------- WRITE (always confirm before executing) ----------------
  {
    name: 'toggle_habit',
    description: 'Mark a specific habit done or not-done for today. ONLY for a habit with an EMPTY habit_subtasks array in get_habits. ' +
      'A habit WITH sub-tasks derives its completion from finishing every sub-task and can never be toggled directly -- calling this on ' +
      'one is a no-op on the backend. Use toggle_habit_subtask per sub-task instead (see that tool).',
    input_schema: {
      type: 'object',
      properties: {
        habit_id: { type: 'integer', description: 'The real id from get_habits' },
        habit_label: { type: 'string', description: 'The habit\'s label, for display on the confirm card' },
        mark_done: { type: 'boolean', description: 'true to mark done, false to mark not done' },
      },
      required: ['habit_id', 'habit_label', 'mark_done'],
      additionalProperties: false,
    },
  },
  {
    name: 'toggle_habit_subtask',
    description: 'Mark ONE specific sub-task of a habit done or not-done for today. Use this, once per sub-task, for any habit that has a ' +
      'non-empty habit_subtasks array -- never toggle_habit for those. If Elo\'s message doesn\'t make clear which sub-tasks he means ' +
      '(e.g. he just says "check off morning routine" with no detail), do NOT guess -- ask him which of the habit\'s actual sub-tasks ' +
      '(name them) he finished, as plain text, before proposing anything.',
    input_schema: {
      type: 'object',
      properties: {
        subtask_id: { type: 'integer', description: 'The real habit_subtasks.id from get_habits' },
        subtask_label: { type: 'string', description: 'The sub-task\'s label, for display on the confirm card' },
        habit_label: { type: 'string', description: 'The parent habit\'s label, for display on the confirm card' },
        mark_done: { type: 'boolean', description: 'true to check it off, false to uncheck' },
      },
      required: ['subtask_id', 'subtask_label', 'habit_label', 'mark_done'],
      additionalProperties: false,
    },
  },
  {
    name: 'log_food',
    description: 'Log a meal/food from a plain description (e.g. "chicken and rice"). Macros are estimated automatically -- do not estimate them yourself.',
    input_schema: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'What was eaten, in Elo\'s own words' },
        logged_date: { type: 'string', description: 'YYYY-MM-DD, defaults to today if omitted' },
      },
      required: ['description'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_task',
    description: 'Create a brand-new task. Look up the real entity_id via get_entities first.',
    input_schema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'A short, clear task title' },
        entity_id: { type: 'integer', description: 'The real id from get_entities' },
        entity_name: { type: 'string', description: 'The entity\'s name, for display on the confirm card' },
        timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
        is_key: { type: 'boolean', description: 'True only if this is especially important/urgent' },
      },
      required: ['title', 'entity_id', 'entity_name', 'timeframe', 'is_key'],
      additionalProperties: false,
    },
  },
  {
    name: 'update_task',
    description: 'Update an existing task -- mark it key/not key, move it to a different timeframe, or mark it done (is_archived: true) / restore it (is_archived: false). Look up the real task_id via get_tasks first. Only include the fields that are actually changing.',
    input_schema: {
      type: 'object',
      properties: {
        task_id: { type: 'integer', description: 'The real id from get_tasks' },
        task_title: { type: 'string', description: 'The task\'s title, for display on the confirm card' },
        is_key: { type: 'boolean' },
        timeframe: { type: 'string', enum: TIMEFRAME_ENUM },
        is_archived: { type: 'boolean', description: 'true marks the task done/archived, false restores it' },
      },
      required: ['task_id', 'task_title'],
      additionalProperties: false,
    },
  },
  {
    name: 'start_sleep',
    description: 'Record that Elo is going to bed right now. Takes no date -- always logs the current moment. ' +
      'The backend automatically labels WHICH NIGHT this belongs to once he wakes up (a bedtime before ~6am is ' +
      'attributed to the PREVIOUS calendar day, matching how people actually talk about sleep), so if Elo says ' +
      'something like "going to bed for last night" or names a specific date/night, that is not a real ambiguity ' +
      'and not something this tool can or needs to take as input -- just call this tool exactly as you would for ' +
      'a plain "going to bed" with no further clarification needed.',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'cancel_sleep',
    description: 'Undo an accidental "going to bed" -- clears the pending bedtime with no sleep logged, as if it never happened. ' +
      'Only call this if get_sleep_status shows a pending bedtime AND Elo says it was a mistake/accident, not to end a real night (use end_sleep for that).',
    input_schema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'end_sleep',
    description: 'Record that Elo just woke up, closing out the in-progress night. Only call this if get_sleep_status shows a pending bedtime. ' +
      'When he says he woke up / is up / just got up, call this IMMEDIATELY -- do not ask him anything first, and do NOT ask about sleep quality: the Confirm card and the quality picker after it are handled by the app, not by you. Leave quality empty unless he volunteered a number.',
    input_schema: {
      type: 'object',
      properties: { quality: { type: 'integer', minimum: 1, maximum: 5, description: 'Optional 1-5 sleep quality rating, only if Elo mentioned one' } },
      additionalProperties: false,
    },
  },
  {
    name: 'log_missed_sleep',
    description: 'Backdate a night of sleep that was never logged in real time at all -- Elo never clicked "went to bed" or "woke up" for it, so start_sleep/end_sleep ' +
      '(which only ever mean "right now") do not apply. Use this when Elo says he forgot to log a past night and tells you roughly what time he went to bed and woke up, ' +
      'or when answering a morning nudge asking exactly that. Times are approximate by nature -- do not ask him to be more precise than he already was.',
    input_schema: {
      type: 'object',
      properties: {
        logged_date: { type: 'string', description: 'YYYY-MM-DD -- ONLY set this if Elo explicitly names a specific calendar date/day (e.g. "the 24th", "last Tuesday"). Otherwise OMIT this field entirely -- the backend resolves it to the real most recent night missing a log, which is reliable; guessing it yourself from conversation history is not.' },
        bed_time: { type: 'string', description: '24-hour "HH:MM", e.g. "23:00" for 11pm or "01:30" for 1:30am -- convert whatever rough time Elo gives you' },
        wake_time: { type: 'string', description: '24-hour "HH:MM", e.g. "07:00" for 7am -- convert whatever rough time Elo gives you' },
        quality: { type: 'integer', minimum: 1, maximum: 5, description: 'Optional 1-5 sleep quality rating, only if Elo mentioned one' },
      },
      required: ['bed_time', 'wake_time'],
      additionalProperties: false,
    },
  },
  {
    name: 'create_journal_entry',
    description: 'Save a new journal entry from freeform text (e.g. a voice-note transcript recapping the day). Mood and themes are extracted automatically.',
    input_schema: {
      type: 'object',
      properties: {
        raw_text: { type: 'string', description: 'The journal entry text, in Elo\'s own words -- do not summarize or rewrite it' },
        entry_date: { type: 'string', description: 'YYYY-MM-DD, defaults to today if omitted' },
      },
      required: ['raw_text'],
      additionalProperties: false,
    },
  },
];

const READ_TOOLS = new Set([
  'get_habits', 'get_tasks', 'get_calendar_events', 'get_entities',
  'get_health_summary', 'get_insight', 'get_correlation_data', 'get_sleep_status',
]);
const WRITE_TOOLS = new Set([
  'toggle_habit', 'toggle_habit_subtask', 'log_food', 'create_task', 'update_task', 'start_sleep', 'cancel_sleep', 'end_sleep', 'log_missed_sleep', 'create_journal_entry',
]);

const EXECUTORS = {
  // Raw /api/habits rows carry a stale `completed_today` boolean that is never
  // reset at day rollover -- a habit finished on an earlier day still reads
  // true. The dashboard ignores it and compares completed_date to the
  // effective day; handing the model the raw rows let it announce "everything
  // is already checked off" when nothing was (2026-09-19). So completion is
  // computed here, once, the same way the dashboard does, and the raw
  // fields are deliberately not passed through.
  get_habits: async () => {
    const [habits, today] = await Promise.all([apiGet('/api/habits'), apiGet('/api/today')]);
    return {
      today: today.date,
      habits: habits.map((h) => ({
        id: h.id, label: h.label, category: h.category,
        done_today: h.completed_date === today.date,
        habit_subtasks: (h.habit_subtasks || []).map((s) => ({ id: s.id, label: s.label, done_today: s.completed_date === today.date })),
      })),
    };
  },
  get_tasks: async (input) => apiGet('/api/tasks?archived=' + (input && typeof input.archived === 'boolean' ? input.archived : false)),
  get_calendar_events: async (input) => apiGet('/api/calendar/events?date=' + ((input && input.date) || localDateStr(new Date()))),
  // Paused areas aren't offered -- the agent uses this to pick an entity_id
  // for a new task, and a paused area shouldn't receive new ones.
  get_entities: async () => (await apiGet('/api/entities')).filter((e) => !e.is_paused),
  get_health_summary: async (input) => {
    const days = (input && input.days) || 7;
    const [healthResult, goals] = await Promise.all([apiGet('/api/health/data?days=' + days), apiGetSoft('/api/health/goals')]);
    return { days: healthResult.days, health: healthResult.health, goals };
  },
  get_insight: async (input) => apiSend('POST', '/api/analytics/insight?days=' + ((input && input.days) || 14), {}),
  get_correlation_data: async (input) => apiGet('/api/analytics/correlation?days=' + ((input && input.days) || 14)),
  get_sleep_status: async () => apiGet('/api/sleep/pending'),

  // Mirrors App.js's toggleHabit exactly -- both fields together. Sending
  // completed_date alone (what this looked like it needed from the route's
  // own logHabitCompletion side-effect logic) left completed_today stale,
  // a real bug caught by checking GET /api/habits after a test toggle, not
  // just trusting the PUT response.
  toggle_habit: async (input) => {
    const completed_date = input.mark_done ? localDateStr(new Date()) : null;
    return apiSend('PUT', '/api/habits/' + input.habit_id, { completed_today: input.mark_done, completed_date });
  },
  // PUT /api/habit-subtasks/:id already cascades the parent habit's own
  // completed_today/completed_date once every sub-task is done -- same
  // route the dashboard's own sub-task checkboxes use, so there's nothing
  // extra to do here beyond toggling this one sub-task.
  toggle_habit_subtask: async (input) => {
    const completed_date = input.mark_done ? localDateStr(new Date()) : null;
    return apiSend('PUT', '/api/habit-subtasks/' + input.subtask_id, { completed_date });
  },
  // effectiveDate, not localDateStr(new Date()) -- a midnight snack logged
  // via Telegram before Elo has gone to bed should count toward the day
  // that, from his own perspective, hasn't ended yet (lib/habitDay.js's
  // rule, same as create_journal_entry below and the habit toggles above).
  log_food: async (input) => {
    const effectiveToday = input.logged_date || (await apiGet('/api/today')).date;
    return apiSend('POST', '/api/nutrition', {
      label: input.description, kcal: input.kcal, protein: input.protein, carbs: input.carbs,
      fat: input.fat, fiber: input.fiber, sugar: input.sugar,
      logged_date: effectiveToday,
    });
  },
  create_task: async (input) =>
    apiSend('POST', '/api/tasks', { title: input.title, entity_id: input.entity_id, timeframe: input.timeframe, is_key: !!input.is_key }),
  update_task: async (input) => {
    const body = {};
    if (typeof input.is_key === 'boolean') body.is_key = input.is_key;
    if (input.timeframe) body.timeframe = input.timeframe;
    if (typeof input.is_archived === 'boolean') body.is_archived = input.is_archived;
    return apiSend('PUT', '/api/tasks/' + input.task_id, body);
  },
  start_sleep: async () => apiSend('POST', '/api/sleep/bedtime', {}),
  cancel_sleep: async () => apiSend('POST', '/api/sleep/bedtime/cancel', {}),
  end_sleep: async (input) => apiSend('POST', '/api/sleep/wake', { quality: input && input.quality }),
  // logged_date is normally already resolved by the PREVIEW_RESOLVERS entry
  // below before this ever runs -- the fallback here just means "resolve it
  // the same way" if that step was ever skipped, never a second, different
  // source of truth for the date.
  log_missed_sleep: async (input) => {
    const logged_date = input.logged_date || await resolveMissingNight();
    return apiSend('POST', '/api/sleep/log-missed-night', {
      logged_date, bed_time: input.bed_time, wake_time: input.wake_time, quality: input.quality,
    });
  },
  create_journal_entry: async (input) => {
    // effectiveToday, not localDateStr(new Date()) -- a voice note journaled
    // right after midnight, before going to bed, should still date to the
    // day it's actually about (lib/habitDay.js's rule, same as habits).
    const effectiveToday = (await apiGet('/api/today')).date;
    const entry_date = input.entry_date || effectiveToday;
    const { day, date } = journalDisplayFields(entry_date, effectiveToday);
    const created = await apiSend('POST', '/api/journal', { day, date, tasks_count: 0, captures_count: 0, recap: '', raw_text: input.raw_text, entry_date });
    const row = Array.isArray(created) ? created[0] : created;
    const extracted = row && row.id ? await apiSend('POST', '/api/journal/' + row.id + '/extract', {}).catch(() => null) : null;
    return { entry: row, extracted };
  },
};

// Runs once, right after Claude proposes a write, before the confirm card is
// built -- currently only log_food needs this, so the card shows the exact
// macros that will be saved (no drift between what's shown and what's saved
// a moment later on Confirm).
const PREVIEW_RESOLVERS = {
  log_food: async (input) => ({ ...input, ...(await apiSend('POST', '/api/nutrition/estimate', { text: input.description })) }),
  // Resolves the real target night BEFORE the confirm card is built, same
  // reasoning as log_food's macro estimate above -- what Elo confirms is
  // exactly what gets saved, no drift, and the card never shows a blank/
  // guessed date. Only fills it in when the model left it out (i.e. Elo
  // didn't name a specific date) -- an explicit date from Elo passes through
  // untouched.
  log_missed_sleep: async (input) =>
    input.logged_date ? input : { ...input, logged_date: await resolveMissingNight() },
};

// Deterministic per-tool line for the confirm card -- not left to Claude's
// own prose, so a multi-action card has a consistent format every time.
const SUMMARIZE = {
  toggle_habit: (input) => (input.mark_done ? '✅ Mark habit done: ' : '⬜ Mark habit not done: ') + input.habit_label,
  toggle_habit_subtask: (input) =>
    (input.mark_done ? '✅ ' : '⬜ ') + input.subtask_label + ' (' + input.habit_label + ')',
  log_food: (input) =>
    '🍽️ Log food: ' + input.description +
    (input.kcal != null ? ' — ~' + input.kcal + ' kcal, ' + input.protein + 'g protein, ' + input.carbs + 'g carbs, ' + input.fat + 'g fat' : ''),
  create_task: (input) => '➕ Create task: "' + input.title + '" (' + input.entity_name + ', ' + input.timeframe + (input.is_key ? ', key' : '') + ')',
  update_task: (input) => {
    const changes = [];
    if (typeof input.is_key === 'boolean') changes.push(input.is_key ? 'mark key' : 'unmark key');
    if (input.timeframe) changes.push('move to ' + input.timeframe);
    if (typeof input.is_archived === 'boolean') changes.push(input.is_archived ? 'mark done' : 'restore');
    return '✏️ ' + (changes.join(', ') || 'update') + ': ' + input.task_title;
  },
  start_sleep: () => '🛏️ Went to bed (starting now)',
  cancel_sleep: () => '↩️ Undo accidental "went to bed" (no sleep logged)',
  end_sleep: (input) => '☀️ Woke up' + (input.quality ? ' — quality ' + input.quality + '/5' : ''),
  log_missed_sleep: (input) => '🌙 Log missed night (' + input.logged_date + '): bed ~' + input.bed_time + ', woke ~' + input.wake_time,
  create_journal_entry: (input) => '📓 New journal entry: "' + (input.raw_text.length > 60 ? input.raw_text.slice(0, 60) + '…' : input.raw_text) + '"',
};

module.exports = { TOOL_DEFINITIONS, READ_TOOLS, WRITE_TOOLS, EXECUTORS, PREVIEW_RESOLVERS, SUMMARIZE };
