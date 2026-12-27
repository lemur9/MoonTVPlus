// Only opt-in VOD rules can reuse verified cuts. Keep exact inputs in memory
// briefly so changed playlists, credentials or rule versions cannot collide.
const verified = new Map<string, { until: number; playlist: string }>();

// Administrator scripts are trusted code, just like the original synchronous hook.
// The deadline bounds asynchronous work, not CPU-bound JavaScript.
export async function runAdRule(
  code: string,
  type: string,
  text: string,
  baseUrl: string,
  parent?: AbortSignal,
  validate?: (url: string) => Promise<boolean>
): Promise<string> {
  const stop = new AbortController();
  const cancel = () => stop.abort();
  if (parent?.aborted) return text;
  const reusable =
    code.startsWith('// @lemur-verified-vod') &&
    /^(rycj|如意资源|(?:www\.)?ryzyw\.com)(\+|$)/i.test(type) &&
    text.length <= 128 * 1024 &&
    code.length <= 32768 &&
    text.trimEnd().endsWith('#EXT-X-ENDLIST') &&
    text.includes('#EXT-X-DISCONTINUITY');
  const key = reusable ? JSON.stringify([type, baseUrl, code, text]) : '';
  if (key) {
    const now = Date.now();
    verified.forEach((item, k) => {
      if (item.until <= now) verified.delete(k);
    });
    const hit = verified.get(key);
    if (hit) return hit.playlist;
  }
  parent?.addEventListener('abort', cancel, { once: true });
  const deadline = setTimeout(
    cancel,
    reusable ? (validate ? 3000 : 4500) : 1500
  );
  const fallback = new Promise<string>((resolve) =>
    stop.signal.addEventListener('abort', () => resolve(text), { once: true })
  );
  try {
    const js = code
      .replace(
        /(\w+)\s*:\s*(string|number|boolean|any|void|never|unknown|object)\s*([,)])/g,
        '$1$3'
      )
      .replace(
        /\)\s*:\s*(string|number|boolean|any|void|never|unknown|object)\s*\{/g,
        ') {'
      )
      .replace(
        /(const|let|var)\s+(\w+)\s*:\s*(string|number|boolean|any|void|never|unknown|object)\s*=/g,
        '$1 $2 ='
      );
    const invoke = new Function(
      'type',
      'm3u8Content',
      '__base',
      '__signal',
      '__probe',
      js +
        '\nreturn filterAdsFromM3U8(type,m3u8Content,__base,__signal,__probe);'
    );
    let budget = 24;
    const probe = async (path: string) => {
      if (stop.signal.aborted || budget-- <= 0) return null;
      const base = new URL(baseUrl),
        url = new URL(path, base);
      if (
        url.protocol !== 'https:' ||
        url.origin !== base.origin ||
        url.username ||
        url.password ||
        url.port ||
        url.pathname.startsWith('/api/')
      )
        return null;
      if (validate && !(await validate(url.href))) return null;
      const res = await fetch(url, {
        headers: { Range: 'bytes=0-16383' },
        signal: stop.signal,
        redirect: 'error',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        cache: 'no-store',
      });
      const reader = res.body?.getReader();
      if (!reader) return null;
      try {
        if (!res.ok) return null;
        const head = new Uint8Array(16384);
        let n = 0;
        while (n < head.length) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const part = chunk.value.subarray(0, head.length - n);
          head.set(part, n);
          n += part.length;
        }
        return head.subarray(0, n);
      } finally {
        void reader.cancel().catch(() => undefined);
      }
    };
    const result = await Promise.race([
      invoke(type, text, baseUrl, stop.signal, probe),
      fallback,
    ]);
    if (
      typeof result !== 'string' ||
      !result.trimStart().startsWith('#EXTM3U') ||
      (text.includes('#EXTINF:') && !result.includes('#EXTINF:'))
    )
      return text;
    if (
      key &&
      !stop.signal.aborted &&
      result.length < text.length &&
      result.split('#EXTINF:').length < text.split('#EXTINF:').length
    ) {
      if (verified.size >= 12) verified.delete(verified.keys().next().value!);
      verified.set(key, {
        until: Date.now() + 30 * 60 * 1000,
        playlist: result,
      });
    }
    return result;
  } catch {
    return text;
  } finally {
    clearTimeout(deadline);
    parent?.removeEventListener('abort', cancel);
    cancel();
  }
}
