'use strict';

const multer  = require('multer');
const path    = require('path');
const fs      = require('fs').promises;
const { createWriteStream, createReadStream } = require('fs');
const crypto  = require('crypto');
const { EventEmitter } = require('events');
const { pipeline } = require('stream/promises');

const logger = require('./utils/logger');
const { scan: virusScan } = require('./utils/virusScanner');

// Conditionally load S3 storage if enabled
let S3Storage = null;
if (process.env.USE_S3_STORAGE === 'true') {
  S3Storage = require('./storage/s3Storage');
}

// ── Config ─────────────────────────────────────────────────────────────────

const DEFAULT_CONFIG = {
  maxFileSize: parseInt(process.env.MAX_FILE_SIZE) || 100 * 1024 * 1024, // 100 MB
  maxFiles:    parseInt(process.env.MAX_FILES)     || 10,
  chunkSize:   parseInt(process.env.CHUNK_SIZE)    || 5  * 1024 * 1024,  // 5 MB
  uploadDir:   process.env.UPLOAD_DIR              || './uploads',
  tempDir:     process.env.TEMP_DIR                || './uploads/temp',
  maxRetries:  parseInt(process.env.MAX_RETRIES)   || 3,
  retryDelay:  parseInt(process.env.RETRY_DELAY_MS)|| 1000,

  /**
   * Allowed MIME types by category.
   *
   * SECURITY NOTES:
   *  - Executables (.exe, .bat, .sh, .ps1) are intentionally excluded.
   *  - SVG can contain embedded JS — sanitize before serving (use svg-sanitizer).
   *  - Archives (ZIP/RAR) can contain malicious files — scan with ClamAV.
   *  - If you need to allow a new type, add it here; do NOT use a wildcard.
   */
  allowedMimeTypes: {
    image: [
      'image/jpeg', 'image/png', 'image/gif', 'image/webp',
      'image/svg+xml',  // ⚠ sanitize before serving
      'image/tiff', 'image/bmp',
    ],
    video: [
      'video/mp4', 'video/quicktime', 'video/x-msvideo',
      'video/webm', 'video/x-matroska', 'video/mpeg',
    ],
    audio: [
      'audio/mpeg', 'audio/wav', 'audio/ogg',
      'audio/webm', 'audio/aac', 'audio/flac',
    ],
    document: [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'application/vnd.oasis.opendocument.text',
    ],
    spreadsheet: [
      'text/csv',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.oasis.opendocument.spreadsheet',
    ],
    archive: [
      // ⚠ always virus-scan archives before processing contents
      'application/zip',
      'application/x-tar',
      'application/gzip',
      'application/x-7z-compressed',
      'application/x-rar-compressed',
      'application/x-bzip2',
    ],
    text: [
      'text/plain', 'text/html', 'text/xml',
      'application/json', 'application/xml', 'text/markdown',
      'application/octet-stream',  // fallback for unknown text files
    ],
  },
};

// ── UploadService ──────────────────────────────────────────────────────────

class UploadService extends EventEmitter {
  constructor(config = {}) {
    super();
    this.config = { ...DEFAULT_CONFIG, ...config };
    
    // Initialize S3 storage if enabled
    if (process.env.USE_S3_STORAGE === 'true' && S3Storage) {
      this.s3Storage = new S3Storage({
        bucket: process.env.AWS_S3_BUCKET,
        region: process.env.AWS_REGION,
      });
      logger.info('S3 storage enabled');
    } else {
      this.s3Storage = null;
      logger.info('Local filesystem storage enabled');
    }
    
    this._ready = this._init();
  }

  async _init() {
    await fs.mkdir(this.config.uploadDir, { recursive: true });
    await fs.mkdir(this.config.tempDir,   { recursive: true });
  }

  // ── Multer setup ───────────────────────────────────────────────────────

