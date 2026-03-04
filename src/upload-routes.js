'use strict';

const express = require('express');
const multer  = require('multer');
const path    = require('path');
const fs      = require('fs').promises;

const logger  = require('./utils/logger');
const authenticate = require('./middleware/auth');
const { uploadLimiter, initLimiter } = require('./middleware/rateLimiter');
const { scan: virusScan } = require('./utils/virusScanner');

/**
 * Factory: returns a configured Express router.
 * Accepts the shared UploadService and ChunkStore instances.
 */
module.exports = function createUploadRoutes(uploadService, chunkStore) {
  const router = express.Router();
  const upload = uploadService.createUploadMiddleware();

  // ── Health ───────────────────────────────────────────────────────────────

  router.get('/health', (req, res) => {
    res.json({
      status: 'ok',
      service: 'upload-api',
      timestamp: new Date().toISOString(),
      limits: {
        maxFileSizeMB: uploadService.config.maxFileSize / (1024 * 1024),
        maxFiles:      uploadService.config.maxFiles,
        chunkSizeMB:   uploadService.config.chunkSize  / (1024 * 1024),
      },
    });
  });

  // ── Single upload ────────────────────────────────────────────────────────

  router.post('/upload/single', authenticate, uploadLimiter, upload.single('file'), async (req, res) => {
    if (!req.file) {
      logger.warn({ 
        body: Object.keys(req.body), 
        files: req.files,
        headers: req.headers['content-type']
      }, 'No file in request');
      return res.status(400).json({ success: false, error: 'No file uploaded. Ensure field name is "file" and file type is allowed.' });
    }
    try {
      const uploadId = req.uploadId || uploadService.generateUploadId();
      const result   = await uploadService.processSingleUpload(req.file, uploadId);
      res.status(201).json({ success: true, data: result });
    } catch (err) {
      const status = err.message.startsWith('File rejected') ? 422 : 500;
      res.status(status).json({ success: false, error: err.message });
    }
  });

  // ── Batch upload ─────────────────────────────────────────────────────────

  router.post('/upload/batch', authenticate, uploadLimiter, upload.array('files', uploadService.config.maxFiles), async (req, res) => {
    if (!req.files?.length) {
      return res.status(400).json({ success: false, error: 'No files uploaded' });
    }
    try {
      const uploadId = req.uploadId || uploadService.generateUploadId();
      const results  = await uploadService.processBatchUpload(req.files, uploadId);
      res.status(201).json({ success: true, data: results });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── Upload status ────────────────────────────────────────────────────────

  router.get('/upload/status/:uploadId', authenticate, (req, res) => {
    const status = uploadService.getUploadStatus(req.params.uploadId);
    res.json({ success: true, data: status });
  });

  // ── List uploaded files (requires S3 integration) ────────────────────────

  router.get('/files', authenticate, async (req, res) => {
    try {
      // Check if S3 storage is enabled
      if (!uploadService.s3Storage) {
        return res.status(501).json({ 
          success: false, 
          error: 'File listing requires S3 storage. Set USE_S3_STORAGE=true and configure AWS credentials.' 
        });
      }

      const { prefix = '', limit = 100, token } = req.query;
      const maxKeys = Math.min(parseInt(limit) || 100, 1000);

      const result = await uploadService.s3Storage.listFiles(prefix, maxKeys, token);
      
      res.json({
        success: true,
        data: {
          files: result.files.map(f => ({
            name: path.basename(f.key),
            key: f.key,
            size: f.size,
            uploadedAt: f.lastModified,
            category: f.key.split('/')[0] || 'unknown'
          })),
          nextToken: result.nextToken,
          hasMore: result.isTruncated
        }
      });
    } catch (err) {
      logger.error({ err: err.message }, 'Failed to list files');
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── Get presigned URL for file download ──────────────────────────────────

  router.get('/files/:key(*)/url', authenticate, async (req, res) => {
    try {
      if (!uploadService.s3Storage) {
        return res.status(501).json({ 
          success: false, 
          error: 'Presigned URLs require S3 storage. Set USE_S3_STORAGE=true and configure AWS credentials.' 
        });
      }

      const key = req.params.key;
      const expiresIn = parseInt(req.query.expiresIn) || 3600; // Default 1 hour

      // Validate key exists
      const exists = await uploadService.s3Storage.fileExists(key);
      if (!exists) {
        return res.status(404).json({ success: false, error: 'File not found' });
      }

      const url = await uploadService.s3Storage.getPresignedUrl(key, expiresIn);
      
      res.json({
        success: true,
        data: {
          url,
          expiresIn,
          expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString()
        }
      });
    } catch (err) {
      logger.error({ err: err.message, key: req.params.key }, 'Failed to generate presigned URL');
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── Chunked upload: Init ─────────────────────────────────────────────────

  router.post('/upload/chunked/init', authenticate, initLimiter, express.json(), async (req, res) => {
    const { filename, fileSize, mimeType, totalChunks } = req.body || {};

    if (!filename || !fileSize || !mimeType || !totalChunks) {
      return res.status(400).json({
        success: false,
        error: 'Missing required fields: filename, fileSize, mimeType, totalChunks',
      });
    }
    if (!uploadService.validateFileType(mimeType)) {
      return res.status(400).json({ success: false, error: `File type not allowed: ${mimeType}` });
    }

    const totalChunksInt = parseInt(totalChunks, 10);
    if (!Number.isInteger(totalChunksInt) || totalChunksInt < 1) {
      return res.status(400).json({ success: false, error: 'totalChunks must be a positive integer' });
    }

    const fileSizeInt = parseInt(fileSize, 10);
    if (!Number.isInteger(fileSizeInt) || fileSizeInt < 1) {
      return res.status(400).json({ success: false, error: 'fileSize must be a positive integer' });
    }

    try {
      const uploadId = uploadService.generateUploadId();
      await chunkStore.set(uploadId, {
        uploadId,
        filename,
        fileSize: fileSizeInt,
        mimeType,
        totalChunks: totalChunksInt,
        uploadedChunks: [],
        status: 'initialized',
        createdAt: new Date().toISOString(),
      });

      logger.info({ uploadId, filename, fileSize, totalChunks }, 'Chunked upload initialized');
      res.status(201).json({ success: true, data: { uploadId, message: 'Upload session initialized' } });
    } catch (err) {
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── Chunked upload: Upload chunk ─────────────────────────────────────────

  router.post(
    '/upload/chunked/:uploadId/chunk/:chunkIndex',
    authenticate,
    uploadLimiter,
    upload.single('chunk'),
    async (req, res) => {
      const { uploadId } = req.params;
      const chunkIndex   = parseInt(req.params.chunkIndex, 10);
      const log = logger.child({ uploadId, chunkIndex });

      const session = await chunkStore.get(uploadId);
      if (!session) {
        return res.status(404).json({ success: false, error: 'Upload session not found or expired' });
      }
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
        return res.status(400).json({
          success: false,
          error: `chunkIndex must be 0 – ${session.totalChunks - 1}`,
        });
      }
      if (!req.file) {
        return res.status(400).json({ success: false, error: 'No chunk data in request' });
      }

      // Idempotent: if this chunk was already received, just acknowledge
      if (session.uploadedChunks.some(c => c.index === chunkIndex)) {
        return res.json({
          success: true,
          data: {
            uploadId, chunkIndex,
            uploadedChunks: session.uploadedChunks.length,
            totalChunks:    session.totalChunks,
            note: 'chunk already received',
          },
        });
      }

      try {
        session.uploadedChunks.push({
          index:      chunkIndex,
          size:       req.file.size,
          path:       req.file.path,
          uploadedAt: new Date().toISOString(),
        });
        session.uploadedChunks.sort((a, b) => a.index - b.index);
        await chunkStore.set(uploadId, session);

        log.debug({ received: session.uploadedChunks.length, total: session.totalChunks }, 'Chunk received');

        res.json({
          success: true,
          data: {
            uploadId, chunkIndex,
            uploadedChunks: session.uploadedChunks.length,
            totalChunks:    session.totalChunks,
          },
        });
      } catch (err) {
        res.status(500).json({ success: false, error: err.message });
      }
    }
  );

  // ── Chunked upload: Complete ─────────────────────────────────────────────

  router.post('/upload/chunked/:uploadId/complete', authenticate, uploadLimiter, async (req, res) => {
    const { uploadId } = req.params;
    const log = logger.child({ uploadId });

    const session = await chunkStore.get(uploadId);
    if (!session) {
      return res.status(404).json({ success: false, error: 'Upload session not found or expired' });
    }

    if (session.uploadedChunks.length !== session.totalChunks) {
      const missing = Array.from({ length: session.totalChunks }, (_, i) => i)
        .filter(i => !session.uploadedChunks.some(c => c.index === i));
      return res.status(400).json({
        success: false,
        error: 'Not all chunks uploaded',
        uploaded: session.uploadedChunks.length,
        total:    session.totalChunks,
        missingChunks: missing,
      });
    }

    try {
      const category  = uploadService.getFileCategory(session.mimeType);
      const finalDir  = path.join(uploadService.config.uploadDir, category);
      await fs.mkdir(finalDir, { recursive: true });

      const safeName  = path.basename(session.filename).replace(/[^a-zA-Z0-9._-]/g, '_');
      const finalPath = path.join(finalDir, `${uploadId}-${safeName}`);

      await uploadService.mergeChunks(session.uploadedChunks, finalPath);

      // Virus-scan the assembled file
      const scanResult = await virusScan(finalPath);
      if (!scanResult.clean) {
        await fs.unlink(finalPath).catch(() => {});
        await chunkStore.delete(uploadId);
        log.warn({ viruses: scanResult.viruses }, 'Infected chunked file rejected');
        return res.status(422).json({
          success: false,
          error: `File rejected: infected with ${scanResult.viruses.join(', ')}`,
        });
      }

      session.status      = 'completed';
      session.finalPath   = finalPath;
      session.completedAt = new Date().toISOString();
      await chunkStore.set(uploadId, session);

      // Clean up session after 60 s (gives client time to poll status)
      setTimeout(() => chunkStore.delete(uploadId), 60_000);

      log.info({ finalPath }, 'Chunked upload complete');
      res.json({
        success: true,
        data: {
          uploadId,
          filename:  session.filename,
          finalPath,
          fileSize:  session.fileSize,
          status:    'completed',
          category,
        },
      });
    } catch (err) {
      log.error({ err: err.message }, 'Failed to complete chunked upload');
      res.status(500).json({ success: false, error: err.message });
    }
  });

  // ── Chunked upload: Status (for resume) ─────────────────────────────────

  router.get('/upload/chunked/:uploadId/status', authenticate, async (req, res) => {
    const session = await chunkStore.get(req.params.uploadId);
    if (!session) {
      return res.status(404).json({ success: false, error: 'Upload session not found or expired' });
    }

    const uploadedIndexes = session.uploadedChunks.map(c => c.index);
    const missingChunks   = Array.from({ length: session.totalChunks }, (_, i) => i)
      .filter(i => !uploadedIndexes.includes(i));

    res.json({
      success: true,
      data: {
        uploadId:            session.uploadId,
        status:              session.status,
        filename:            session.filename,
        totalChunks:         session.totalChunks,
        uploadedChunks:      session.uploadedChunks.length,
        uploadedChunkIndexes: uploadedIndexes,
        missingChunks,
        progress:            `${((session.uploadedChunks.length / session.totalChunks) * 100).toFixed(1)}%`,
      },
    });
  });

  // ── Multer / validation error handler ───────────────────────────────────

  router.use((err, req, res, next) => {
    logger.warn({ err: err.message }, 'Upload route error');

    if (err instanceof multer.MulterError) {
      const map = {
        LIMIT_FILE_SIZE:  { status: 413, message: `File too large. Max: ${uploadService.config.maxFileSize / (1024 * 1024)} MB` },
        LIMIT_FILE_COUNT: { status: 400, message: `Too many files. Max: ${uploadService.config.maxFiles}` },
        LIMIT_UNEXPECTED_FILE: { status: 400, message: 'Unexpected field name in form data' },
      };
      const mapped = map[err.code];
      return res.status(mapped?.status || 400).json({ success: false, error: mapped?.message || err.message });
    }

    if (err.message?.startsWith('File type not allowed')) {
      return res.status(415).json({ success: false, error: err.message });
    }

    res.status(500).json({ success: false, error: err.message || 'Upload failed' });
  });

  return router;
};
