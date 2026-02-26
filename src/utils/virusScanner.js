'use strict';

/**
 * Virus scanner integration.
 *
 * Uses NodeClam (ClamAV wrapper) when available.
 * Falls back to a no-op pass-through in development if ClamAV is not installed
 * — set VIRUS_SCAN_REQUIRED=true to hard-fail when ClamAV is unavailable.
 *
 * Production setup:
 *   1. Install ClamAV: `apt-get install clamav clamav-daemon`
 *   2. Update signatures:  `freshclam`
 *   3. Start daemon:       `service clamav-daemon start`
 *   4. Set env:            ENABLE_VIRUS_SCAN=true
 *
 * Alternative: swap the scan() body to call a cloud API
 * (e.g. VirusTotal, Cloudmersive, Metadefender).
 */

const logger = require('./logger');

const ENABLE_SCAN    = process.env.ENABLE_VIRUS_SCAN    === 'true';
const SCAN_REQUIRED  = process.env.VIRUS_SCAN_REQUIRED  === 'true';

let NodeClam = null;
let clamavInstance = null;
let scannerReady = false;

async function initClamAV() {
  if (!ENABLE_SCAN) return;
  try {
    NodeClam = require('clamscan');
    clamavInstance = await new NodeClam().init({
      removeInfected: true,        // delete infected files automatically
      debugMode: false,
      scanRecursively: false,
      clamscan: { active: false }, // prefer daemon over CLI scan
      clamdscan: {
        active: true,
        socket: process.env.CLAMAV_SOCKET || '/var/run/clamav/clamd.ctl',
        timeout: 60000,
      },
    });
    scannerReady = true;
    logger.info('ClamAV scanner initialized');
  } catch (err) {
    if (SCAN_REQUIRED) {
      throw new Error(`ClamAV required but failed to initialize: ${err.message}`);
    }
    logger.warn({ err: err.message }, 'ClamAV unavailable — virus scanning disabled. Set VIRUS_SCAN_REQUIRED=true to enforce.');
  }
}

/**
 * Scan a file for viruses.
 * @param {string} filePath - absolute path to the file to scan
 * @returns {{ clean: boolean, viruses: string[] }}
 */
async function scan(filePath) {
  if (!ENABLE_SCAN || !scannerReady) {
    // Silent pass-through when scanning is disabled
    return { clean: true, viruses: [] };
  }

  try {
    const { isInfected, viruses } = await clamavInstance.isInfected(filePath);
    if (isInfected) {
      logger.warn({ filePath, viruses }, 'Infected file detected and removed');
      return { clean: false, viruses };
    }
    return { clean: true, viruses: [] };
  } catch (err) {
    logger.error({ err: err.message, filePath }, 'Virus scan error');
    if (SCAN_REQUIRED) throw new Error(`Virus scan failed: ${err.message}`);
    // Non-required scan errors are treated as clean (log + continue)
    return { clean: true, viruses: [] };
  }
}

module.exports = { initClamAV, scan };
