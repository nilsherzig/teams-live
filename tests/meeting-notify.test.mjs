import test from 'node:test';
import assert from 'node:assert/strict';
import { MeetingNotifier, meetingPhase } from '../src/meeting-notify.mjs';
import { buildMeetingCard, cardDuration, teamsChatLink } from '../src/cards.mjs';

const T0 = Date.parse('2026-12-10T13:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const meeting = (id, startMs, minutes = 30, extra = {}) => ({
  id,
  subject: `Meeting ${id}`,
  startTime: iso(startMs),
  endTime: iso(startMs + minutes * 60_000),
  organizer: { name: 'Alice Example', email: 'alice@example.com' },
  isOnlineMeeting: true,
  joinUrl: 'https://teams.microsoft.com/l/meetup-join/test',
  threadId: '19:meeting_test@thread.v2',
  myResponse: 'Accepted',
  ...extra,
});

function setup({ config = {}, calendar = [], fetchAttendees = null } = {}) {
  let now = T0;
  const sent = [];
  const edits = [];
  const n = new MeetingNotifier({
    config: { enable: true, ...config },
    fetchAttendees,
    fetchMeetings: async () => {
      if (calendar instanceof Error) throw calendar;
      return calendar;
    },
    send: async (conv, payload) => {
      sent.push({ conv, ...payload });
      return `msg-${sent.length}`;
    },
    edit: async (conv, id, payload) => {
      edits.push({ conv, id, ...payload });
      return true;
    },
    now: () => now,
  });
  return { n, sent, edits, at: (ms) => (now = ms), set: (c) => (calendar = c) };
}

test('meetingPhase', () => {
  const m = meeting('a', T0, 30);
  assert.equal(meetingPhase(m, T0 - 1), 'soon');
  assert.equal(meetingPhase(m, T0), 'live');
  assert.equal(meetingPhase(m, T0 + 30 * 60_000), 'ended');
});

test('a reminder is sent once within the lead time, then edited live and ended', async () => {
  const m = meeting('a', T0);
  const s = setup({ calendar: [m] });
  s.at(T0 - 10 * 60_000);
  await s.n.check();
  assert.equal(s.sent.length, 0, 'too early');
  s.at(T0 - 4 * 60_000);
  await s.n.check();
  await s.n.check();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].conv, '48:notes');
  assert.equal(s.sent[0].phase, 'soon');
  s.at(T0 + 60_000);
  await s.n.check();
  assert.deepEqual(s.edits.map((e) => [e.id, e.phase]), [['msg-1', 'live']]);
  s.at(T0 + 31 * 60_000);
  await s.n.check();
  assert.deepEqual(s.edits.map((e) => e.phase), ['live', 'ended']);
  await s.n.check();
  assert.equal(s.edits.length, 2);
});

test('declined, filtered and long-started meetings get no reminder', async () => {
  const s = setup({
    config: { exclude: ['^focus'], skip_tentative: true },
    calendar: [
      meeting('d', T0, 30, { myResponse: 'Declined' }),
      meeting('t', T0, 30, { myResponse: 'Tentative' }),
      meeting('f', T0, 30, { subject: 'Focus time' }),
      meeting('old', T0 - 10 * 60_000),
      meeting('ok', T0),
    ],
  });
  s.at(T0 - 60_000);
  await s.n.check();
  assert.deepEqual(s.sent.map((x) => x.meeting.id), ['ok']);
});

test('a meeting gone from the calendar before it starts is marked cancelled', async () => {
  const s = setup({ calendar: [meeting('a', T0)] });
  s.at(T0 - 3 * 60_000);
  await s.n.check();
  s.set([]);
  s.at(T0 - 2 * 60_000);
  await s.n.check();
  assert.deepEqual(s.edits.map((e) => e.phase), ['cancelled']);
});

test('a failing calendar changes nothing', async () => {
  const s = setup({ calendar: new Error('boom') });
  await assert.rejects(s.n.check());
  assert.equal(s.sent.length, 0);
});