  createUploadMiddleware() {
    return multer({
      storage: multer.diskStorage({
        destination: async (req, file, cb) => {
          const uploadId = req.uploadId || this.generateUploadId();
          req.uploadId   = uploadId;
          const tmpPath  = path.join(this.config.tempDir, uploadId);
          await fs.mkdir(tmpPath, { recursive: true });
          cb(null, tmpPath);
        },
        filename: (req, file, cb) => {
          const uid          = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
          const sanitized    = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
          cb(null, `${uid}-${sanitized}`);
        },
      }),
      limits: {
        fileSize: this.config.maxFileSize,
        files:    this.config.maxFiles,
      },
      fileFilter: (req, file, cb) => {
        if (!this.validateFileType(file.mimetype)) {
          logger.warn({ mimetype: file.mimetype, filename: file.originalname }, 'File type rejected');
          return cb(new Error(`File type not allowed: ${file.mimetype}`), false);
        }
        cb(null, true);
      },
    });
  }

  // ── Helpers ────────────────────────────────────────────────────────────

  generateUploadId() {
    return crypto.randomBytes(16).toString('hex');
  }

  validateFileType(mimetype) {
    return Object.values(this.config.allowedMimeTypes).flat().includes(mimetype);
  }

  getFileCategory(mimetype) {
    for (const [cat, types] of Object.entries(this.config.allowedMimeTypes)) {
      if (types.includes(mimetype)) return cat;
    }
    return 'other';
  }

  sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  chunkArray(arr, size) {
    const out = [];
    for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }

  // ── Single file ────────────────────────────────────────────────────────

  async processSingleUpload(file, uploadId) {
    const log  = logger.child({ uploadId, filename: file.originalname });
    const meta = {
      uploadId,
      filename:     file.filename,
      originalName: file.originalname,
      mimetype:     file.mimetype,
      size:         file.size,
      category:     this.getFileCategory(file.mimetype),
      path:         file.path,
      uploadedAt:   new Date().toISOString(),
      status:       'processing',
    };

    this.activeUploads = this.activeUploads || new Map();
    this.activeUploads.set(file.filename, meta);
    this.emit('fileStart', { ...meta });
    log.info('Processing upload');

    try {
      // Virus scan
      const scanResult = await virusScan(file.path);
      if (!scanResult.clean) {
        await fs.unlink(file.path).catch(() => {});
        const err = new Error(`File rejected: infected with ${scanResult.viruses.join(', ')}`);
        meta.status = 'rejected';
        meta.error  = err.message;
        this.emit('fileError', { ...meta, error: err });
        this.activeUploads.delete(file.filename);
        throw err;
      }

      const finalPath = await this.moveToFinalDestination(file, meta);
      meta.finalPath = finalPath;
      meta.status    = 'completed';

      this.emit('fileComplete', { ...meta });
      this.activeUploads.delete(file.filename);
      log.info({ finalPath }, 'Upload complete');
      return meta;
    } catch (error) {
      if (meta.status !== 'rejected') {
        meta.status = 'failed';
        meta.error  = error.message;
        this.emit('fileError', { ...meta, error });
      }
      this.activeUploads.delete(file.filename);
      throw error;
    }
  }

