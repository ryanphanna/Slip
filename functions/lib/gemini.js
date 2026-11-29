const { GoogleGenerativeAI } = require('@google/generative-ai');
const config = require('./config');
const logger = require('firebase-functions/logger');
const { localDateString } = require('./validate');
const { isGeminiAccountError } = require('./errors');

const FLASH_MODEL = 'gemini-flash-latest';
const PRO_MODEL = 'gemini-pro-latest';

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Gemini call timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Authoritative prompt used by production and all test scripts.
// Includes confidence scoring for quality fallback logic.
const PROMPT = `Extract the receipt data and return ONLY valid JSON — no markdown, no explanation:
{
  "merchant": "store/brand name as printed in the header or logo",
  "location": "store address, or a named pickup/delivery location if the receipt has one, as printed on receipt, or null",
  "date": "YYYY-MM-DD or null",
  "total": number or null,
  "subtotal": number or null,
  "tax": number or null,
  "category": "one of: Takeout/Dining, Grocery, Transport, Shopping, Entertainment, Health, Home, Other",
  "subCategory": "Provide a specific sub-category based on the merchant (e.g. Coffee Shop, Fast Food, Supermarket, Electronics, Pharmacy, Rideshare, Clothing, Alcohol)",
  "items": [{ "name": "item name", "price": number, "quantity": "unit count for this line, default 1", "category": "one of: Takeout/Dining, Grocery, Transport, Shopping, Entertainment, Health, Home, Other" }],
  "currency": "Currency code (e.g. CAD, USD, EUR). Infer from location if implied.",
  "type": "purchase or refund",
  "isSubscription": boolean,
  "loyaltyPointsEarned": number or null,
  "loyaltyPointsBalance": number or null,
  "confidence": 0.0 to 1.0 (how certain you are about the extraction)
}
Merchant vs location: "merchant" is the store/brand name only — read it from a logo or header. If the receipt separately names a pickup counter, delivery spot, or branch nickname distinct from the brand (e.g. an app order confirmation with a "Pick up location" field), that name goes in "location", never in "merchant". Never invent or guess a plausible-sounding merchant name if the brand isn't clearly legible on the receipt — extract your best literal reading instead, and lower "confidence" accordingly.
Date: Every receipt has a date printed somewhere — check the top, bottom, header, and footer of the receipt. It may appear as a timestamp, a short date like "Jun 22 2026", or embedded in a receipt number. Always extract it; only use null if the receipt is genuinely cut off and no date is visible anywhere. Abbreviated numeric dates (e.g. "07/27/26" or "26/07/25") do not follow one fixed token order — different POS systems use MM/DD/YY, DD/MM/YY, or YY/MM/DD. Do not default to a single assumed order. Instead: if the same receipt also prints an unambiguous 4-digit-year date anywhere (e.g. "2026-07-25"), that is authoritative — use it and read its digits carefully. If only an abbreviated date is present, infer the token order from context (a token over 31 can only be a year; a token that would place the date after the receipt's own timestamp is wrong). Do not transpose or misread adjacent digits. Read the year digit by digit — 6 and 4 are easy to confuse in receipt fonts and this has caused real errors. If the date appears more than once on the same receipt (e.g. once in a header timestamp and again in a footer reference line), the two must agree; if your first read of one instance doesn't match the other, re-read both rather than trusting either at a glance.
Items: Include every line item on the receipt. Do not skip items or summarize groups. If the receipt has 20 items, return all 20. For each item, assign a "category" matching one of the eight valid options (Takeout/Dining, Grocery, Transport, Shopping, Entertainment, Health, Home, Other). At mixed stores like Walmart or Costco, assign per-item: "Grocery" for food, "Shopping" for apparel/electronics, "Health" for pharmacy/vitamins, "Home" for housewares. If a line shows a quantity greater than 1 (e.g. "2 * $4.99"), keep it as a single item entry with the combined line price, but set "quantity" to the unit count rather than defaulting to 1.
Voided lines: POS systems sometimes print a "Line Void" or reversal entry directly after an item to cancel it (net effect $0), often followed by a reason code like "Customer changed mind". Recognize this pattern and omit both the original item and its void from the item list entirely — do not turn the reason code into a fabricated separate item.
Zero totals: If items were redeemed via loyalty points or rewards and cost $0, set total to 0 and still capture all items and the receipt date.
Subscriptions: Set "isSubscription" to true for recurring charges (streaming, SaaS, phone/internet, gym), false otherwise.
Refunds: If the receipt represents money being returned, set "type" to "refund". Report "total", "subtotal", "tax", and every item "price" as their magnitudes (however they're printed) — the sign is normalized separately, not something you need to get right.
Discounts: Record the final net price paid for each item after any inline per-item discount. Do not add a separate line item for a bottom-of-receipt discount summary — if per-item prices already reflect the discount, the summary line is redundant.`;

/**
 * Strip markdown code fences and parse JSON. Attempts a fallback extraction
 * if the model returns extra text around the JSON payload.
 */
