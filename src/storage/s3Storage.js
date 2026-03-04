'use strict';

/**
 * S3 Storage Adapter for AWS deployment
 * 
 * Replaces local filesystem storage with S3.
 * Supports both regular uploads and multipart (chunked) uploads.
 */

const { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand, ListObjectsV2Command, CreateMultipartUploadCommand, UploadPartCommand, CompleteMultipartUploadCommand, AbortMultipartUploadCommand } = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const { NodeHttpHandler } = require('@aws-sdk/node-http-handler');
const crypto = require('crypto');
const path = require('path');
const logger = require('../utils/logger');

class S3Storage {
  constructor(config = {}) {
    this.bucket = config.bucket || process.env.AWS_S3_BUCKET;
    this.region = config.region || process.env.AWS_REGION || 'us-east-1';
    
    if (!this.bucket) {
      throw new Error('AWS_S3_BUCKET environment variable is required');
    }

    const clientConfig = {
      region: this.region,
      requestHandler: new NodeHttpHandler({
        connectionTimeout: 5000,
        socketTimeout: 30000,
        maxSockets: 50
      })
    };

    // LocalStack support
    if (process.env.AWS_ENDPOINT) {
      clientConfig.endpoint = process.env.AWS_ENDPOINT;
      clientConfig.forcePathStyle = true; // Required for LocalStack
      clientConfig.credentials = {
        accessKeyId: process.env.AWS_ACCESS_KEY_ID || 'test',
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || 'test'
      };
    }

    this.client = new S3Client(clientConfig);

    logger.info({ 
      bucket: this.bucket, 
      region: this.region,
      endpoint: process.env.AWS_ENDPOINT || 'AWS'
    }, 'S3 storage initialized');
  }

  /**
   * Generate S3 key (path) for a file
   */
  generateKey(category, filename) {
    const sanitized = path.basename(filename).replace(/[^a-zA-Z0-9._-]/g, '_');
    const uid = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}`;
    return `${category}/${uid}-${sanitized}`;
  }

  /**
   * Upload a file buffer to S3
   */
  async uploadFile(buffer, key, metadata = {}) {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      Body: buffer,
      ContentType: metadata.mimetype || 'application/octet-stream',
      Metadata: {
        originalName: metadata.originalName || '',
        uploadId: metadata.uploadId || '',
        category: metadata.category || '',
      },
      ServerSideEncryption: 'AES256'
    });

    try {
      const result = await this.client.send(command);
      logger.debug({ key, bucket: this.bucket }, 'File uploaded to S3');
      return {
        bucket: this.bucket,
        key,
        etag: result.ETag,
        location: `s3://${this.bucket}/${key}`
      };
    } catch (error) {
      logger.error({ error: error.message, key }, 'S3 upload failed');
      throw error;
    }
  }

  /**
   * Upload a file from local path to S3 (for migration from local storage)
   */
  async uploadFromFile(filePath, key, metadata = {}) {
    const fs = require('fs').promises;
    const buffer = await fs.readFile(filePath);
    return this.uploadFile(buffer, key, metadata);
  }

  /**
   * Get a presigned URL for downloading a file
   */
  async getPresignedUrl(key, expiresIn = 3600, inline = false) {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: inline ? 'inline' : 'attachment'
    });

    try {
      const url = await getSignedUrl(this.client, command, { expiresIn });
      return url;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Failed to generate presigned URL');
      throw error;
    }
  }

  /**
   * Delete a file from S3
   */
  async deleteFile(key) {
    const command = new DeleteObjectCommand({
      Bucket: this.bucket,
      Key: key
    });

    try {
      await this.client.send(command);
      logger.debug({ key }, 'File deleted from S3');
    } catch (error) {
      logger.error({ error: error.message, key }, 'S3 delete failed');
      throw error;
    }
  }

  /**
   * List files in S3 (with pagination)
   */
  async listFiles(prefix = '', maxKeys = 100, continuationToken = null) {
    const command = new ListObjectsV2Command({
      Bucket: this.bucket,
      Prefix: prefix,
      MaxKeys: maxKeys,
      ContinuationToken: continuationToken
    });

    try {
      const result = await this.client.send(command);
      return {
        files: (result.Contents || []).map(item => ({
          key: item.Key,
          size: item.Size,
          lastModified: item.LastModified,
          etag: item.ETag
        })),
        nextToken: result.NextContinuationToken,
        isTruncated: result.IsTruncated
      };
    } catch (error) {
      logger.error({ error: error.message, prefix }, 'S3 list failed');
      throw error;
    }
  }

  /**
   * Initialize multipart upload (for chunked uploads)
   */
  async createMultipartUpload(key, metadata = {}) {
    const command = new CreateMultipartUploadCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: metadata.mimetype || 'application/octet-stream',
      Metadata: {
        originalName: metadata.originalName || '',
        uploadId: metadata.uploadId || '',
        category: metadata.category || '',
      },
      ServerSideEncryption: 'AES256'
    });

    try {
      const result = await this.client.send(command);
      logger.debug({ key, uploadId: result.UploadId }, 'Multipart upload created');
      return result.UploadId;
    } catch (error) {
      logger.error({ error: error.message, key }, 'Failed to create multipart upload');
      throw error;
    }
  }

  /**
   * Upload a single part in multipart upload
   */
  async uploadPart(key, uploadId, partNumber, buffer) {
    const command = new UploadPartCommand({
      Bucket: this.bucket,
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber,
      Body: buffer
    });

    try {
      const result = await this.client.send(command);
      logger.debug({ key, uploadId, partNumber, etag: result.ETag }, 'Part uploaded');
      return {
        PartNumber: partNumber,
        ETag: result.ETag
      };
    } catch (error) {
      logger.error({ error: error.message, key, uploadId, partNumber }, 'Part upload failed');
      throw error;
    }
  }

  /**
   * Complete multipart upload
   */
  async completeMultipartUpload(key, uploadId, parts) {
    // Sort parts by PartNumber (required by S3)
    const sortedParts = parts.sort((a, b) => a.PartNumber - b.PartNumber);

    const command = new CompleteMultipartUploadCommand({
      Bucket: this.bucket,
      Key: key,
      UploadId: uploadId,
      MultipartUpload: {
        Parts: sortedParts
      }
    });

    try {
      const result = await this.client.send(command);
      logger.info({ key, uploadId, parts: parts.length }, 'Multipart upload completed');
      return {
        bucket: this.bucket,
        key,
        etag: result.ETag,
        location: result.Location
      };
    } catch (error) {
      logger.error({ error: error.message, key, uploadId }, 'Failed to complete multipart upload');
      throw error;
    }
  }

  /**
   * Abort multipart upload (cleanup on error)
   */
  async abortMultipartUpload(key, uploadId) {
    const command = new AbortMultipartUploadCommand({
      Bucket: this.bucket,
      Key: key,
      UploadId: uploadId
    });

    try {
      await this.client.send(command);
      logger.debug({ key, uploadId }, 'Multipart upload aborted');
    } catch (error) {
      logger.error({ error: error.message, key, uploadId }, 'Failed to abort multipart upload');
      // Don't throw - this is cleanup
    }
  }

  /**
   * Check if a file exists in S3
   */
  async fileExists(key) {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key
    });

    try {
      await this.client.send(command);
      return true;
    } catch (error) {
      if (error.name === 'NoSuchKey') {
        return false;
      }
      throw error;
    }
  }
}

module.exports = S3Storage;
