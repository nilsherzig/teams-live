/**
 * Link previews: what a pasted link is about, as a compact card for a chat.
 *
 * The page itself is read once (no browser): its Open Graph and Twitter card
 * tags, `<title>`, meta description, icon and theme colour. That is what every
 * chat app uses for its link previews, it is quick, and it gives a title, a
 * short description and a picture the site chose for sharing. A page that has
 * none of this (a single-page app without server-side tags) can be filled in
 * by the browser (see ScreenshotClient.capturePreview), which also renders a
 * small screenshot when the site offers no picture.
 *
 * The card is built for a phone first: the site (icon and name) in one small
 * line, the title in bold over at most two lines, the description over at most
 * three, then the picture at the full width of the card. The whole card opens
 * the link. Nothing in it is a fixed width, so it is as wide as the bubble.
 */

import './test-guard.mjs';
import { ADAPTIVE_CARD_SCHEMA, ADAPTIVE_CARD_VERSION, str, textBlock } from './cards.mjs';

const FETCH_TIMEOUT_MS = 6000;
const MAX_HTML_BYTES = 1_500_000;
const MAX_URL_LENGTH = 1000;
const MAX_TITLE = 160;
const MAX_DESCRIPTION = 300;
const MAX_SITE = 60;
// Data URIs of a screenshot fallback; anything larger is dropped (the card has a size limit).
const MAX_DATA_IMAGE = 16_000;

const USER_AGENT = 'Mozilla/5.0 (compatible; teams-live link preview; +https://github.com/pschmitt/teams-live)';

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };

