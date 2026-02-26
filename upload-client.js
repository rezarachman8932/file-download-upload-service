/**
 * File Upload Client Library v2.0
 *
 * Usage — Node.js:
 *   const UploadClient = require('./upload-client');
 *
 * Usage — Browser (script tag):
 *   <script src="upload-client.js"></script>
 *
 * ─── Limits (must match server) ───────────────────────────────────────────
 *   Single / batch  : up to MAX_FILES files, MAX_FILE_SIZE each (default: 10 × 100 MB)
 *   Chunked         : no hard limit; chunk size default 5 MB
 *
 * ─── File type notes ──────────────────────────────────────────────────────
 *   Images / Documents / Audio  → single or batch upload
 *   Large video / large archives → chunked upload (resumable on network drop)
 *   SVG                          → server sanitizes before serving
 *   Executables                  → blocked server-side
 *
 * ─── Retry strategy ───────────────────────────────────────────────────────
 *   Exponential back-off on 5xx and network errors.
 *   Chunk uploads retry individually — never re-uploads the full file.
 *   Pass { resume: true, uploadId } to continue an interrupted chunked upload.
 */

class UploadClient {
  constructor(config = {}) {
    this.config = {
      apiUrl:          config.apiUrl         || 'http://localhost:3000/api',
      apiKey:          config.apiKey         || '',        // sent as Bearer token
      chunkSize:       config.chunkSize      || 5 * 1024 * 1024, // 5 MB
      maxRetries:      config.maxRetries     || 3,
      retryDelay:      config.retryDelay     || 1000,      // base ms (doubles each retry)
      timeout:         config.timeout        || 5 * 60 * 1000,   // 5 min per request
      enableWebSocket: config.enableWebSocket|| false,
      socketUrl:       config.socketUrl      || 'http://localhost:3000',
    };

    this._uploads = new Map();
    this._socket  = null;

    if (this.config.enableWebSocket) this._initSocket();
  }

  // ── Auth header ───────────────────────────────────────────────────────────

  _authHeaders() {
    return this.config.apiKey
      ? { 'Authorization': `Bearer ${this.config.apiKey}` }
      : {};
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────

  _initSocket() {
    if (typeof io === 'undefined') {
      console.warn('[UploadClient] Socket.IO not loaded — real-time updates disabled.');
      return;
    }
    this._socket = io(this.config.socketUrl);
    this._socket.on('connect',    () => console.info('[UploadClient] WS connected'));
    this._socket.on('disconnect', () => console.info('[UploadClient] WS disconnected'));
  }

  subscribeToUpload(uploadId, callbacks = {}) {
    if (!this._socket) { console.warn('[UploadClient] WebSocket not available'); return; }
    this._socket.emit('subscribe', uploadId);
    const events = {
      fileStart: callbacks.onFileStart, fileComplete: callbacks.onFileComplete,
      fileError: callbacks.onFileError, batchStart:   callbacks.onBatchStart,
      batchComplete: callbacks.onBatchComplete,
    };
    for (const [event, handler] of Object.entries(events)) {
      if (handler) this._socket.on(event, handler);
    }
  }

  // ── Single upload ─────────────────────────────────────────────────────────

  async uploadSingle(file, options = {}) {
    const form = new FormData();
    form.append('file', file);

    options.onProgress?.({ progress: 0, status: 'starting' });

    try {
      const response = await this._xhrPost('/upload/single', form, options.onProgress);
      options.onProgress?.({ progress: 100, status: 'completed' });
      return response;
    } catch (err) {
      options.onError?.(err);
      throw err;
    }
  }

  // ── Batch upload ──────────────────────────────────────────────────────────

  async uploadBatch(files, options = {}) {
    const form = new FormData();
    for (const f of files) form.append('files', f);

    options.onProgress?.({ progress: 0, status: 'starting', total: files.length });

    try {
      const response = await this._xhrPost('/upload/batch', form, (evt) => {
        if (options.onProgress && evt.total) {
          options.onProgress({
            progress: (evt.loaded / evt.total) * 100,
            status: 'uploading', loaded: evt.loaded, total: evt.total,
          });
        }
      });
      options.onProgress?.({ progress: 100, status: 'completed' });
      return response;
    } catch (err) {
      options.onError?.(err);
      throw err;
    }
  }

  // ── Chunked upload (large files / resumable) ──────────────────────────────

  async uploadChunked(file, options = {}) {
    const totalChunks = Math.ceil(file.size / this.config.chunkSize);
    let uploadId = options.uploadId || null;

    try {
      // ── 1. Initialize session ──────────────────────────────────────────
      if (!uploadId) {
        const init = await this._fetchJSON('/upload/chunked/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...this._authHeaders() },
          body: JSON.stringify({
            filename:    file.name,
            fileSize:    file.size,
            mimeType:    file.type,
            totalChunks,
          }),
        });
        uploadId = init.data.uploadId;
      }

      // ── 2. Check existing progress (resume) ────────────────────────────
      let doneIndexes = [];
      if (options.resume) {
        const status = await this._fetchJSON(`/upload/chunked/${uploadId}/status`, {
          headers: this._authHeaders(),
        });
        doneIndexes = status.data.uploadedChunkIndexes || [];
      }

      this._uploads.set(uploadId, { file, totalChunks, done: doneIndexes.length, status: 'uploading' });
      options.onStart?.({ uploadId, totalChunks });

      // ── 3. Upload chunks sequentially ──────────────────────────────────
      for (let i = 0; i < totalChunks; i++) {
        const info = this._uploads.get(uploadId);
        if (info?.status === 'cancelled') throw new Error('Upload cancelled');

        if (doneIndexes.includes(i)) {
          options.onProgress?.({ progress: ((i + 1) / totalChunks) * 100, chunkIndex: i, totalChunks, status: 'skipped' });
          continue;
        }

        const start = i * this.config.chunkSize;
        const blob  = file.slice(start, Math.min(start + this.config.chunkSize, file.size));

        await this._uploadChunkWithRetry(uploadId, i, blob);

        if (info) info.done++;
        options.onProgress?.({
          progress: ((i + 1) / totalChunks) * 100,
          chunkIndex: i, totalChunks, status: 'uploading',
        });
      }

      // ── 4. Finalize ────────────────────────────────────────────────────
      const complete = await this._fetchJSON(`/upload/chunked/${uploadId}/complete`, {
        method: 'POST',
        headers: this._authHeaders(),
      });

      this._uploads.delete(uploadId);
      options.onProgress?.({ progress: 100, status: 'completed' });
      return { ...complete, uploadId };

    } catch (err) {
      const info = this._uploads.get(uploadId);
      if (info) info.status = 'failed';
      options.onError?.({ error: err, uploadId });
      throw err;
    }
  }

