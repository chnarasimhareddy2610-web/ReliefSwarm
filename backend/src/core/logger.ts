type Level = 'debug' | 'info' | 'warn' | 'error';
type Fields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: Fields): void;
  info(message: string, fields?: Fields): void;
  warn(message: string, fields?: Fields): void;
  error(message: string, fields?: Fields): void;
}

const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

/** Field names whose values must never reach the logs. */
const REDACT = /key|token|secret|password|authorization/i;

function redact(fields: Fields): Fields {
  const out: Fields = {};
  for (const [name, value] of Object.entries(fields)) out[name] = REDACT.test(name) ? '[redacted]' : value;
  return out;
}

/** Structured one-line JSON logs (Cloud Logging parses these natively). */
export function createLogger(minLevel: Level = 'info'): Logger {
  const write = (level: Level, message: string, fields: Fields = {}) => {
    if (ORDER[level] < ORDER[minLevel]) return;
    const line = JSON.stringify({ severity: level.toUpperCase(), time: new Date().toISOString(), message, ...redact(fields) });
    if (level === 'error') console.error(line);
    else if (level === 'warn') console.warn(line);
    else console.info(line);
  };
  return {
    debug: (m, f) => write('debug', m, f),
    info: (m, f) => write('info', m, f),
    warn: (m, f) => write('warn', m, f),
    error: (m, f) => write('error', m, f),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