function decodeEntities(text) {
  return String(text ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

const clean = (text, max) => {
  const t = decodeEntities(text).replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

/** The attributes of one HTML tag (`<meta a="b" c='d'>`), names lower-cased. */
function attributesOf(tag) {
  const attrs = {};
  for (const m of tag.matchAll(/([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
    attrs[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? '';
  }
  return attrs;
}

/** The text of the first real paragraph of a page (a blog post without description tags), or ''. */
function firstParagraph(html) {
  for (const m of html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    const text = decodeEntities(m[1].replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (text.length >= 60) return text;
  }
  return '';
}

/** An absolute `http(s)` URL resolved against the page, or '' (no credentials, no other scheme). */
export function safeUrl(raw, base = undefined, { httpsOnly = false } = {}) {
  const text = str(decodeEntities(raw));
  if (!text || text.length > MAX_URL_LENGTH) return '';
  try {
    const url = new URL(text, base);
    if (url.protocol !== 'https:' && (httpsOnly || url.protocol !== 'http:')) return '';
    if (url.username || url.password) return '';
    return url.href;
  } catch {
    return '';
  }
}

/**
 * The preview fields of an HTML page: `{url, site, title, description, image, icon, color}`.
 * Pure: `html` is the page source, `url` the address it was read from (after redirects).
 */
export function parseLinkMeta(html, url) {
  const head = String(html ?? '').slice(0, MAX_HTML_BYTES);
  const meta = {};
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attributesOf(m[0]);
    const key = (a.property || a.name || a.itemprop || '').toLowerCase();
    if (key && a.content !== undefined && meta[key] === undefined) meta[key] = a.content;
  }
  const icons = [];
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attributesOf(m[0]);
    const rel = (a.rel || '').toLowerCase().split(/\s+/);
    if (!a.href) continue;
    if (rel.includes('apple-touch-icon')) icons.push({ href: a.href, score: 3 });
    else if (rel.includes('icon')) {
      // An SVG or ICO does not show in every Teams client; a PNG does.
      const png = /\.png(\?|$)/i.test(a.href) || /png/i.test(a.type || '');
      icons.push({ href: a.href, score: png ? 2 : /\.svg(\?|$)/i.test(a.href) ? 0 : 1 });
    }
  }
  icons.sort((x, y) => y.score - x.score);
  const titleTag = head.match(/<title\b[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? '';
  const host = (() => {
    try {
      return new URL(url).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();

  const title = clean(meta['og:title'] || meta['twitter:title'] || titleTag, MAX_TITLE);
  let description = clean(meta['og:description'] || meta['twitter:description'] || meta.description || firstParagraph(head), MAX_DESCRIPTION);
  if (description && description === title) description = '';
  const color = /^#[0-9a-f]{3,8}$/i.test(str(meta['theme-color'])) ? str(meta['theme-color']) : '';
  return {
    url,
    host,
    site: clean(meta['og:site_name'] || meta['application-name'] || '', MAX_SITE),
    title,
    description,
    image: safeUrl(meta['og:image:secure_url'] || meta['og:image'] || meta['og:image:url'] || meta['twitter:image'] || meta['twitter:image:src'], url, { httpsOnly: true }),
    icon: safeUrl(icons[0]?.href, url, { httpsOnly: true }),
    color,
  };
}

/** Reads at most `max` bytes of a response body as text. */
async function readCapped(response, max) {
  const reader = response.body?.getReader?.();
  if (!reader) return (await response.text()).slice(0, max);
  const chunks = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  return Buffer.concat(chunks).subarray(0, max).toString('utf8');
}

/**
 * Fetches a page and reads its preview fields, or null when it is not an HTML
 * page or cannot be read. `fetchImpl` is for tests.
 */
export async function fetchLinkMeta(url, { fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  const target = safeUrl(url);
  if (!target) return null;
  try {
    const response = await fetchImpl(target, {
      redirect: 'follow',
      headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'Accept-Language': 'en,de;q=0.8' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const type = String(response.headers.get('content-type') || '');
    if (type && !/html/i.test(type)) return null;
    const html = await readCapped(response, MAX_HTML_BYTES);
    return parseLinkMeta(html, response.url || target);
  } catch {
    return null;
  }
}

/** Whether the fields are enough for a card without the browser: a real title. */
export function hasUsefulMeta(meta) {
  return Boolean(meta?.title && meta.title.toLowerCase() !== meta.host?.toLowerCase());
}

/**
 * The preview of a link: the fetched tags first; the browser (`screenshot`, a
 * ScreenshotClient) only when they have no title or no picture. Its fields
 * fill the gaps, and its screenshot stands in for a missing picture. Null when
 * there is nothing worth a card (no title at all).
 */
export async function resolveLinkPreview(url, { screenshot = null, fetchImpl = fetch } = {}) {
  const target = safeUrl(url);
  if (!target) return null;
  let meta = await fetchLinkMeta(target, { fetchImpl });
  const host = (() => {
    try {
      return new URL(target).hostname.replace(/^www\./, '');
    } catch {
      return '';
    }
  })();
  meta = meta ?? { url: target, host, site: '', title: '', description: '', image: '', icon: '', color: '' };
  if ((!hasUsefulMeta(meta) || !meta.image) && screenshot?.isConfigured?.()) {
    const rendered = await screenshot.capturePreview(meta.url || target);
    if (rendered) {
      const base = meta.url || target;
      if (!hasUsefulMeta(meta)) meta.title = clean(rendered.title, MAX_TITLE) || meta.title;
      meta.description ||= clean(rendered.description, MAX_DESCRIPTION);
      meta.site ||= clean(rendered.site, MAX_SITE);
      meta.image ||= safeUrl(rendered.image, base, { httpsOnly: true });
      meta.icon ||= safeUrl(rendered.icon, base, { httpsOnly: true });
      if (!meta.image && typeof rendered.screenshot === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(rendered.screenshot)) {
        meta.screenshot = rendered.screenshot;
      }
    }
  }
  return meta.title ? meta : null;
}

const md = (text) => str(text).replace(/([\\`*_[\]])/g, '\\$1');

/** Markdown fallback (notifications, regular mode): title link and description. */
export function linkPreviewMarkdown(meta) {
  const site = meta.site || meta.host;
  const title = meta.title || meta.url;
  return [`🔗 **[${md(title)}](${meta.url})**${site ? ` · ${md(site)}` : ''}`, meta.description ? md(meta.description) : ''].filter(Boolean).join('\n\n');
}

/**
 * The preview card. `meta` is parseLinkMeta's result, optionally with
 * `screenshot` (a `data:image/jpeg` URI) used when the page has no picture.
 */
export function buildLinkPreviewCard(meta) {
  const url = safeUrl(meta?.url);
  if (!url) return null;
  const site = meta.site && meta.host && !meta.site.toLowerCase().includes(meta.host.split('.')[0].toLowerCase())
    ? `${meta.site} · ${meta.host}`
    : meta.site || meta.host;
  const siteRow = {
    type: 'ColumnSet',
    spacing: 'None',
    columns: [
      meta.icon
        ? { type: 'Column', width: 'auto', verticalContentAlignment: 'Center', items: [{ type: 'Image', url: meta.icon, width: '16px', height: '16px', altText: '' }] }
        : null,
      {
        type: 'Column',
        width: 'stretch',
        verticalContentAlignment: 'Center',
        items: [textBlock(site || 'Link', { size: 'Small', isSubtle: true, wrap: false, spacing: 'None' })],
      },
    ].filter(Boolean),
  };
  const items = [
    siteRow,
    textBlock(md(meta.title || meta.url), { weight: 'Bolder', color: 'Accent', maxLines: 2, spacing: 'Small' }),
  ];
  if (meta.description) items.push(textBlock(md(meta.description), { size: 'Small', maxLines: 3, spacing: 'Small' }));
  const screenshot = typeof meta.screenshot === 'string' && meta.screenshot.startsWith('data:image/') && meta.screenshot.length <= MAX_DATA_IMAGE
    ? meta.screenshot
    : '';
  const picture = meta.image || screenshot;
  if (picture) {
    items.push({ type: 'Image', url: picture, size: 'Stretch', altText: meta.title ? `Preview of ${meta.title}` : 'Preview', spacing: 'Small' });
  }
  return {
    $schema: ADAPTIVE_CARD_SCHEMA,
    type: 'AdaptiveCard',
    version: ADAPTIVE_CARD_VERSION,
    msteams: { width: 'Full' },
    fallbackText: linkPreviewMarkdown(meta),
    body: [{ type: 'Container', style: 'emphasis', bleed: false, selectAction: { type: 'Action.OpenUrl', url }, items }],
  };
}
