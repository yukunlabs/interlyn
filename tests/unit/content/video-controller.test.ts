import { afterEach, describe, expect, it, vi } from 'vitest';

import { createVideoController } from '../../../src/content/video/video-controller';
import { PLAYER_ASK } from '../../../src/shared/video-player';

const settings = vi.hoisted(() => ({ changed: () => {} }));
vi.mock('../../../src/shared/messages', () => ({
  sendContentRequest: ({ type }: { type: string }) =>
    Promise.resolve(
      type === 'video/config'
        ? { button: true, on: true, targetLang: 'zh-CN', learning: false, font: 'standard' }
        : { ok: true },
    ),
  onVideoSettingsChanged: (receive: () => void) => {
    settings.changed = receive;
    return () => {};
  },
  connectVideo: () => {
    throw new Error('nothing is translated here');
  },
}));

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('video controller', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reads nothing for a tab that nobody sees, until it is seen', async () => {
    window.history.replaceState({}, '', '/watch?v=abc');
    const player = document.createElement('div');
    player.id = 'movie_player';
    const captions = document.createElement('button');
    captions.className = 'ytp-subtitles-button';
    player.append(document.createElement('video'), captions);
    document.body.append(player);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    const asked: unknown[] = [];
    document.addEventListener(PLAYER_ASK, (event) => asked.push((event as CustomEvent).detail));
    const controller = createVideoController({
      doc: document,
      log: { info: () => {}, warn: () => {} },
      isValid: () => true,
    });

    controller.start();
    await settle();
    settings.changed();
    await settle();
    expect(asked).toEqual([]);

    hidden.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('"videoId":"abc"');
    controller.stop();
  });
});
