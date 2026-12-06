import { sendToBackground, type SettingsChange } from '../../src/shared/messages';

let writes = Promise.resolve();

/** Preserve the order of edits from this page and let engine actions await their commit. */
export function saveChange(change: SettingsChange): Promise<void> {
  const write = writes.then(async () => {
    const saved = await sendToBackground<'settings/update'>({ type: 'settings/update', change });
    if (!saved?.ok) throw new Error('Couldn’t save settings.');
  });
  writes = write.catch(() => {});
  return write;
}

export const waitForSettings = () => writes;
