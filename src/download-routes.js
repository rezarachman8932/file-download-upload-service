'use strict';

const express = require('express');
const fs = require('fs');
const path = require('path');
const logger = require('./utils/logger');
const authenticate = require('./middleware/auth');
const { downloadLimiter } = require('./middleware/rateLimiter');

module.exports = function createDownloadRoutes(downloadService) {
  const router = express.Router();

  /**
   * GET /download/:fileKey
   * Download a file by its key (e.g., "image/123-photo.jpg")
   * 
   * Query params:
   * - inline: true/false (default: false) - Content-Disposition header
   * - expiresIn: seconds (S3 only, default: 3600)
   */
  router.get('/download/:category/:filename', authenticate, downloadLimiter, async (req, res) => {
    const fileKey = `${req.params.category}/${req.params.filename}`;
    const inline = req.query.inline === 'true';
    const expiresIn = parseInt(req.query.expiresIn || '3600', 10);

    // Validate file key
    const validation = downloadService.validateFileKey(fileKey);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: validation.error });
    }

    try {
      const downloadInfo = await downloadService.getDownloadInfo(fileKey, { expiresIn, inline });

      // S3: Return presigned URL (client downloads directly from S3)
      if (downloadInfo.method === 'presigned') {
        return res.json({
          success: true,
          data: {
            url: downloadInfo.url,
            expiresIn: downloadInfo.expiresIn,
            expiresAt: downloadInfo.expiresAt,
            method: 'redirect',
          },
        });
      }

      // Local: Stream file
      if (downloadInfo.method === 'stream') {
        return streamFile(req, res, downloadInfo, inline);
      }

      res.status(500).json({ success: false, error: 'Unknown download method' });
    } catch (error) {
      const status = error.message === 'File not found' ? 404 : 500;
      res.status(status).json({ success: false, error: error.message });
    }
  });

  /**
   * GET /download/info/:fileKey
   * Get file metadata without downloading
   */
  router.get('/download/info/:category/:filename', authenticate, async (req, res) => {
    const fileKey = `${req.params.category}/${req.params.filename}`;

    const validation = downloadService.validateFileKey(fileKey);
    if (!validation.valid) {
      return res.status(400).json({ success: false, error: validation.error });
    }

    try {
      const info = await downloadService.getDownloadInfo(fileKey, { expiresIn: 60 });
      
      res.json({
        success: true,
        data: {
          fileKey,
          size: info.size,
          modified: info.modified,
          available: true,
        },
      });
    } catch (error) {
      res.status(404).json({ success: false, error: 'File not found' });
    }
  });

  return router;
};

/**
 * Stream file with range request support (resume/partial download)
 */
function streamFile(req, res, downloadInfo, inline) {
  const { path: filePath, size } = downloadInfo;
  const filename = path.basename(filePath);
  
  // Parse Range header
  const range = req.headers.range;
  
  if (range) {
    const parts = range.replace(/bytes=/, '').split('-');
    const start = parseInt(parts[0], 10);
    const end = parts[1] ? parseInt(parts[1], 10) : size - 1;
    
    if (start >= size || end >= size) {
      res.status(416).set('Content-Range', `bytes */${size}`);
      return res.end();
    }
    
    const chunkSize = end - start + 1;
    const stream = fs.createReadStream(filePath, { start, end });
    
    res.status(206);
    res.set({
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Content-Length': chunkSize,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
    });
    
    stream.pipe(res);
    
    stream.on('error', (err) => {
      logger.error({ error: err.message, filePath }, 'Stream error');
      if (!res.headersSent) {
        res.status(500).end();
      }
    });
  } else {
    // Full file download
    const stream = fs.createReadStream(filePath);
    
    res.status(200);
    res.set({
      'Content-Length': size,
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${filename}"`,
      'Accept-Ranges': 'bytes',
    });
    
    stream.pipe(res);
    
    stream.on('error', (err) => {
      logger.error({ error: err.message, filePath }, 'Stream error');
      if (!res.headersSent) {
        res.status(500).end();
      }
    });
  }
}
