'use strict';

/**
 * Chunk-upload session store.
 *
 * Automatically uses Redis when REDIS_URL is set, falls back to in-memory Map.
 *
 * Redis mode  → supports multi-instance / clustered deployments (recommended for prod).
 * Memory mode → single-process only; sessions lost on restart.
 *
 * Both modes expose the same async API so the rest of the code is unchanged.
 *
 * TTL: sessions are auto-expired after CHUNK_SESSION_TTL_SEC (default 3600 = 1 hr).
 */

const logger = require('../utils/logger');

const TTL_SEC = parseInt(process.env.CHUNK_SESSION_TTL_SEC) || 3600;

// ── Memory store (default) ─────────────────────────────────────────────────

class MemoryChunkStore {
  constructor() {
    this._map = new Map();
    logger.info('ChunkStore: using in-memory store (single-process only)');
  }

  async get(uploadId) {
    return this._map.get(uploadId) || null;
  }

  async set(uploadId, data) {
    this._map.set(uploadId, data);
    // Simulate TTL with a one-shot timer
    setTimeout(() => this._map.delete(uploadId), TTL_SEC * 1000);
  }

  async delete(uploadId) {
    this._map.delete(uploadId);
  }

  async has(uploadId) {
    return this._map.has(uploadId);
  }
}

// ── Redis store ────────────────────────────────────────────────────────────

class RedisChunkStore {
  constructor(redisClient) {
    this._client = redisClient;
    logger.info('ChunkStore: using Redis store');
  }

  _key(uploadId) { return `upload:chunk:${uploadId}`; }

  async get(uploadId) {
    const raw = await this._client.get(this._key(uploadId));
    return raw ? JSON.parse(raw) : null;
  }

  async set(uploadId, data) {
    await this._client.set(this._key(uploadId), JSON.stringify(data), { EX: TTL_SEC });
  }

  async delete(uploadId) {
    await this._client.del(this._key(uploadId));
  }

  async has(uploadId) {
    const count = await this._client.exists(this._key(uploadId));
    return count > 0;
  }
}

// ── Factory ────────────────────────────────────────────────────────────────

async function createChunkStore() {
  const redisUrl = process.env.REDIS_URL;

  if (redisUrl) {
    try {
      const { createClient } = require('redis');
      const client = createClient({ url: redisUrl });
      client.on('error', err => logger.error({ err: err.message }, 'Redis error'));
      await client.connect();
      logger.info({ redisUrl }, 'Connected to Redis');
      return new RedisChunkStore(client);
    } catch (err) {
      logger.warn({ err: err.message }, 'Redis connection failed — falling back to in-memory store');
    }
  }

  return new MemoryChunkStore();
}

module.exports = { createChunkStore };
