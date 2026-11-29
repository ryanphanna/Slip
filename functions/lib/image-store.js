const admin = require('firebase-admin');
const config = require('./config');
const { checkFlags } = require('./receipt-checks');

async function saveImageFiles(images, messageSid, prefix) {
  const bucket = admin.storage().bucket();

  // Sanitize messageSid to prevent path traversal (alphanumeric only)
  const safeSid = (messageSid || 'unknown').replace(/[^a-zA-Z0-9]/g, '');

  const uploadPromises = images.map(async (img, idx) => {
    const ext = img.mimeType.split('/')[1]?.replace('jpeg', 'jpg') || 'jpg';
    // Photos from a text with several receipts keep their number in the text.
    const number = Number.isInteger(img.index) ? img.index : idx;
    const path = `${prefix}/${safeSid}/${number}.${ext}`;
    const file = bucket.file(path);

    await file.save(Buffer.from(img.base64, 'base64'), {
      metadata: { contentType: img.mimeType },
    });

    return path;
  });

  return Promise.all(uploadPromises);
}

// `flagged`: the receipt is already marked for checking (a corrected year,
// RYN-73), which the receipt alone no longer shows.
async function saveImages(images, messageSid, receipt = null, { flagged = false } = {}) {
  // Determine prefix: permanent vs temporary
  let prefix = config.STORAGE_PREFIX_TEMPORARY;
  
  if (receipt) {
    const total = receipt.total != null ? Math.abs(receipt.total) : 0;
    const category = (receipt.category || '').trim();
    const confidence = receipt.confidence != null ? Number(receipt.confidence) : 1.0;
    const merchant = (receipt.merchant || '').toLowerCase();

    const isHighValue = total >= config.PERMANENT_TOTAL_THRESHOLD;
    const isTaxOrMedical = config.PERMANENT_CATEGORIES.includes(category);
    const isLowConfidence = confidence < config.PERMANENT_CONFIDENCE_THRESHOLD;
    const isRndMerchant = config.PERMANENT_MERCHANTS.some(m => merchant.includes(m.toLowerCase()));

    // Receipts flagged for checking keep their photo, so the check can still
    // be done after temporary photos are deleted.
    const needsCheck = flagged || Object.keys(checkFlags(receipt, { fromPhotos: true })).length > 0;

    if (isHighValue || isTaxOrMedical || isLowConfidence || isRndMerchant || needsCheck) {
      prefix = config.STORAGE_PREFIX_PERMANENT;
    }
  }

  return saveImageFiles(images, messageSid, prefix);
}

async function saveFailedImages(images, messageSid) {
  return saveImageFiles(images, messageSid, config.STORAGE_PREFIX_FAILED);
}

// One stored photo as { base64, mimeType }, the shape the receipt reader takes.
async function downloadImage(path) {
  const file = admin.storage().bucket().file(path);
  const [buffer] = await file.download();
  const [metadata] = await file.getMetadata();
  return { base64: buffer.toString('base64'), mimeType: metadata.contentType || 'image/jpeg' };
}

// Every photo, or a rejection if any one can't be read.
function downloadImages(paths) {
  return Promise.all(paths.map(downloadImage));
}

// Decides what to do with one stored photo when the receipt or failure that
// used it is being deleted. Returns 'delete', 'shared' (another receipt or
// failure still uses it) or 'skip' (outside `prefixes`, or we could not be
// sure). `receiptId` / `failureId` are the documents being deleted, which
// don't count as still using it.
async function classifyImage(db, path, { prefixes, receiptId = null, failureId = null }) {
  if (typeof path !== 'string' || path.includes('..') || !prefixes.some((prefix) => path.startsWith(`${prefix}/`))) return 'skip';
  try {
    const receipts = await db.collection('receipts').where('imagePaths', 'array-contains', path).limit(2).get();
    if (receipts.docs.some((d) => d.id !== receiptId)) return 'shared';
    const failures = await db.collection('processing_failures').where('imagePaths', 'array-contains', path).limit(2).get();
    if (failures.docs.some((d) => d.id !== failureId)) return 'shared';
    return 'delete';
  } catch (_) {
    return 'skip';
  }
}

// Every prefix a receipt's photos can be stored under.
const RECEIPT_IMAGE_PREFIXES = [config.STORAGE_PREFIX_TEMPORARY, config.STORAGE_PREFIX_PERMANENT, config.STORAGE_PREFIX_FAILED];

module.exports = { saveImages, saveFailedImages, downloadImage, downloadImages, classifyImage, RECEIPT_IMAGE_PREFIXES };
