import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildLinkPreviewCard,
  fetchLinkMeta,
  linkPreviewMarkdown,
  parseLinkMeta,
  resolveLinkPreview,
  safeUrl,
} from '../src/link-preview.mjs';

const PAGE = `<!doctype html><html><head>
<title>Fallback title</title>
<meta property="og:title" content="Example &amp; Co: a page">
<meta property="og:description" content="What the page is about.">
<meta property="og:site_name" content="Example">
<meta property="og:image" content="/img/share.png">
<meta name="theme-color" content="#123456">
<link rel="icon" href="/favicon.svg">
<link rel="icon" type="image/png" href="/favicon-32.png">
</head><body>hi</body></html>`;

const fakeFetch = (html, { status = 200, type = 'text/html; charset=utf-8', url = '' } = {}) => async (target) => ({
  ok: status >= 200 && status < 300,
  status,
  url: url || target,
  headers: new Headers({ 'content-type': type }),
  body: null,
  text: async () => html,
});

test('parseLinkMeta reads Open Graph tags, resolves relative URLs and prefers a PNG icon', () => {
  const meta = parseLinkMeta(PAGE, 'https://www.example.com/a/b');
  assert.equal(meta.title, 'Example & Co: a page');
  assert.equal(meta.description, 'What the page is about.');
  assert.equal(meta.site, 'Example');
  assert.equal(meta.host, 'example.com');
  assert.equal(meta.image, 'https://www.example.com/img/share.png');
  assert.equal(meta.icon, 'https://www.example.com/favicon-32.png');
  assert.equal(meta.color, '#123456');
});

test('parseLinkMeta falls back to <title> and drops a description equal to the title', () => {
  const meta = parseLinkMeta('<title> Just a title </title><meta name="description" content="Just a title">', 'https://example.org/');
  assert.equal(meta.title, 'Just a title');
  assert.equal(meta.description, '');
  assert.equal(meta.image, '');
});

test('safeUrl refuses other schemes, credentials and plain http where https is required', () => {
  assert.equal(safeUrl('javascript:alert(1)'), '');
  assert.equal(safeUrl('https://user:pw@example.com/'), '');
  assert.equal(safeUrl('http://example.com/x.png', undefined, { httpsOnly: true }), '');
  assert.equal(safeUrl('/x.png', 'https://example.com/a'), 'https://example.com/x.png');
});

test('fetchLinkMeta ignores non-HTML answers and errors', async () => {
  assert.equal(await fetchLinkMeta('https://example.com/f.pdf', { fetchImpl: fakeFetch('%PDF', { type: 'application/pdf' }) }), null);
  assert.equal(await fetchLinkMeta('https://example.com/', { fetchImpl: fakeFetch('', { status: 404 }) }), null);
  assert.equal(await fetchLinkMeta('ftp://example.com/'), null);
  const meta = await fetchLinkMeta('https://example.com/', { fetchImpl: fakeFetch(PAGE, { url: 'https://example.com/final' }) });
  assert.equal(meta.url, 'https://example.com/final');
});

test('the card: site row, accented title, description, full-width picture, the whole card opens the link', () => {
  const meta = parseLinkMeta(PAGE, 'https://www.example.com/a/b');
  const card = buildLinkPreviewCard(meta);
  const box = card.body[0];
  assert.deepEqual(box.selectAction, { type: 'Action.OpenUrl', url: 'https://www.example.com/a/b' });
  const [site, title, description, picture] = box.items;
  assert.equal(site.type, 'ColumnSet');
  assert.equal(site.columns[0].items[0].url, meta.icon);
  assert.equal(title.weight, 'Bolder');
  assert.equal(title.maxLines, 2);
  assert.equal(description.maxLines, 3);
  assert.equal(picture.type, 'Image');
  assert.equal(picture.size, 'Stretch');
  assert.equal(picture.url, meta.image);
  // Nothing has a fixed width but the 16 px icon: the card is as wide as the bubble on a phone.
  assert.ok(!JSON.stringify(card).match(/"width":"(?!16px|auto|stretch|Full)/));
  assert.match(linkPreviewMarkdown(meta), /\[Example & Co: a page\]\(https:\/\/www\.example\.com\/a\/b\)/);
});

test('the card escapes markdown in page text and leaves out a missing picture', () => {
  const card = buildLinkPreviewCard({ url: 'https://example.com/', host: 'example.com', title: '*bold* [x](y)', description: '', image: '', icon: '' });
  const items = card.body[0].items;
  assert.equal(items.length, 2);
  assert.equal(items[1].text, '\\*bold\\* \\[x\\](y)');
  assert.equal(buildLinkPreviewCard({ url: 'javascript:x' }), null);
});

test('resolveLinkPreview asks the browser only when the page has no title or no picture', async () => {
  let calls = 0;
  const browser = {
    isConfigured: () => true,
    capturePreview: async () => {
      calls += 1;
      return { title: 'Rendered title', description: 'Rendered', image: '', icon: '', screenshot: 'data:image/jpeg;base64,AAAA' };
    },
  };
  const full = await resolveLinkPreview('https://example.com/', { fetchImpl: fakeFetch(PAGE), screenshot: browser });
  assert.equal(calls, 0);
  assert.equal(full.title, 'Example & Co: a page');

  const spa = await resolveLinkPreview('https://app.example.com/', { fetchImpl: fakeFetch('<div id=root></div>'), screenshot: browser });
  assert.equal(calls, 1);
  assert.equal(spa.title, 'Rendered title');
  assert.equal(spa.screenshot, 'data:image/jpeg;base64,AAAA');
  assert.equal(buildLinkPreviewCard(spa).body[0].items.at(-1).url, 'data:image/jpeg;base64,AAAA');

  const nothing = await resolveLinkPreview('https://app.example.com/', { fetchImpl: fakeFetch('<div id=root></div>') });
  assert.equal(nothing, null);
});
