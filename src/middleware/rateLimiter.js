'use strict';

const rateLimit = require('express-rate-limit');

/**
 * Rate limiters.
 *
 * uploadLimiter  — applied to all upload routes  (default: 100 req / 15 min / IP)
 * initLimiter    — applied to chunked init only   (default: 30 req / 15 min / IP)
 *                  prevents session flood attacks
 */

const windowMs = parseInt(process.env.RATE_LIMIT_WINDOW_MS)   || 15 * 60 * 1000;
const maxReqs  = parseInt(process.env.RATE_LIMIT_MAX_REQUESTS) || 100;
const maxInits = parseInt(process.env.RATE_LIMIT_MAX_INITS)    || 30;

const uploadLimiter = rateLimit({
  windowMs,
  max: maxReqs,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many upload requests — please slow down.' },
});

const initLimiter = rateLimit({
  windowMs,
  max: maxInits,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many upload sessions initiated.' },
});

const maxDownloads = parseInt(process.env.RATE_LIMIT_MAX_DOWNLOADS) || 200;

const downloadLimiter = rateLimit({
  windowMs,
  max: maxDownloads,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many download requests — please slow down.' },
});

module.exports = { uploadLimiter, initLimiter, downloadLimiter };
