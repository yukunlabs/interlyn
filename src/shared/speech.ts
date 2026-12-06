/**
 * Spoken pronunciation uses the browser or system voice selected for the requested accent.
 * Used by the dictionary bubble and the vocabulary book.
 */

export type Accent = 'en-GB' | 'en-US';

export function speak(win: Window, text: string, lang: Accent): void {
  const synth = win.speechSynthesis;
  if (!synth) return;
  synth.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = lang;
  utterance.rate = 0.9;
  const voice = synth.getVoices().find((v) => v.lang === lang);
  if (voice) utterance.voice = voice;
  synth.speak(utterance);
}
