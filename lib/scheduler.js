// Proactive Telegram nudges (2026-08-31, Elo's request). Everything here is
// deliberately conditional -- only sends a message when there's actually
// something to say -- matching how Elo described wanting this: real value,
// not noise. No generic morning briefing (he already checks the dashboard
// himself right after his routine); the one morning nudge that IS worth
// having (stale "THIS WEEK" tasks) is timed off his actual wake-up event,
// not a fixed clock time, and lives in lib/telegram.js next to that event,
// not here.
//
// cron.schedule's `timezone` option is passed explicitly on every schedule
// rather than relying on the server process's own TZ env var -- this app
// has hit enough TZ-default bugs (see CLAUDE.md) that being explicit here,
// not implicit, is the safer default.
const cron = require('node-cron');
const { getEffectiveDate } = require('./habitDay');
const { INTERNAL_SECRET } = require('./internalAuth');
const { syncCalendarWindow } = require('./google');

const TIMEZONE = 'America/Los_Angeles';
const API_BASE = 'http://localhost:' + (process.env.PORT || 5050);
const INTERNAL_HEADERS = { 'X-Internal-Secret': INTERNAL_SECRET };

async function apiGet(path) {
  const res = await fetch(API_BASE + path, { headers: INTERNAL_HEADERS });
  if (!res.ok) throw new Error('GET ' + path + ' failed: ' + res.status);
  return res.json();
}

// Evening check-in, 9pm daily -- open habits, no journal entry yet today,
// or an unfinished starred (key) task. Silent if everything's actually
// done, since the whole point is catching misses, not congratulating.
async function eveningCheckIn(sendMessage) {
  const today = await getEffectiveDate();

  const [habits, journal, tasks] = await Promise.all([
    apiGet('/api/habits'),
    apiGet('/api/journal'),
    apiGet('/api/tasks?archived=false'),
  ]);

  const openHabits = habits.filter((h) => h.completed_date !== today).map((h) => h.label);
  const hasJournalToday = journal.some((j) => j.entry_date === today);
  const openKeyTasks = tasks.filter((t) => t.is_key).map((t) => t.title);

  if (openHabits.length === 0 && hasJournalToday && openKeyTasks.length === 0) return; // nothing missing, stay quiet

  const lines = ['🌙 Evening check-in — a few things still open today:'];
  if (openHabits.length > 0) lines.push('• Habits: ' + openHabits.join(', '));
  if (!hasJournalToday) lines.push('• No journal entry yet today');
  if (openKeyTasks.length > 0) lines.push('• Key tasks: ' + openKeyTasks.join(', '));
  await sendMessage(lines.join('\n'));
}

// Food logging reminders, 10am/2pm/8pm -- skipped if something was already
// logged in roughly the last 90 minutes, so it doesn't double-ping right
// after Elo just logged a meal on his own.
async function foodReminder(sendMessage) {
  const food = await apiGet('/api/nutrition');
  const cutoff = Date.now() - 90 * 60 * 1000;
  // created_at is a naive local-time string (localTimestampStr(), no 'Z') --
  // a bare `new Date(str)` correctly parses that as local time. Appending
  // 'Z' here would reintroduce the exact UTC-vs-local bug this app has hit
  // and fixed multiple times already.
  const loggedRecently = food.some((f) => f.created_at && new Date(f.created_at).getTime() > cutoff);
  if (loggedRecently) return;
  await sendMessage('🍽️ Reminder to log your meals if you\'ve eaten since the last check-in.');
}

// Missed-sleep morning check, 8am daily (2026-09-08, Elo -- he forgot to log
// a real night entirely, and the dashboard stayed frozen on the prior day
// until he manually clicked bed-then-immediately-wake just to force a
// refresh). Silent if a night is genuinely still in progress (a real
// pending bedtime right now), or if there's nothing missing to ask about
// (never used sleep tracking yet, or fully caught up).
// Which night to ask about comes from GET /api/sleep/last-missing-night --
// the SAME resolver log_missed_sleep's own preview step uses (lib/tools.js)
// -- rather than this route computing "yesterday" its own separate way.
// Real bug that fix closed (2026-09-29): the two used to agree only by
// coincidence (this always meant real yesterday; a vague reply with no date
// named was left for the model to guess from conversation history), and the
// model guessed wrong by 4 days once Elo had actually gone several nights
// without logging. Now there is exactly one answer to "which night," shared
// by both.
// Uses `record`, not the plain `sendMessage` every other nudge here uses --
// unlike those, a reply to THIS one ("around 11 and 7") is meaningless
// without knowing which night it's answering, so the sent text itself needs
// to land in conversationHistory for the next runAgentTurn call to see, not
// just reach Telegram.
async function missedSleepCheck(record) {
  const pending = await apiGet('/api/sleep/pending');
  if (pending.bed_time) return; // a night is genuinely in progress right now

  const { date: missingNight } = await apiGet('/api/sleep/last-missing-night');
  if (!missingNight) return; // never used sleep tracking yet, or fully caught up

  await record(
    '🌙 Looks like the night of ' + missingNight + " never got logged — what time did you go to bed that night, " +
    'and what time did you wake up the next morning? Roughly is fine.'
  );
}

function startSchedules(getClaimedChatId, sendMessageTo, recordMessageTo) {
  async function withChat(fn) {
    const chatId = await getClaimedChatId();
    if (!chatId) return;
    await fn((text) => sendMessageTo(chatId, text)).catch((e) => console.error('[scheduler] failed:', e));
  }
  // Same shape as withChat, but for a nudge whose reply needs to be
  // resolvable -- see missedSleepCheck's own comment for why.
  async function withChatRecording(fn) {
    const chatId = await getClaimedChatId();
    if (!chatId) return;
    await fn((text) => recordMessageTo(chatId, text)).catch((e) => console.error('[scheduler] failed:', e));
  }

  cron.schedule('0 21 * * *', () => withChat(eveningCheckIn), { timezone: TIMEZONE });
  cron.schedule('0 10,14,20 * * *', () => withChat(foodReminder), { timezone: TIMEZONE });
  cron.schedule('0 8 * * *', () => withChatRecording(missedSleepCheck), { timezone: TIMEZONE });

  // Real calendar history sync, 3am daily (2026-08-31, Elo: "why can't we
  // have the memory of the entire google calendar" -- a fair question, so
  // this replaces relying on someone happening to view a given day).
  // No chat/message involved -- pure background maintenance, logged
  // server-side only, same as any other scheduled job with nothing for
  // Elo to act on.
  cron.schedule('0 3 * * *', async () => {
    try {
      const result = await syncCalendarWindow();
      console.log('[scheduler] calendar sync:', JSON.stringify(result));
    } catch (e) {
      console.error('[scheduler] calendar sync failed:', e);
    }
  }, { timezone: TIMEZONE });

  console.log('[scheduler] evening check-in (9pm), food reminders (10am/2pm/8pm), missed-sleep check (8am), calendar sync (3am) scheduled');
}

module.exports = { startSchedules };
