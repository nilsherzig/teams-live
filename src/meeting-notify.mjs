import './test-guard.mjs';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Meeting reminders: a card in a chat (by default the Notes self-chat) a few minutes before each meeting of the
 * bot account's calendar, off by default. With `live_updates` the card is edited in place when the meeting
 * starts ("Live now"), ends, or disappears from the calendar before it started (cancelled).
 *
 * Declined meetings are never announced; `skip_tentative`, `online_only` and the subject patterns `include` /
 * `exclude` (case-insensitive regular expressions) narrow it further. A meeting that started more than
 * `GRACE_MS` ago is not announced late (after a restart, say). The announced meetings with their card message ids
 * are kept in their own state file, so a restart repeats nothing.
 *
 * Sending is the caller's business, as for the OpsGenie notices: `send(conversation, {meeting, phase})` answers
 * the server message id (or null), `edit(conversation, messageId, {meeting, phase})` answers whether it worked.
 * `fetchMeetings({start, end})` answers the meetings overlapping the window (see main.mjs) or throws.
 * `fetchAttendees(meeting, max)` (optional) answers `{total, people: [{name, email}]}`: who else is invited, the
 * organizer and the bot account left out, at most `max` of them by name. It is asked once, when the reminder is
 * sent; the card keeps that list through its edits.
 */

const GRACE_MS = 2 * 60 * 1000;
const KEEP_MS = 24 * 60 * 60 * 1000;
const LOOKBACK_MS = 12 * 60 * 60 * 1000;
const MAX_TRACKED = 500;

/** The phase of a meeting at `now`: soon (not started), live, or ended. */
export function meetingPhase(meeting, now) {
  const start = Date.parse(meeting.startTime);
  const end = Date.parse(meeting.endTime);
  if (Number.isFinite(start) && now < start) return 'soon';
  if (Number.isFinite(end) && now >= end) return 'ended';
  return 'live';
}

/** The key of one occurrence: a recurring meeting may answer the same id for several. */
export function meetingKey(meeting) {
  return `${meeting.id || meeting.subject}|${meeting.startTime}`;
}