  async moveToFinalDestination(file, meta, attempt = 1) {
    // If S3 is enabled, upload to S3 instead of local filesystem
    if (this.s3Storage) {
      try {
        const key = this.s3Storage.generateKey(meta.category, file.filename);
        const fileBuffer = await fs.readFile(file.path);
        
        await this.s3Storage.uploadFile(fileBuffer, key, {
          originalName: meta.originalName,
          mimetype: meta.mimetype,
          uploadId: meta.uploadId,
        });
        
        // Clean up temp file
        await fs.unlink(file.path).catch(() => {});
        
        logger.info({ key, bucket: this.s3Storage.bucket }, 'File uploaded to S3');
        return `s3://${this.s3Storage.bucket}/${key}`;
      } catch (err) {
        if (attempt < this.config.maxRetries) {
          await this.sleep(this.config.retryDelay * Math.pow(2, attempt - 1));
          return this.moveToFinalDestination(file, meta, attempt + 1);
        }
        throw new Error(`Failed to upload to S3 after ${attempt} attempts: ${err.message}`);
      }
    }
    
    // Local filesystem storage (original behavior)
    const dir  = path.join(this.config.uploadDir, meta.category);
    await fs.mkdir(dir, { recursive: true });
    const dest = path.join(dir, file.filename);

    try {
      await fs.rename(file.path, dest);
    } catch (err) {
      // EXDEV = cross-device rename — common in Docker with separate volume mounts
      if (err.code === 'EXDEV') {
        await pipeline(createReadStream(file.path), createWriteStream(dest));
        await fs.unlink(file.path);
        return dest;
      }
      if (attempt < this.config.maxRetries) {
        await this.sleep(this.config.retryDelay * Math.pow(2, attempt - 1));
        return this.moveToFinalDestination(file, meta, attempt + 1);
      }
      throw new Error(`Failed to move file after ${attempt} attempts: ${err.message}`);
    }
    return dest;
  }

  // ── Batch ──────────────────────────────────────────────────────────────

  async processBatchUpload(files, uploadId) {
    const log = logger.child({ uploadId, total: files.length });
    log.info('Batch upload started');

    const results = {
      uploadId,
      total:      files.length,
      successful: [],
      failed:     [],
      startTime:  Date.now(),
    };

    this.emit('batchStart', { uploadId, total: files.length });

    for (const chunk of this.chunkArray(files, 3)) {
      await Promise.all(
        chunk.map(f =>
          this.processSingleUpload(f, uploadId)
            .then(r => results.successful.push(r))
            .catch(e => results.failed.push({ filename: f.originalname, error: e.message }))
        )
      );
    }

    results.endTime  = Date.now();
    results.duration = results.endTime - results.startTime;
    this.emit('batchComplete', { ...results });
    log.info({ successful: results.successful.length, failed: results.failed.length }, 'Batch complete');
    return results;
  }

  // ── Chunk merge (called by routes after all chunks received) ───────────

  async mergeChunks(chunks, finalPath) {
    const log = logger.child({ finalPath, totalChunks: chunks.length });
    log.debug('Merging chunks');

    const writeStream = createWriteStream(finalPath);

    for (const chunk of chunks) {
      const readStream = createReadStream(chunk.path);
      await pipeline(readStream, writeStream, { end: false });
      await fs.unlink(chunk.path).catch(() => {});
    }

    await new Promise((resolve, reject) => {
      writeStream.end();
      writeStream.on('finish', resolve);
      writeStream.on('error', reject);
    });

    log.debug('Chunk merge complete');
  }

  // ── Status ─────────────────────────────────────────────────────────────

  getUploadStatus(uploadId) {
    this.activeUploads = this.activeUploads || new Map();
    const files = [...this.activeUploads.values()].filter(u => u.uploadId === uploadId);
    return { uploadId, active: files.length, files };
  }

  // ── Cleanup ────────────────────────────────────────────────────────────

  async cleanupTempFiles(olderThanHours = 24) {
    const log = logger.child({ task: 'cleanup' });
    try {
      const entries = await fs.readdir(this.config.tempDir);
      const cutoff  = Date.now() - olderThanHours * 3_600_000;
      let removed   = 0;
      for (const entry of entries) {
        const fp    = path.join(this.config.tempDir, entry);
        const stats = await fs.stat(fp).catch(() => null);
        if (stats && stats.mtimeMs < cutoff) {
          await fs.rm(fp, { recursive: true, force: true });
          removed++;
        }
      }
      if (removed) log.info({ removed }, 'Temp file cleanup done');
    } catch (err) {
      log.error({ err: err.message }, 'Cleanup error');
    }
  }
}

module.exports = UploadService;