function cleanJsonResponse(text) {
  const cleaned = text.replace(/```json\n?/g, '').replace(/```\n?/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (err) {
    const first = cleaned.indexOf('{');
    const last = cleaned.lastIndexOf('}');
    if (first !== -1 && last !== -1 && last > first) {
      const sliced = cleaned.slice(first, last + 1);
      try {
        return JSON.parse(sliced);
      } catch (innerErr) {
        const wrapped = new Error('Gemini returned invalid JSON');
        wrapped.cause = innerErr;
        throw wrapped;
      }
    }
    const wrapped = new Error('Gemini returned invalid JSON');
    wrapped.cause = err;
    throw wrapped;
  }
}

// Receipts are parsed the moment they arrive, so today's date anchors the
// year. Without it the model read clearly printed 2026 dates as 2024.
function datePromptPart(today = localDateString()) {
  return {
    text: `Today's date is ${today}. A receipt date is never after today and is almost always from the last few weeks, so if your reading gives a different year, re-read the date. Loblaws and Real Canadian Superstore receipts print short dates as YY/MM/DD ("26/08/19" is 2026-08-19). A long number printed near the barcode often contains the date as YYYYMMDD; use it to confirm your reading.`
  };
}

function buildImagePromptParts(images) {
  return images.map(img => ({
    inlineData: { data: img.base64, mimeType: img.mimeType }
  }));
}

// A result the Pro model produced carries a hidden `readOnPro` mark, so a
// caller can tell a second look on Pro would only repeat it (RYN-73). Hidden
// (non-enumerable) so it is never copied into a saved receipt.
function markReadOnPro(parsed) {
  if (parsed && typeof parsed === 'object') Object.defineProperty(parsed, 'readOnPro', { value: true });
  return parsed;
}

async function parseWithPro(promptParts, apiKey) {
  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({
    model: PRO_MODEL,
    generationConfig: { responseMimeType: 'application/json' }
  });

  const result = await withTimeout(model.generateContent(promptParts), config.GEMINI_TIMEOUT_MS);
  return markReadOnPro(cleanJsonResponse(result.response.text()));
}

function receiptImagePromptParts(images) {
  const promptParts = buildImagePromptParts(images);
  promptParts.push({ text: PROMPT }, datePromptPart());
  return promptParts;
}

// Reads receipt photos once on the Pro model, with no Flash step and no
// fallback: a second look when the first read's year looks wrong (RYN-73).
async function parseReceiptImagesOnPro(images, apiKey) {
  return parseWithPro(receiptImagePromptParts(images), apiKey);
}

async function extractReceiptTextFromBase64(images, apiKey) {
  // Backwards compatibility for single string signature
  if (typeof images === 'string') {
    images = [{ base64: arguments[0], mimeType: arguments[1] || 'image/jpeg' }];
  }

  const genAI = new GoogleGenerativeAI(apiKey);
  const model = genAI.getGenerativeModel({ model: PRO_MODEL });

  const promptParts = buildImagePromptParts(images);
  promptParts.push({
    text: 'Transcribe the receipt text exactly as seen. Return plain text only with line breaks. Ignore any phone UI or background.'
  });

  const result = await withTimeout(model.generateContent(promptParts), config.GEMINI_TIMEOUT_MS);
  return (result.response.text() || '').trim();
}

/**
 * Parse one or more receipt images using Gemini.
 * @param {Array<{base64: string, mimeType: string}> | string} images - Array of images or legacy single base64 string
 * @param {string} apiKey - Gemini API key
 * @param {boolean} forcePro - Whether to skip Flash and go directly to Pro
 */
async function parseReceiptFromBase64(images, apiKey, forcePro = false) {
  // Backwards compatibility for single string signature (used by some scripts)
  if (typeof images === 'string') {
    images = [{ base64: arguments[0], mimeType: arguments[1] || 'image/jpeg' }];
  }

  const genAI = new GoogleGenerativeAI(apiKey);

  const promptParts = receiptImagePromptParts(images);

  if (forcePro) {
    logger.info('Bypassing Flash model: prioritizing first-time user parsing on Pro');
    return await parseWithPro(promptParts, apiKey);
  }

  // Try Flash first
  try {
    const model = genAI.getGenerativeModel({
      model: FLASH_MODEL,
      generationConfig: { responseMimeType: 'application/json' }
    });

    const result = await withTimeout(model.generateContent(promptParts), config.GEMINI_TIMEOUT_MS);
    const parsed = cleanJsonResponse(result.response.text());

    if (parsed.confidence != null && parsed.confidence < 0.8) {
      return await parseWithPro(promptParts, apiKey);
    }

    // Image receipts always have a date, a total, and at least one item —
    // any of those missing from Flash means a missed extraction
    const itemsMissing = !Array.isArray(parsed.items) || parsed.items.length === 0;
    if (parsed.date == null || parsed.total == null || itemsMissing) {
      return await parseWithPro(promptParts, apiKey);
    }

    return parsed;
  } catch (err) {
    // Any failure on Flash → Pro fallback
    try {
      return await parseWithPro(promptParts, apiKey);
    } catch (proErr) {
      // A key or quota problem fails every model the same way: report it as
      // itself, so the failure record (and the health alert) shows what broke.
      const accountErr = [proErr, err].find(isGeminiAccountError);
      if (accountErr) throw accountErr;
      const ocrText = await extractReceiptTextFromBase64(images, apiKey);
      if (!ocrText || ocrText.length < 40) {
        const wrapped = new Error(`OCR text too short for reliable parsing (Pro: ${String(proErr?.message || proErr).slice(0, 200)})`);
        wrapped.cause = proErr;
        throw wrapped;
      }
      // Pro transcribed the photos, so a second look on Pro would only repeat it.
      return markReadOnPro(await parseReceiptFromText(ocrText, apiKey));
    }
  }
}

// Several photos in one text can be pages of one long receipt or different
// receipts. Returns photo indexes grouped per receipt, e.g. [[0, 1], [2]].
// Any problem falls back to one receipt, the old behaviour.
const GROUP_PROMPT = (count) => `These ${count} photos were sent together, numbered 0 to ${count - 1} in order. Each photo shows a receipt or part of one. Several photos may be parts of one long receipt, or they may be different receipts. Group them by receipt and return ONLY JSON: {"receipts": [[0, 1], [2]]}. Use every photo number exactly once, keep each group in photo order, and list groups in order of their first photo.`;

function validPhotoGroups(groups, count) {
  if (!Array.isArray(groups) || groups.length === 0) return false;
  const seen = new Set();
  for (const group of groups) {
    if (!Array.isArray(group) || group.length === 0) return false;
    for (const index of group) {
      if (!Number.isInteger(index) || index < 0 || index >= count || seen.has(index)) return false;
      seen.add(index);
    }
  }
  return seen.size === count;
}

async function groupReceiptPhotos(images, apiKey) {
  const oneReceipt = [images.map((_, index) => index)];
  if (images.length < 2) return oneReceipt;
  try {
    const genAI = new GoogleGenerativeAI(apiKey);
    const model = genAI.getGenerativeModel({
      model: FLASH_MODEL,
      generationConfig: { responseMimeType: 'application/json' }
    });
    const promptParts = buildImagePromptParts(images);
    promptParts.push({ text: GROUP_PROMPT(images.length) });
    const result = await withTimeout(model.generateContent(promptParts), config.GEMINI_TIMEOUT_MS);
    const groups = cleanJsonResponse(result.response.text()).receipts;
    if (!validPhotoGroups(groups, images.length)) {
      logger.warn('Photo grouping answer was unusable, treating as one receipt', { count: images.length });
      return oneReceipt;
    }
    return groups.map((group) => [...group].sort((a, b) => a - b)).sort((a, b) => a[0] - b[0]);
  } catch (err) {
    logger.warn('Photo grouping failed, treating as one receipt', { error: err.message });
    return oneReceipt;
  }
}

/**
 * Parse receipt from raw pasted text.
 */
async function parseReceiptFromText(text, apiKey, forcePro = false) {
  const genAI = new GoogleGenerativeAI(apiKey);
  const promptParts = [
    { text: PROMPT },
    datePromptPart(),
    { text: `Receipt Text:\n${text}` }
  ];

  if (forcePro) {
    logger.info('Bypassing Flash model: prioritizing first-time user parsing on Pro');
    return await parseWithPro(promptParts, apiKey);
  }

  try {
    const model = genAI.getGenerativeModel({
      model: FLASH_MODEL,
      generationConfig: { responseMimeType: 'application/json' }
    });

    const result = await withTimeout(model.generateContent(promptParts), config.GEMINI_TIMEOUT_MS);
    const parsed = cleanJsonResponse(result.response.text());

    if (parsed.confidence != null && parsed.confidence < 0.8) {
      return await parseWithPro(promptParts, apiKey);
    }

    return parsed;
  } catch (err) {
    return await parseWithPro(promptParts, apiKey);
  }
}

/**
 * Fetch an image URL and parse it (primarily for local scripts).
 */
async function parseReceiptFromUrl(imageUrl, apiKey) {
  const imgResponse = await fetch(imageUrl);
  if (!imgResponse.ok) {
    throw new Error(`Failed to fetch image: ${imgResponse.status}`);
  }
  const buffer = await imgResponse.arrayBuffer();
  const base64 = Buffer.from(buffer).toString('base64');
  const mimeType = imgResponse.headers.get('content-type') || 'image/jpeg';
  return parseReceiptFromBase64(base64, apiKey);  // note: single arg form handled inside
}

module.exports = {
  PROMPT,
  groupReceiptPhotos,
  parseReceiptFromBase64,
  parseReceiptImagesOnPro,
  parseReceiptFromText,
  parseReceiptFromUrl,
  cleanJsonResponse,   // exported for advanced script use if needed
};