test('without live updates the card is never edited', async () => {
  const s = setup({ config: { live_updates: false }, calendar: [meeting('a', T0)] });
  s.at(T0 - 60_000);
  await s.n.check();
  s.at(T0 + 60_000);
  await s.n.check();
  assert.equal(s.sent.length, 1);
  assert.equal(s.edits.length, 0);
});

test('meeting card: phases, join and chat buttons', () => {
  const m = meeting('a', T0, 90, { eventType: 'Occurrence' });
  const soon = buildMeetingCard(m, { phase: 'soon', now: T0 - 5 * 60_000, timeZone: 'UTC' });
  const json = JSON.stringify(soon);
  assert.equal(soon.body[0].style, 'accent');
  assert.match(json, /Starts in 5 min/);
  assert.match(json, /13:00 – 14:30/);
  assert.match(json, /1 h 30 min/);
  assert.match(json, /🔁 Series/);
  assert.match(json, /🎥 Join/);
  assert.match(json, /Meeting chat/);
  const live = buildMeetingCard(m, { phase: 'live', now: T0, timeZone: 'UTC' });
  assert.equal(live.body[0].style, 'good');
  assert.match(JSON.stringify(live), /Live now · until 14:30/);
  const ended = JSON.stringify(buildMeetingCard(m, { phase: 'ended', timeZone: 'UTC' }));
  assert.doesNotMatch(ended, /🎥 Join/);
  assert.match(ended, /Ended at 14:30/);
  assert.equal(buildMeetingCard(m, { phase: 'cancelled' }).body[0].style, 'warning');
});

test('attendees are read once at sending and kept through the edits', async () => {
  let calls = 0;
  const s = setup({
    calendar: [meeting('a', T0)],
    fetchAttendees: async (m, max) => {
      calls++;
      assert.equal(max, 8);
      return { total: 12, people: [{ name: 'Bob Example' }, { name: 'Carol Example' }] };
    },
  });
  s.at(T0 - 60_000);
  await s.n.check();
  s.at(T0 + 60_000);
  await s.n.check();
  assert.equal(calls, 1);
  assert.equal(s.sent[0].meeting.attendees.total, 12);
  assert.deepEqual(s.edits[0].meeting.attendees.people.map((p) => p.name), ['Bob Example', 'Carol Example']);
});

test('a failing attendee lookup still sends the reminder', async () => {
  const s = setup({ calendar: [meeting('a', T0)], fetchAttendees: async () => { throw new Error('nope'); } });
  s.at(T0 - 60_000);
  await s.n.check();
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].meeting.attendees, null);
});

test('meeting card: attendees with "+N more", or a count alone', () => {
  const m = meeting('a', T0, 30, { attendees: { total: 14, people: [{ name: 'Bob Example' }, { name: 'Carol Example' }] } });
  const json = JSON.stringify(buildMeetingCard(m, { avatars: { 'Bob Example': 'data:image/png;base64,AAAA' } }));
  assert.match(json, /Attendees/);
  assert.match(json, /Carol Example/);
  assert.match(json, /\+12 more/);
  assert.match(json, /Layout\.Flow/, 'the people wrap on a phone');
  const countOnly = JSON.stringify(buildMeetingCard({ ...m, attendees: { total: 5, people: [] } }));
  assert.match(countOnly, /👥 5/);
  assert.doesNotMatch(JSON.stringify(buildMeetingCard({ ...m, attendees: null })), /Attendees/);
});

test('cardDuration and teamsChatLink', () => {
  assert.equal(cardDuration(45), '45 min');
  assert.equal(cardDuration(60), '1 h');
  assert.equal(cardDuration(75), '1 h 15 min');
  assert.equal(teamsChatLink('19:meeting_x@thread.v2'), 'https://teams.microsoft.com/l/chat/19%3Ameeting_x%40thread.v2/0');
  assert.equal(teamsChatLink('javascript:alert(1)'), '');
});
