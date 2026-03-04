/**
 * Download Client for File Upload Service v2.0
 * 
 * Supports:
 * - Direct download with progress tracking
 * - Resume capability (range requests)
 * - S3 presigned URL handling
 * - Batch downloads
 */

class DownloadClient {
  constructor(config = {}) {
    this.apiUrl = config.apiUrl || 'http://localhost:3000/api';
    this.apiKey = config.apiKey || null;
    this.timeout = config.timeout || 30000;
  }

  /**
   * Download a single file
   */
  async download(fileKey, options = {}) {
    const {
      onProgress = null,
      onError = null,
      inline = false,
      expiresIn = 3600,
      saveAs = null, // Browser: trigger download with custom filename
    } = options;

    try {
      const [category, filename] = fileKey.split('/');
      const url = `${this.apiUrl}/download/${category}/${filename}?inline=${inline}&expiresIn=${expiresIn}`;
      
      const headers = this._getHeaders();
      const response = await fetch(url, { headers });

      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || 'Download failed');
      }

      const contentType = response.headers.get('content-type');

      // S3 presigned URL response
      if (contentType?.includes('application/json')) {
        const data = await response.json();
        if (data.data?.url) {
          return this._handlePresignedUrl(data.data.url, saveAs, onProgress);
        }
      }

      // Direct stream response
      return this._handleStreamResponse(response, saveAs, onProgress);
    } catch (error) {
      if (onError) onError(error);
      throw error;
    }
  }

  /**
   * Download with resume support (range requests)
   */
  async downloadWithResume(fileKey, options = {}) {
    const {
      onProgress = null,
      onError = null,
      startByte = 0,
      endByte = null,
    } = options;

    try {
      const [category, filename] = fileKey.split('/');
      const url = `${this.apiUrl}/download/${category}/${filename}`;
      
      const headers = this._getHeaders();
      const rangeHeader = endByte 
        ? `bytes=${startByte}-${endByte}`
        : `bytes=${startByte}-`;
      headers['Range'] = rangeHeader;

      const response = await fetch(url, { headers });

      if (!response.ok && response.status !== 206) {
        throw new Error('Download failed');
      }

      return this._handleStreamResponse(response, null, onProgress);
    } catch (error) {
      if (onError) onError(error);
      throw error;
    }
  }

  /**
   * Get file info without downloading
   */
  async getFileInfo(fileKey) {
    const [category, filename] = fileKey.split('/');
    const url = `${this.apiUrl}/download/info/${category}/${filename}`;
    
    const response = await fetch(url, {
      headers: this._getHeaders(),
    });

    if (!response.ok) {
      throw new Error('Failed to get file info');
    }

    const data = await response.json();
    return data.data;
  }

  /**
   * Batch download multiple files
   */
  async downloadBatch(fileKeys, options = {}) {
    const {
      onProgress = null,
      onFileComplete = null,
      onError = null,
      concurrency = 3,
    } = options;

    const results = [];
    const queue = [...fileKeys];
    let completed = 0;

    const downloadOne = async (fileKey) => {
      try {
        const blob = await this.download(fileKey, {
          onProgress: (progress) => {
            if (onProgress) {
              onProgress({
                fileKey,
                progress,
                completed,
                total: fileKeys.length,
              });
            }
          },
        });

        completed++;
        if (onFileComplete) onFileComplete({ fileKey, blob });
        return { fileKey, success: true, blob };
      } catch (error) {
        if (onError) onError({ fileKey, error });
        return { fileKey, success: false, error: error.message };
      }
    };

    // Process with concurrency limit
    while (queue.length > 0 || results.length < fileKeys.length) {
      const batch = queue.splice(0, concurrency);
      const batchResults = await Promise.all(batch.map(downloadOne));
      results.push(...batchResults);
    }

    return results;
  }

  /**
   * Handle S3 presigned URL download
   */
  async _handlePresignedUrl(url, saveAs, onProgress) {
    const response = await fetch(url);
    
    if (!response.ok) {
      throw new Error('Failed to download from presigned URL');
    }

    return this._handleStreamResponse(response, saveAs, onProgress);
  }

  /**
   * Handle streaming response with progress
   */
  async _handleStreamResponse(response, saveAs, onProgress) {
    const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
    const reader = response.body.getReader();
    const chunks = [];
    let receivedBytes = 0;

    while (true) {
      const { done, value } = await reader.read();
      
      if (done) break;
      
      chunks.push(value);
      receivedBytes += value.length;

      if (onProgress && contentLength > 0) {
        onProgress({
          loaded: receivedBytes,
          total: contentLength,
          progress: (receivedBytes / contentLength) * 100,
        });
      }
    }

    const blob = new Blob(chunks);

    // Browser: trigger download
    if (saveAs && typeof document !== 'undefined') {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = saveAs;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }

    return blob;
  }

  /**
   * Get request headers
   */
  _getHeaders() {
    const headers = {};
    
    if (this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }

    return headers;
  }
}

// Node.js export
if (typeof module !== 'undefined' && module.exports) {
  module.exports = DownloadClient;
}
