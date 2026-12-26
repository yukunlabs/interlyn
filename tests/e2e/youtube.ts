/** A stand-in for YouTube's watch page: its player loads captions the way the real one does. */
import type { BrowserContext, Page, Route } from '@playwright/test';

export const YOUTUBE = 'https://www.youtube.com';

/** Silence, two minutes long, that a <video> can play and seek. */
function silence(seconds: number): Buffer {
  const rate = 8_000;
  const data = Buffer.alloc(rate * seconds, 128);
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

/** Answers a request for a part of a file: without this, Chrome cannot seek in it. */
function fulfillRange(route: Route, file: Buffer) {
  const from = Number(/bytes=(\d+)-/.exec(route.request().headers()['range'] ?? '')?.[1] ?? 0);
  return route.fulfill({
    status: 206,
    contentType: 'audio/wav',
    headers: {
      'accept-ranges': 'bytes',
      'content-range': `bytes ${from}-${file.length - 1}/${file.length}`,
    },
    body: file.subarray(from),
  });
}

const LINES: Record<string, string[]> = {
  bakery: ['The bakery opens at', 'six. Bread sells out', 'by nine every day.'],
  talk: ['A talk has many translations.', 'This one was written by hand.'],
  garden: ['The garden needs water.', 'Rain comes in April.', 'Then the roses bloom.'],
};

const captions = (video: string) =>
  JSON.stringify({
    events: (LINES[video] ?? []).map((line, i) => ({
      tStartMs: i * 4_000,
      dDurationMs: 4_000,
      segs: line.split(' ').map((word, j) => ({
        utf8: j === 0 ? word : ` ${word}`,
        tOffsetMs: j * 800,
      })),
    })),
  });

const PAGE = `<!doctype html><html lang="en"><title>Watch</title>
<style>#movie_player{position:relative;width:960px;height:540px;background:#234}</style>
<div id="movie_player" class="html5-video-player">
  <video src="/silence.wav" preload="auto" muted></video>
  <div class="ytp-caption-window-container">native captions</div>
  <div class="ytp-right-controls-left" style="position:absolute;right:20px;bottom:0"><button class="ytp-subtitles-button ytp-button">CC</button></div>
</div>
<script>
  const player = document.querySelector('#movie_player');
  let track = {};
  window.requested = [];
  window.clicks = window.menus = 0;
  player.addEventListener('click', (e) => { if (!e.target.closest('button')) window.clicks++; });
  player.addEventListener('contextmenu', () => window.menus++);
  const id = () => new URLSearchParams(location.search).get('v');
  // Written captions are listed in alphabetical order, whatever is spoken.
  const tracks = () => id() === 'silent' ? [] : id() === 'talk'
    ? [{ languageCode: 'ar' }, { languageCode: 'en' }, { languageCode: 'zh' }]
    : [{ languageCode: 'de', kind: 'asr' }, { languageCode: 'en', kind: 'asr' }];
  player.getPlayerResponse = () => ({
    videoDetails: { videoId: id(), title: 'About ' + id(), shortDescription: 'A short film',
      ...(id() === 'broadcast' ? { isLive: true } : {}) },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: tracks(),
      audioTracks: [{ defaultCaptionTrackIndex: 1 }], defaultAudioTrackIndex: 0 } } });
  // The player does not know the language of the voice at first, and never says it of a video
  // with one voice.
  const ready = performance.now() + 1500;
  player.getAudioTrack = () => ({ getLanguageInfo: () => ({
    getId: () => (performance.now() < ready || id() === 'talk' ? 'und' : 'en-US.4') }) });
  player.isSubtitlesOn = () => !!track.languageCode;
  player.loadModule = () => {};
  player.getOption = () => track;
  player.setOption = (module, name, value) => {
    track = value;
    if (!value.languageCode) return;
    window.requested.push(value.languageCode);
    const xhr = new XMLHttpRequest();
    xhr.open('GET', '/api/timedtext?v=' + id() + '&lang=' + value.languageCode +
      (value.kind ? '&kind=' + value.kind : '') + '&pot=x&fmt=json3');
    xhr.send();
  };
  // Captions that are on stay on for the next video.
  window.goTo = (video) => { history.pushState({}, '', '/watch?v=' + video); };
  window.track = () => track;
</script></html>`;

export async function openYouTube(context: BrowserContext, video: string): Promise<Page> {
  const page = await context.newPage();
  await page.route(`${YOUTUBE}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/silence.wav') return fulfillRange(route, silence(120));
    if (url.searchParams.get('v')?.startsWith('stuck') && url.pathname === '/api/timedtext') return; // never answered
    if (url.pathname === '/api/timedtext')
      return route.fulfill({
        contentType: 'application/json',
        body: captions(url.searchParams.get('v') ?? ''),
      });
    return route.fulfill({ contentType: 'text/html', body: PAGE });
  });
  await page.goto(`${YOUTUBE}/watch?v=${video}`);
  return page;
}

export const seek = (page: Page, seconds: number) =>
  page.evaluate((time) => {
    document.querySelector('video')!.currentTime = time;
  }, seconds);