function patterns(list) {
  return (Array.isArray(list) ? list : [])
    .map((p) => {
      try {
        return new RegExp(String(p), 'i');
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** What a card needs of a meeting; kept in the state so an edit does not need the calendar. */
function slim(m) {
  return {
    id: m.id || '',
    subject: m.subject || '',
    startTime: m.startTime,
    endTime: m.endTime,
    organizer: { name: m.organizer?.name || '', email: m.organizer?.email || '' },
    location: m.location || '',
    isOnlineMeeting: m.isOnlineMeeting === true,
    joinUrl: m.joinUrl || '',
    threadId: m.threadId || '',
    myResponse: m.myResponse || 'None',
    isOrganizer: m.isOrganizer === true,
    eventType: m.eventType || 'Single',
  };
}

export class MeetingNotifier {
  constructor({ fetchMeetings, fetchAttendees = null, stateFile = null, config = {}, send, edit, log = () => {}, now = () => Date.now() }) {
    this.fetchMeetings = fetchMeetings;
    this.fetchAttendees = fetchAttendees;
    this.stateFile = stateFile;
    this.cfg = {
      enable: config.enable === true,
      conversation: String(config.conversation || '48:notes'),
      leadMs: Math.max(0, Number(config.lead_minutes ?? 5)) * 60_000,
      intervalMs: Math.max(15, Number(config.interval_seconds) || 60) * 1000,
      include: patterns(config.include),
      exclude: patterns(config.exclude),
      skipTentative: config.skip_tentative === true,
      onlineOnly: config.online_only === true,
      liveUpdates: config.live_updates !== false,
      attendees: config.attendees !== false,
      maxAttendees: Math.max(1, Math.min(20, Number(config.max_attendees) || 8)),
    };
    this.send = send;
    this.edit = edit;
    this.log = log;
    this.now = now;
    this.timer = null;
    this.busy = false;
    this.state = this.load();
  }

  load() {
    if (!this.stateFile) return { meetings: {} };
    try {
      const s = JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
      return { meetings: s.meetings && typeof s.meetings === 'object' ? s.meetings : {} };
    } catch {
      return { meetings: {} };
    }
  }

  save() {
    if (!this.stateFile) return;
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state), { mode: 0o600 });
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      this.log(`Could not save the meeting reminder state: ${err.message}`);
    }
  }

  /** Whether a meeting gets a reminder at all. */
  wanted(m) {
    if (m.myResponse === 'Declined') return false;
    if (this.cfg.skipTentative && m.myResponse === 'Tentative') return false;
    if (this.cfg.onlineOnly && !m.isOnlineMeeting && !m.joinUrl) return false;
    const subject = String(m.subject || '');
    if (this.cfg.include.length && !this.cfg.include.some((r) => r.test(subject))) return false;
    if (this.cfg.exclude.some((r) => r.test(subject))) return false;
    return true;
  }

  start() {
    if (!this.cfg.enable) return;
    const run = () => this.poll().catch((err) => this.log(`Meeting reminders: ${err.message}`));
    void run();
    this.timer = setInterval(run, this.cfg.intervalMs);
    this.timer.unref?.();
    this.log(`Meeting reminders on (${Math.round(this.cfg.leadMs / 60_000)} min ahead → ${this.cfg.conversation})`);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.check();
    } finally {
      this.busy = false;
    }
  }

  async check() {
    const now = this.now();
    // Far enough ahead that a meeting is seen before its reminder is due, far enough back for the live ones.
    const meetings = await this.fetchMeetings({ start: new Date(now - LOOKBACK_MS), end: new Date(now + this.cfg.leadMs + this.cfg.intervalMs + 60_000) });
    const tracked = this.state.meetings;
    const present = new Set();
    const presentIds = new Set();
    let dirty = false;

    for (const raw of meetings || []) {
      const start = Date.parse(raw?.startTime);
      if (!raw || !Number.isFinite(start)) continue;
      const key = meetingKey(raw);
      present.add(key);
      if (raw.id) presentIds.add(raw.id);
      const t = tracked[key];
      if (t) {
        // Renamed, moved to another room or a new end: the card follows (no edit just for that before it is due).
        const m = slim(raw);
        if (JSON.stringify(m) !== JSON.stringify(t.meeting)) {
          t.meeting = m;
          dirty = true;
          if (t.msg && this.cfg.liveUpdates) await this.refresh(t, t.phase);
        }
        continue;
      }
      if (now < start - this.cfg.leadMs || now >= start + GRACE_MS) continue;
      if (!this.wanted(raw)) continue;
      const meeting = slim(raw);
      const phase = meetingPhase(meeting, now);
      const attendees = this.cfg.attendees && this.fetchAttendees ? await this.fetchAttendees(meeting, this.cfg.maxAttendees).catch(() => null) : null;
      tracked[key] = { meeting, attendees, phase, conv: this.cfg.conversation, msg: null, at: now };
      dirty = true;
      const msg = await this.send(this.cfg.conversation, { meeting: { ...meeting, attendees }, phase }).catch((err) => {
        this.log(`Meeting reminder for "${meeting.subject}" failed: ${err.message}`);
        return null;
      });
      tracked[key].msg = msg || null;
      if (msg) this.log(`Meeting reminder sent for "${meeting.subject}"`);
    }

    for (const [key, t] of Object.entries(tracked)) {
      const end = Date.parse(t.meeting?.endTime);
      if (Number.isFinite(end) && now - end > KEEP_MS) {
        delete tracked[key];
        dirty = true;
        continue;
      }
      if (t.phase === 'ended' || t.phase === 'cancelled') continue;
      let phase = meetingPhase(t.meeting, now);
      // Gone before it started, and not moved (no occurrence of the same meeting left): cancelled.
      if (t.phase === 'soon' && phase === 'soon' && !present.has(key) && !(t.meeting.id && presentIds.has(t.meeting.id))) phase = 'cancelled';
      // Moved: the old card is left alone, the new time gets its own reminder when it is due.
      else if (t.phase === 'soon' && !present.has(key)) {
        delete tracked[key];
        dirty = true;
        continue;
      }
      if (phase === t.phase) continue;
      t.phase = phase;
      dirty = true;
      if (t.msg && this.cfg.liveUpdates) await this.refresh(t, phase);
    }

    const keys = Object.keys(tracked);
    if (keys.length > MAX_TRACKED) {
      keys.sort((x, y) => tracked[x].at - tracked[y].at).slice(0, keys.length - MAX_TRACKED).forEach((k) => delete tracked[k]);
      dirty = true;
    }
    if (dirty) this.save();
  }

  async refresh(t, phase) {
    const ok = await this.edit(t.conv || this.cfg.conversation, t.msg, { meeting: { ...t.meeting, attendees: t.attendees || null }, phase }).catch(() => false);
    if (!ok) this.log(`Meeting card for "${t.meeting.subject}" could not be updated`);
  }
}
