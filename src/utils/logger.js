'use strict';

/**
 * Structured logger using pino.
 * Falls back to console if pino is unavailable (e.g. during tests without deps installed).
 */

let pino;
try { pino = require('pino'); } catch { pino = null; }

const LOG_LEVEL = process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug');

const logger = pino
  ? pino({
      level: LOG_LEVEL,
      transport:
        process.env.NODE_ENV !== 'production'
          ? { target: 'pino-pretty', options: { colorize: true } }
          : undefined,
    })
  : {
      info:  (...a) => console.log('[INFO]',   ...a),
      warn:  (...a) => console.warn('[WARN]',  ...a),
      error: (...a) => console.error('[ERROR]', ...a),
      debug: (...a) => console.debug('[DEBUG]', ...a),
      child: () => logger,
    };

module.exports = logger;
