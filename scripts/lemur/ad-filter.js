// @lemur-verified-vod
// Paste the whole file into 自定义去广告 on the patched MoonTVPlus build.
// On older builds return the original string synchronously.
function filterAdsFromM3U8(type, text, baseUrl, signal, probe) {
  if (!probe) return text;
  if (!/^(rycj|如意资源|(?:www\.)?ryzyw\.com)(\+|$)/i.test(type)) {
    // Keep MoonTVPlus defaults for unrelated sources.
    const m3u8Content = text;
    const AD_KEYWORDS = [
      'sponsor',
      '/ad/',
      '/ads/',
      'advert',
      'advertisement',
      '/adjump',
      'redtraffic',
    ];

    // 默认规则：按关键字丢广告分段
    if (!m3u8Content) return '';

    const lines = m3u8Content.split('\n');
    const filteredLines = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];

      // #EXT-X-DISCONTINUITY 直接去掉
      if (line.includes('#EXT-X-DISCONTINUITY')) {
        i++;
        continue;
      }

      // #EXTINF 下一行是分段地址，命中广告关键字就把两行一起丢
      if (line.includes('#EXTINF:')) {
        if (i + 1 < lines.length) {
          const nextLine = lines[i + 1];
          const containsAdKeyword = AD_KEYWORDS.some((keyword) =>
            nextLine.toLowerCase().includes(keyword.toLowerCase())
          );
          if (containsAdKeyword) {
            i += 2;
            continue;
          }
        }
      }

      filteredLines.push(line);
      i++;
    }

    return filteredLines.join('\n');
  }
  if (
    !text.includes('#EXT-X-DISCONTINUITY') ||
    !text.trimEnd().endsWith('#EXT-X-ENDLIST')
  )
    return text;

  // Only plain, complete TS playlists. Leave keys, maps, byte ranges and live streams alone.
  const lines = text.trimEnd().split(/\r?\n/);
  const groups = [];
  let durations = [];
  let start = 0,
    time = 0,
    duration = 0,
    first = '',
    last = '',
    tail = 0;
  function close(end) {
    if (!first || duration) return false;
    const priority =
      durations.length >= 4 &&
      durations[durations.length - 1] < durations[0] &&
      durations.slice(0, -1).every((v) => v === durations[0]);
    durations = [];
    groups.push({ priority, start, end, time, first, last, tail });
    start = end;
    time = 0;
    first = '';
    return true;
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (line === '#EXT-X-DISCONTINUITY') {
      if (!groups.length && !first && !duration) continue;
      if (!close(i)) return text;
    } else if (line.startsWith('#EXTINF:')) {
      if (duration) return text;
      duration = Math.round(Number(line.slice(8).split(',')[0]) * 1000);
      if (!(duration > 0 && duration <= 120000)) return text;
    } else if (line.startsWith('#')) {
      if (
        !/^#(EXTM3U$|EXT-X-(ENDLIST$|VERSION:|MEDIA-SEQUENCE:|TARGETDURATION:|PLAYLIST-TYPE:VOD$))/.test(
          line
        )
      )
        return text;
    } else {
      if (!duration) return text;
      if (!first) first = line;
      last = line;
      tail = time;
      durations.push(duration);
      time += duration;
      duration = 0;
    }
  }
  if (!close(lines.length - 1) || groups.length < 3) return text;

  // Read AVC SPS geometry when available. Unsupported scaling matrices are inconclusive.
  function geometry(bytes) {
    try {
      const bits = Array.from(bytes).filter(
        (v, i) => !(v === 3 && bytes[i - 1] === 0 && bytes[i - 2] === 0)
      );
      let pos = 0;
      function read(n) {
        if (pos + n > bits.length * 8) throw Error();
        let v = 0;
        while (n--) {
          v = v * 2 + ((bits[pos >> 3] >> (7 - (pos % 8))) & 1);
          pos++;
        }
        return v;
      }
      function ue() {
        let k = 0;
        while (!read(1)) if (++k > 20) throw Error();
        return 2 ** k - 1 + read(k);
      }
      const profile = read(8);
      read(16);
      ue();
      let chroma = 1;
      if (
        [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(
          profile
        )
      ) {
        chroma = ue();
        if (chroma === 3 && read(1)) chroma = 0;
        ue();
        ue();
        read(1);
        if (read(1)) return null;
      }
      ue();
      const order = ue();
      if (order === 0) ue();
      if (order === 1) {
        read(1);
        ue();
        ue();
        let count = ue();
        while (count--) ue();
      }
      ue();
      read(1);
      let w = 16 * (ue() + 1),
        h = 16 * (ue() + 1);
      const frame = read(1);
      h *= 2 - frame;
      if (!frame) read(1);
      read(1);
      if (read(1)) {
        w -= (ue() + ue()) * ([1, 2].includes(chroma) ? 2 : 1);
        h -= (ue() + ue()) * (chroma === 1 ? 2 : 1) * (2 - frame);
      }
      return w + 'x' + h;
    } catch {
      return null;
    }
  }
  function decode(b) {
    if (!b) return null;
    for (let i = 0; i + 188 < b.length; i++) {
      if (
        b[i] !== 71 ||
        b[i + 188] !== 71 ||
        !(b[i + 1] & 64) ||
        !(b[i + 3] & 16)
      )
        continue;
      const j = i + 4 + (b[i + 3] & 32 ? 1 + b[i + 4] : 0);
      if (
        j + 14 > i + 188 ||
        b[j] ||
        b[j + 1] ||
        b[j + 2] !== 1 ||
        (b[j + 3] & 240) !== 224 ||
        !(b[j + 7] & 128)
      )
        continue;
      const pts =
        ((b[j + 9] & 14) * 536870912 +
          b[j + 10] * 4194304 +
          (b[j + 11] >> 1) * 32768 +
          b[j + 12] * 128 +
          (b[j + 13] >> 1)) /
        90;
      let size = null;
      for (let p = j + 9 + b[j + 8]; p < i + 184; p++) {
        if (!b[p] && !b[p + 1] && b[p + 2] === 1 && b[p + 3] === 103) {
          size = geometry(b.subarray(p + 4, i + 188));
          break;
        }
      }
      return { pts, size };
    }
    return null;
  }
  const candidates = [];
  for (let i = 1; i < groups.length - 1; i++) {
    let length = 0;
    for (let j = i; j <= i + 1 && j < groups.length - 1; j++) {
      if (groups[j].time < 3000) break;
      length += groups[j].time;
      if (length >= 8000 && length <= 60000) candidates.push({ i, j });
    }
  }
  if (!candidates.length) return text;
  // Prioritize the short-tail pattern, but require independent PTS verification.
  const priority = candidates.filter(
    ({ i, j }) => i === j && groups[i].priority
  );
  if (priority.length && priority.length <= 6)
    candidates.splice(0, candidates.length, ...priority);
  else candidates.splice(12);
  const cache = new Map();
  function head(url) {
    if (!cache.has(url))
      cache.set(
        url,
        probe(url)
          .then(decode)
          .catch(() => null)
      );
    return cache.get(url);
  }
  const matches = (a, b) => !a.size || !b.size || a.size === b.size;
  const drop = new Set();
  async function worker() {
    while (candidates.length && !signal.aborted) {
      const { i, j } = candidates.shift();
      if (groups[i].priority) {
        head(groups[i - 1].first);
        head(groups[j + 1].first);
        head(groups[i].last);
      }
      const ad = await head(groups[i].first);
      if (!ad || ad.pts > 3000) continue;
      const prev = await head(groups[i - 1].first);
      if (!prev || prev.pts < 5000) continue;
      const after = await head(groups[j + 1].first);
      if (
        !after ||
        !matches(prev, after) ||
        Math.abs(after.pts - prev.pts - groups[i - 1].time) > 200
      )
        continue;
      let elapsed = 0,
        valid = true;
      for (let k = i; k <= j; k++) {
        const g = groups[k],
          a = await head(g.first),
          b = await head(g.last);
        if (
          !a ||
          !b ||
          Math.abs(a.pts - ad.pts - elapsed) > 250 ||
          Math.abs(b.pts - a.pts - g.tail) > 250 ||
          !matches(a, b)
        ) {
          valid = false;
          break;
        }
        elapsed += g.time;
      }
      if (valid) for (let k = i; k <= j; k++) drop.add(k);
    }
  }
  return Promise.all([worker(), worker(), worker(), worker()]).then(() => {
    const total = groups.reduce((s, g) => s + g.time, 0);
    if (
      !drop.size ||
      Array.from(drop).reduce((s, k) => s + groups[k].time, 0) > total / 10
    )
      return text;
    return (
      groups
        .flatMap((g, k) => (drop.has(k) ? [] : lines.slice(g.start, g.end)))
        .join('\n') + '\n#EXT-X-ENDLIST\n'
    );
  });
}
