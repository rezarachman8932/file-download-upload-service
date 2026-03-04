'use strict';

const fs = require('fs').promises;
const path = require('path');
const logger = require('./utils/logger');

class DownloadService {
  constructor(config = {}) {
    this.config = {
      uploadDir: config.uploadDir || process.env.UPLOAD_DIR || './uploads',
      useS3: config.useS3 || process.env.USE_S3_STORAGE === 'true',
      presignedUrlExpiry: config.presignedUrlExpiry || parseInt(process.env.PRESIGNED_URL_EXPIRY || '3600', 10),
      maxDownloadSize: config.maxDownloadSize || parseInt(process.env.MAX_DOWNLOAD_SIZE || '524288000', 10), // 500MB
    };

    this.s3Storage = config.s3Storage || null;

    if (this.config.useS3 && !this.s3Storage) {
      throw new Error('S3 storage instance required when USE_S3_STORAGE=true');
    }

    logger.info({ useS3: this.config.useS3 }, 'Download service initialized');
  }

  /**
   * Get download URL or metadata for a file
   * Returns presigned URL for S3, or metadata for local streaming
   */
  async getDownloadInfo(fileKey, options = {}) {
    const { expiresIn = this.config.presignedUrlExpiry, inline = false } = options;

    if (this.config.useS3) {
      return this._getS3DownloadInfo(fileKey, expiresIn, inline);
    }
    return this._getLocalDownloadInfo(fileKey);
  }

  /**
   * S3: Generate presigned URL
   */
  async _getS3DownloadInfo(key, expiresIn, inline) {
    try {
      const url = await this.s3Storage.getPresignedUrl(key, expiresIn, inline);
      
      logger.debug({ key, expiresIn }, 'Generated presigned URL');
      
      return {
        method: 'presigned',
        url,
        expiresIn,
        expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
      };
    } catch (error) {
      logger.error({ error: error.message, key }, 'Failed to generate presigned URL');
      throw new Error('File not found or inaccessible');
    }
  }

  /**
   * Local: Get file metadata for streaming
   */
  async _getLocalDownloadInfo(fileKey) {
    const filePath = path.join(this.config.uploadDir, fileKey);
    
    try {
      const stats = await fs.stat(filePath);
      
      if (!stats.isFile()) {
        throw new Error('Not a file');
      }

      return {
        method: 'stream',
        path: filePath,
        size: stats.size,
        modified: stats.mtime.toISOString(),
      };
    } catch (error) {
      logger.error({ error: error.message, fileKey }, 'File not found');
      throw new Error('File not found');
    }
  }

  /**
   * Validate file key to prevent path traversal
   */
  validateFileKey(fileKey) {
    if (!fileKey || typeof fileKey !== 'string') {
      return { valid: false, error: 'Invalid file key' };
    }

    // Prevent path traversal
    if (fileKey.includes('..') || fileKey.startsWith('/') || fileKey.includes('\\')) {
      return { valid: false, error: 'Invalid file path' };
    }

    // Must have category prefix (image/, video/, etc.)
    const validCategories = ['image', 'video', 'audio', 'document', 'spreadsheet', 'archive', 'text', 'other'];
    const category = fileKey.split('/')[0];
    
    if (!validCategories.includes(category)) {
      return { valid: false, error: 'Invalid file category' };
    }

    return { valid: true };
  }
}

module.exports = DownloadService;
