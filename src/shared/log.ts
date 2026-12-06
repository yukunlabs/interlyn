/** Log identifiers, counts and timings. Page text and credentials must stay out of logs. */

export type LogScope = 'bg' | 'content' | 'popup';

export interface Logger {
  info(message: string, details?: Record<string, unknown>): void;
  warn(message: string, details?: Record<string, unknown>): void;
}

/**
 * One plain string per entry: chrome://extensions → Errors shows console arguments as text, so
 * a details object would read "[object Object]" there.
 */
function formatLog(prefix: string, message: string, details?: Record<string, unknown>) {
  if (!details) return `${prefix} ${message}`;
  let json: string;
  try {
    json = JSON.stringify(details);
  } catch {
    json = '{…}';
  }
  return `${prefix} ${message} ${json}`;
}

export function createLogger(scope: LogScope): Logger {
  const prefix = `[interlyn:${scope}]`;
  // In web pages, routine messages go to the "Verbose" level (hidden by default in DevTools):
  // the reader's console stays clean, the messages are still there when debugging.
  const routine = scope === 'content' ? console.debug : console.info;
  return {
    info(message, details) {
      routine(formatLog(prefix, message, details));
    },
    warn(message, details) {
      console.warn(formatLog(prefix, message, details));
    },
  };
}
