'use strict';

/**
 * API Key authentication middleware.
 *
 * Reads expected key(s) from API_KEYS env var (comma-separated).
 * Clients must send:   Authorization: Bearer <api-key>
 *                  or  X-API-Key: <api-key>
 *
 * Set AUTH_DISABLED=true (dev only) to bypass auth entirely.
 * Set AUTH_REQUIRED=false to make auth optional (logs warning).
 *
 * For JWT-based auth, replace the key comparison with a jwt.verify() call.
 */

const logger = require('../utils/logger');

const AUTH_DISABLED = process.env.AUTH_DISABLED === 'true';
const RAW_KEYS = process.env.API_KEYS || '';

const VALID_KEYS = new Set(
  RAW_KEYS.split(',')
    .map(k => k.trim())
    .filter(Boolean)
);

if (!AUTH_DISABLED && VALID_KEYS.size === 0) {
  logger.warn('No API_KEYS configured — all authenticated requests will be rejected. Set AUTH_DISABLED=true for local dev.');
}

function authenticate(req, res, next) {
  if (AUTH_DISABLED) {
    logger.debug('Auth bypassed (AUTH_DISABLED=true)');
    return next();
  }

  const authHeader = req.headers['authorization'] || '';
  const apiKeyHeader = req.headers['x-api-key'] || '';

  let providedKey = '';
  if (authHeader.startsWith('Bearer ')) {
    providedKey = authHeader.slice(7).trim();
  } else if (apiKeyHeader) {
    providedKey = apiKeyHeader.trim();
  }

  if (!providedKey) {
    return res.status(401).json({ success: false, error: 'Missing authentication. Provide Authorization: Bearer <key> or X-API-Key: <key>' });
  }

  if (!VALID_KEYS.has(providedKey)) {
    logger.warn({ ip: req.ip }, 'Invalid API key attempt');
    return res.status(403).json({ success: false, error: 'Invalid API key' });
  }

  next();
}

module.exports = authenticate;
