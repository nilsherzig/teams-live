import './test-guard.mjs';
import fs from 'node:fs';
import { createLogger } from './logger.mjs';

const log = createLogger('screenshot');

export class ScreenshotClient {
  constructor(config = {}) {
    this.url = (config.url || '').replace(/\/+$/, '');
    this.profile = config.screenshot_profile || config.profile || null;
    // ha-msteams is a specialized authenticated Teams profile on rofl-13;
    // general web screenshots should run in a clean throwaway browser on residential fnuc.
    if (this.profile === 'ha-msteams') {
      this.profile = null;
    }
    this.clusterSecret = config.cluster_secret || null;
    this.secretFile = config.secret_file || null;
  }

  isConfigured() {
    return Boolean(this.url && this.getSecret());
  }

  getSecret() {
    if (this.clusterSecret) return this.clusterSecret;
    if (this.secretFile && fs.existsSync(this.secretFile)) {
      try {
        this.clusterSecret = fs.readFileSync(this.secretFile, 'utf8').trim();
        return this.clusterSecret;
      } catch (err) {
        log.warn(`Could not read browser-daemon secret file ${this.secretFile}: ${err.message}`);
      }
    }
    return null;
  }

  async checkConnection({ timeoutMs = 5000 } = {}) {
    if (!this.url) {
      return { ok: false, status: 'unconfigured', error: 'No browser-daemon URL configured' };
    }
    const secret = this.getSecret();
    if (!secret) {
      return { ok: false, status: 'unconfigured', error: 'No browser-daemon cluster secret' };
    }

    const endpoint = `${this.url}/api/mesh/overview`;
    try {
      const resp = await fetch(endpoint, {
        headers: {
          'X-Browser-Cluster-Secret': secret,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (resp.status === 401 || resp.status === 403) {
        return { ok: false, status: 'auth_expired', error: `browser-daemon HTTP ${resp.status}: Unauthorized` };
      }
      if (!resp.ok) {
        return { ok: false, status: 'error', error: `browser-daemon HTTP ${resp.status}` };
      }

      return { ok: true, status: 'ok', error: null };
    } catch (err) {
      return { ok: false, status: 'error', error: err.message };
    }
  }

  /**
   * What a link preview needs from a page that a plain fetch could not give (a single-page app):
   * the rendered page's title, description, site name, picture and icon, plus a screenshot of the
   * top of the page, scaled down in the browser to a small JPEG data URI that fits into a card
   * (`maxDataBytes`; the quality is lowered until it fits, and it is left out when it never does).
   * Returns `{title, description, site, image, icon, screenshot}` or null.
   */
  async capturePreview(targetUrl, { width = 1200, height = 630, thumbWidth = 400, maxDataBytes = 16000, timeoutMs = 20000 } = {}) {
    if (!this.isConfigured()) return null;
    const thumbHeight = Math.round((thumbWidth * height) / width);
    const script = `async ({ page }) => {
      await page.setViewportSize({ width: ${width}, height: ${height} });
      try { await page.waitForLoadState('load', { timeout: 9000 }); } catch {}
      await new Promise((r) => setTimeout(r, 1500));
      const meta = await page.evaluate(() => {
        const m = (k) => document.querySelector('meta[property="' + k + '"], meta[name="' + k + '"]')?.content || '';
        const icon = document.querySelector('link[rel~="apple-touch-icon"], link[rel~="icon"][href$=".png"], link[rel~="icon"]');
        return {
          title: m('og:title') || m('twitter:title') || document.title || '',
          description: m('og:description') || m('twitter:description') || m('description') ||
            ([...document.querySelectorAll('article p, main p, p')].map((p) => p.innerText.trim()).find((t) => t.length >= 60) || ''),
          site: m('og:site_name') || '',
          image: m('og:image') || m('twitter:image') || '',
          icon: icon ? icon.href : '',
        };
      });
      const shot = (await page.screenshot({ type: 'jpeg', quality: 80 })).toString('base64');
      const screenshot = await page.evaluate(async ({ shot, w, h, max }) => {
        const img = new Image();
        img.src = 'data:image/jpeg;base64,' + shot;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        for (const q of [0.7, 0.55, 0.4, 0.3]) {
          const uri = canvas.toDataURL('image/jpeg', q);
          if (uri.length <= max) return uri;
        }
        return '';
      }, { shot, w: ${thumbWidth}, h: ${thumbHeight}, max: ${maxDataBytes} });
      return { ...meta, screenshot };
    }`;
    try {
      const resp = await fetch(`${this.url}/api/run`, {
        method: 'POST',
        headers: { 'X-Browser-Cluster-Secret': this.getSecret(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: targetUrl, keep_open: false, persistent: false, timeout_ms: timeoutMs, script, ...(this.profile ? { profile: this.profile } : {}) }),
        signal: AbortSignal.timeout(timeoutMs + 5000),
      });
      if (!resp.ok) {
        log.warn(`browser-daemon run HTTP ${resp.status} for a link preview of ${targetUrl}`);
        return null;
      }
      const data = await resp.json();
      if (!data.ok || !data.result || typeof data.result !== 'object') {
        log(`Link preview run failed for ${targetUrl}: ${data.error || 'no result'}`);
        return null;
      }
      return data.result;
    } catch (err) {
      log(`Error rendering a link preview of ${targetUrl}: ${err.message}`);
      return null;
    }
  }

  async capture(targetUrl, { width = 480, height = 200, quality = 55, timeoutMs = 15000 } = {}) {
    if (!this.isConfigured()) {
      return null;
    }
    const secret = this.getSecret();
    const endpoint = `${this.url}/api/run`;

    try {
      const payload = {
        url: targetUrl,
        keep_open: false,
        persistent: false,
        timeout_ms: timeoutMs,
        script: `async ({ page }) => {
          await page.setViewportSize({ width: ${width}, height: ${height} });
          try {
            await page.waitForLoadState('load', { timeout: 8000 });
          } catch {}
          await new Promise(r => setTimeout(r, 1200));
          const buf = await page.screenshot({ type: 'jpeg', quality: ${quality} });
          return buf.toString('base64');
        }`,
      };
      if (this.profile) {
        payload.profile = this.profile;
      }

      const resp = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'X-Browser-Cluster-Secret': secret,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs + 5000),
      });

      if (!resp.ok) {
        const text = await resp.text().catch(() => '');
        log.warn(`browser-daemon run HTTP ${resp.status} for ${targetUrl}: ${text.slice(0, 150)}`);
        return null;
      }

      const data = await resp.json();
      if (!data.ok || !data.result) {
        log(`Run failed for ${targetUrl}: ${data.error || 'no image data'}`);
        return null;
      }

      if (typeof data.result === 'object' && data.result.b64) {
        return data.result.b64;
      }
      return data.result;
    } catch (err) {
      log(`Error capturing screenshot for ${targetUrl}: ${err.message}`);
      return null;
    }
  }
}
