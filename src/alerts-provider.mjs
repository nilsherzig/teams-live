import './test-guard.mjs';

/** The day All Quiet takes over from OpsGenie (midnight, Europe/Berlin). */
export const DEFAULT_CUTOVER = '2026-12-21';

/** The instant a cutover date (`YYYY-MM-DD`, Berlin midnight) starts; null when it does not parse. */
export function cutoverInstant(date = DEFAULT_CUTOVER) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date))) return null;
  // Berlin is UTC+1 or +2 around the date: take the offset of that day's noon, so a DST change is honoured.
  const noon = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(noon.getTime())) return null;
  const berlin = new Date(noon.toLocaleString('en-US', { timeZone: 'Europe/Berlin' }));
  const offsetMs = berlin.getTime() - new Date(noon.toLocaleString('en-US', { timeZone: 'UTC' })).getTime();
  return Date.parse(`${date}T00:00:00Z`) - offsetMs;
}

/**
 * Which alerting backend is active: `provider` 'opsgenie' or 'allquiet' forces one; 'auto' (default) uses OpsGenie
 * until the cutover and All Quiet from then on. A backend that is not configured gives way to the other one, so
 * an unfinished setup never leaves the dashboard without alerts.
 */
export function pickAlertProvider({ provider = 'auto', cutover = DEFAULT_CUTOVER, now = Date.now(), opsgenie, allquiet } = {}) {
  const at = cutoverInstant(cutover);
  const wanted = provider === 'opsgenie' || provider === 'allquiet' ? provider : at != null && now >= at ? 'allquiet' : 'opsgenie';
  const clients = { opsgenie, allquiet };
  if (clients[wanted]?.isConfigured()) return clients[wanted];
  const other = wanted === 'opsgenie' ? 'allquiet' : 'opsgenie';
  return clients[other]?.isConfigured() ? clients[other] : clients[wanted];
}

/**
 * One object that stands for the active backend at the moment of each call, so a daemon that runs across the
 * cutover switches without a restart. Everything the OpsGenie client offers (methods and fields) is answered by
 * whichever backend is active; `isConfigured()` is true when either is.
 */
export function alertProviderRouter({ opsgenie, allquiet, provider = 'auto', cutover = DEFAULT_CUTOVER, now = () => Date.now() }) {
  const active = () => pickAlertProvider({ provider, cutover, now: now(), opsgenie, allquiet });
  return new Proxy(
    {},
    {
      get(_, prop) {
        if (prop === 'isConfigured') return () => Boolean(opsgenie?.isConfigured() || allquiet?.isConfigured());
        if (prop === 'active') return active;
        if (prop === 'clients') return { opsgenie, allquiet };
        const client = active();
        const value = client[prop];
        return typeof value === 'function' ? value.bind(client) : value;
      },
    },
  );
}
