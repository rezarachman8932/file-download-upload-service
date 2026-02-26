'use strict';

// Set test env vars before any module loads
process.env.NODE_ENV        = 'test';
process.env.AUTH_DISABLED   = 'true';
process.env.ENABLE_VIRUS_SCAN = 'false';
process.env.LOG_LEVEL       = 'silent';
process.env.UPLOAD_DIR      = './uploads_test';
process.env.TEMP_DIR        = './uploads_test/temp';
process.env.MAX_FILE_SIZE   = String(10 * 1024 * 1024);  // 10 MB in tests
process.env.MAX_FILES       = '5';