  async _uploadChunkWithRetry(uploadId, index, blob, attempt = 1) {
    const form = new FormData();
    form.append('chunk', blob);

    try {
      return await this._xhrPost(`/upload/chunked/${uploadId}/chunk/${index}`, form);
    } catch (err) {
      if (attempt < this.config.maxRetries) {
        await this._sleep(this.config.retryDelay * Math.pow(2, attempt - 1));
        return this._uploadChunkWithRetry(uploadId, index, blob, attempt + 1);
      }
      throw new Error(`Chunk ${index} failed after ${attempt} attempts: ${err.message}`);
    }
  }

  // ── HTTP: XHR (upload progress) ──────────────────────────────────────────

  _xhrPost(endpoint, body, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${this.config.apiUrl}${endpoint}`);

      // Set auth header
      if (this.config.apiKey) {
        xhr.setRequestHeader('Authorization', `Bearer ${this.config.apiKey}`);
      }

      xhr.timeout = this.config.timeout;
      if (onProgress) xhr.upload.addEventListener('progress', onProgress);

      xhr.onload = () => {
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 400) reject(Object.assign(new Error(data.error || 'Request failed'), { status: xhr.status }));
          else resolve(data);
        } catch { reject(new Error('Invalid JSON response')); }
      };
      xhr.onerror   = () => reject(new Error('Network error'));
      xhr.ontimeout = () => reject(new Error('Request timed out'));
      xhr.send(body);
    });
  }

  // ── HTTP: fetch (control requests — no body progress needed) ─────────────

  async _fetchJSON(endpoint, options = {}, attempt = 1) {
    const url = `${this.config.apiUrl}${endpoint}`;
    try {
      const res = await fetch(url, options);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const err = Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
        throw err;
      }
      return data;
    } catch (err) {
      if (attempt < this.config.maxRetries && this._isRetriable(err)) {
        await this._sleep(this.config.retryDelay * Math.pow(2, attempt - 1));
        return this._fetchJSON(endpoint, options, attempt + 1);
      }
      throw err;
    }
  }

  _isRetriable(err) {
    if (!err.status) return true;    // network error
    return err.status >= 500;        // server error — retry; 4xx — don't
  }

  // ── Utilities ─────────────────────────────────────────────────────────────

  _sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  cancelUpload(uploadId) {
    const info = this._uploads.get(uploadId);
    if (info) { info.status = 'cancelled'; this._uploads.delete(uploadId); }
  }

  getUploadInfo(uploadId) { return this._uploads.get(uploadId); }
}

// CommonJS + browser global
if (typeof module !== 'undefined' && module.exports) module.exports = UploadClient;
else if (typeof window !== 'undefined') window.UploadClient = UploadClient;
