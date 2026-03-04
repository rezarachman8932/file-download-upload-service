'use strict';

require('dotenv').config();

const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const compression = require('compression');
const http       = require('http');
const { Server } = require('socket.io');

const logger          = require('./utils/logger');
const { initClamAV }  = require('./utils/virusScanner');
const UploadService   = require('./upload-service');
const DownloadService = require('./download-service');
const createRoutes    = require('./upload-routes');
const createDownloadRoutes = require('./download-routes');
const { createChunkStore } = require('./storage/chunkStore');
const S3Storage       = require('./storage/s3Storage');

// ── App setup ──────────────────────────────────────────────────────────────

const app    = express();
const server = http.createServer(app);

// ── Middleware ─────────────────────────────────────────────────────────────

app.use(helmet());
app.use(cors({
  origin:  process.env.CORS_ORIGIN || '*',
  methods: ['GET', 'POST'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
}));
app.use(compression());
// Skip body parsers for multipart routes - multer handles those
app.use((req, res, next) => {
  const contentType = req.headers['content-type'] || '';
  const isMultipart = contentType.includes('multipart/form-data');
  
  if (isMultipart) {
    logger.debug({ contentType, path: req.path }, 'Multipart request detected, skipping body parser');
    return next();
  }
  
  express.json()(req, res, () => {
    express.urlencoded({ extended: true })(req, res, next);
  });
});

// HTTP request logging
app.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    logger.info({
      method: req.method,
      url:    req.originalUrl,
      status: res.statusCode,
      ms:     Date.now() - start,
      ip:     req.ip,
    }, 'request');
  });
  next();
});

// ── WebSocket ──────────────────────────────────────────────────────────────

const io = new Server(server, {
  cors: { 
    origin: process.env.CORS_ORIGIN || '*',
    methods: ['GET', 'POST'],
    credentials: true,
  },
  pingTimeout:  20000,
  pingInterval: 25000,
  allowEIO3: true, // Allow older clients
});

io.on('connection', socket => {
  logger.debug({ socketId: socket.id }, 'WS connected');

  socket.on('subscribe', uploadId => {
    socket.join(uploadId);
    logger.debug({ socketId: socket.id, uploadId }, 'WS subscribed');
  });

  socket.on('disconnect', () => {
    logger.debug({ socketId: socket.id }, 'WS disconnected');
  });
});

// ── Bootstrap (async) ──────────────────────────────────────────────────────

async function bootstrap() {
  // Initialize services
  await initClamAV();

  const useS3 = process.env.USE_S3_STORAGE === 'true';
  let s3Storage = null;

  if (useS3) {
    s3Storage = new S3Storage();
  }

  const uploadService = new UploadService();
  await uploadService._ready;

  const downloadService = new DownloadService({
    useS3,
    s3Storage,
    uploadDir: uploadService.config.uploadDir,
  });

  const chunkStore = await createChunkStore();

  // Wire WebSocket events from the single shared upload service
  const wsEvents = ['fileStart', 'fileComplete', 'fileError', 'batchStart', 'batchComplete'];
  for (const event of wsEvents) {
    uploadService.on(event, data => {
      if (data.uploadId) io.to(data.uploadId).emit(event, data);
    });
  }

  // Periodic cleanup
  const cleanupHours    = parseInt(process.env.CLEANUP_OLDER_THAN_HOURS) || 24;
  const cleanupInterval = (parseInt(process.env.CLEANUP_INTERVAL_HOURS)  || 1) * 3_600_000;
  setInterval(() => uploadService.cleanupTempFiles(cleanupHours), cleanupInterval);

  // ── Routes ─────────────────────────────────────────────────────────────

  app.use('/api', createRoutes(uploadService, chunkStore));
  app.use('/api', createDownloadRoutes(downloadService));

  app.get('/', (req, res) => {
    res.json({
      service:  'File Upload Service',
      version:  '2.0.0',
      limits: {
        maxFileSizeMB: uploadService.config.maxFileSize / (1024 * 1024),
        maxFiles:      uploadService.config.maxFiles,
        chunkSizeMB:   uploadService.config.chunkSize  / (1024 * 1024),
        chunkedNote:   'No hard size limit for chunked uploads — limited by disk space only.',
      },
      endpoints: {
        health:          'GET  /api/health',
        singleUpload:    'POST /api/upload/single',
        batchUpload:     'POST /api/upload/batch',
        uploadStatus:    'GET  /api/upload/status/:uploadId',
        chunkedInit:     'POST /api/upload/chunked/init',
        chunkedChunk:    'POST /api/upload/chunked/:uploadId/chunk/:chunkIndex',
        chunkedComplete: 'POST /api/upload/chunked/:uploadId/complete',
        chunkedStatus:   'GET  /api/upload/chunked/:uploadId/status',
        download:        'GET  /api/download/:category/:filename',
        downloadInfo:    'GET  /api/download/info/:category/:filename',
      },
    });
  });

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  app.use((err, req, res, next) => {
    logger.error({ err: err.message }, 'Unhandled server error');
    res.status(500).json({
      error:   'Internal server error',
      message: process.env.NODE_ENV === 'development' ? err.message : undefined,
    });
  });

  // ── Listen ──────────────────────────────────────────────────────────────

  const PORT = process.env.PORT || 3000;
  const HOST = process.env.HOST || '0.0.0.0';

  await new Promise(resolve => server.listen(PORT, HOST, resolve));

  logger.info(`
╔════════════════════════════════════════╗
║   File Upload Service v2.0.0           ║
╠════════════════════════════════════════╣
║   Port : ${String(PORT).padEnd(29)} ║
║   Host : ${HOST.padEnd(29)} ║
║   Env  : ${(process.env.NODE_ENV || 'development').padEnd(29)} ║
║   Auth : ${(process.env.AUTH_DISABLED === 'true' ? 'DISABLED (dev)' : 'enabled').padEnd(29)} ║
║   Scan : ${(process.env.ENABLE_VIRUS_SCAN === 'true' ? 'enabled' : 'disabled').padEnd(29)} ║
╚════════════════════════════════════════╝
  `);

  return { server, uploadService, downloadService, chunkStore };
}

// ── Graceful shutdown ──────────────────────────────────────────────────────

function shutdown(signal) {
  logger.info({ signal }, 'Shutdown signal received');
  server.close(() => {
    logger.info('Server closed');
    process.exit(0);
  });
  setTimeout(() => {
    logger.error('Forced shutdown after timeout');
    process.exit(1);
  }, 10_000);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

process.on('unhandledRejection', (reason) => {
  logger.error({ reason }, 'Unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.error({ err: err.message }, 'Uncaught exception — exiting');
  process.exit(1);
});

// ── Start ──────────────────────────────────────────────────────────────────

bootstrap().catch(err => {
  console.error('Bootstrap failed:', err);
  process.exit(1);
});

module.exports = { app, bootstrap };
