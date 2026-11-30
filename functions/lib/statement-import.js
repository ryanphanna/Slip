// Turns statement transactions (lib/statements.js) into Slip entries
// (CIV-1186). Pure functions, no Firestore: scripts/upload-statements.js
// loads the data and saves. Ported from the one-time backfill.
//
// A transaction: { account, date, postedDate, description, merchant,
// location, amount (positive = money out), foreignAmount, foreignCurrency,
// kind }. A receipt: a Slip receipt doc with its `id`.

const crypto = require('crypto');
const { normalizeMerchant } = require('./validate');
const { validateImport } = require('./import-schema');
const { VALID_CATEGORIES } = require('./categories');
const { statementWords, receiptWords, sharesStatementWord } = require('./store-match');
const { round2 } = require('./money');
const { isStatementEntry } = require('./statement-entry');
const { classify: lineKind } = require('./statements');
const { merchantKey } = require('./merchant-key');

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const close = (a, b) => Math.abs(a - b) < 0.005;
const day = (date) => Date.parse(`${date}T00:00:00Z`) / 86400000;
const dayGap = (a, b) => Math.abs(day(a) - day(b));

const BUCKETS = ['spend', 'rent', 'bills', 'cardFees', 'reload', 'transfer', 'income', 'unknown'];
const ADDED_BUCKETS = ['spend', 'rent', 'bills', 'cardFees', 'reload', 'transfer', 'income'];

// Kinds from lib/statements.js -> buckets.
const KIND_BUCKETS = {
  purchase: 'spend', refund: 'spend', rent: 'rent', bill: 'bills', fee: 'cardFees', interest: 'cardFees',
  reload: 'reload', 'card-payment': 'transfer', transfer: 'transfer', cash: 'transfer',
  'etransfer-person': 'transfer', income: 'income',
};

// Reasons shown on a receipt's statement mark. The first and last match the
// wording saved by the backfill.
const REASONS = {
  otherAmount: 'A card charge from this store has a different amount',
  otherName: 'A card charge for the same amount has a different store name',
  guard: 'A card charge for the same amount a few days away was not added; it may be a second purchase',
};

// Account labels never carry digits ("Simplii No Fee Chequing 8956").
const label = (account) => String(account || '').replace(/\s*\d{3,}\s*/g, ' ').trim();
const lineText = (t) => t.merchant || t.description || '';
const plain = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// ---------------------------------------------------------------------------
// Rules: { pattern, minAmount?, maxAmount?, merchant?, category?,
// subCategory?, bucket? }. The pattern is case-insensitive regex text tested
// against the description; amounts compare against the amount either way.
// ---------------------------------------------------------------------------
function ruleProblems(rule) {
  const problems = [];
  if (!rule || typeof rule !== 'object') return ['a rule must be an object'];
  if (typeof rule.pattern !== 'string' || !rule.pattern.trim()) problems.push('pattern is required');
  else {
    try { new RegExp(rule.pattern, 'i'); } catch { problems.push('pattern is not a valid regex'); }
  }
  for (const key of ['minAmount', 'maxAmount']) {
    if (rule[key] != null && !Number.isFinite(rule[key])) problems.push(`${key} must be a number`);
  }
  if (rule.bucket != null && !BUCKETS.includes(rule.bucket)) problems.push(`bucket must be one of ${BUCKETS.join(', ')}`);
  if (rule.category != null && !VALID_CATEGORIES.includes(rule.category)) problems.push(`category must be one of ${VALID_CATEGORIES.join(', ')}`);
  for (const key of ['merchant', 'subCategory']) {
    if (rule[key] != null && typeof rule[key] !== 'string') problems.push(`${key} must be text`);
  }
  const known = ['pattern', 'minAmount', 'maxAmount', 'merchant', 'category', 'subCategory', 'bucket'];
  Object.keys(rule).filter((key) => !known.includes(key)).forEach((key) => problems.push(`unknown field ${key}`));
  return problems;
}

const SMALL_DEBIT = 100;
const LARGE_DEPOSIT = 50;

// Rent is paid to Medallion, but so are laundry-card top-ups. A Medallion
// charge under this amount is laundry, never rent, whatever a saved rule says.
const MEDALLION_RENT_MIN = SMALL_DEBIT;
function isMedallionLaundry(t) {
  return /MEDALLION/i.test(t.description || lineText(t)) && t.amount > 0 && t.amount < MEDALLION_RENT_MIN;
}

// A rule that files a charge as rent.
const isRentRule = (rule) => rule && (rule.bucket === 'rent' || /^rent$/i.test(rule.subCategory || ''));

// The first rule that fits, or null. Bad rules never fit, and a rent rule
// never fits a small Medallion charge.
function findRule(t, rules = []) {
  const amount = Math.abs(t.amount);
  const laundry = isMedallionLaundry(t);
  return rules.find((rule) => {
    if (ruleProblems(rule).length) return false;
    if (laundry && isRentRule(rule)) return false;
    if (rule.minAmount != null && amount < rule.minAmount - 0.005) return false;
    if (rule.maxAmount != null && amount > rule.maxAmount + 0.005) return false;
    return new RegExp(rule.pattern, 'i').test(t.description || '');
  }) || null;
}

// The bucket for a transaction. Saved rules go first; a small Medallion
// charge is laundry spending, never rent.
function classify(t, rules = []) {
  const rule = findRule(t, rules);
  if (rule && rule.bucket) return rule.bucket;
  if (isMedallionLaundry(t)) return 'spend';
  const text = t.description || '';
  if (/RETURNED PAYMENT$|CRA REVENUE/i.test(text)) return 'transfer';
  if (/^REGULAR PURCHASES \d/i.test(text)) return 'cardFees';
  // Interest paid to you (money in) is income, not a card charge.
  if (t.kind === 'interest' && t.amount < 0) return 'income';
  if (KIND_BUCKETS[t.kind]) return KIND_BUCKETS[t.kind];
  // Chequing lines the reader couldn't name: a small debit is a purchase made
  // with the debit card, a large deposit is income (pay, cheques, tax refunds).
  // Large debits stay unknown so a bill or transfer is never guessed as spending.
  if (t.amount > 0 && t.amount <= SMALL_DEBIT) return 'spend';
  if (t.amount <= -LARGE_DEPOSIT) return 'income';
  return 'unknown';
}

// Every charge named on a receipt's statement mark: the one it was marked
// for, and `others` that may also be it.
function reviewCharges(doc) {
  const review = doc?.statementReview;
  if (!review) return [];
  return [review.charge, ...(Array.isArray(review.others) ? review.others : [])].filter(Boolean);
}

// ---------------------------------------------------------------------------
// Already in Slip: a saved `statement` field (on a statement entry or a
// matched receipt) with the same amount and a description sharing a word,
// on the same day or up to 3 days apart (bank exports used the posted date).
// Labels can differ between the Notion ledger and the statement files, so
// the account only counts when the description says nothing. Amounts compare
// either way, since some backfilled chequing lines were saved with the sign
// flipped. A charge already named on a receipt's statement mark (its charge
// or one of its others) counts too.
// Each saved field takes at most one charge, nearest date first. Returns a
// Map transaction -> { doc, how: 'saved' | 'flagged', signFlipped }.
// ---------------------------------------------------------------------------
// A saved charge from a different account with the same label: both sides
// know their last 4 digits and they differ (RYN-871).
const otherAccount = (t, charge) => Boolean(t.accountLast4 && charge.accountLast4 && t.accountLast4 !== charge.accountLast4);

function alreadyInSlip(transactions, docs) {
  const saved = [];
  for (const doc of docs) {
    if (doc.statement) saved.push({ doc, charge: doc.statement, how: 'saved' });
    reviewCharges(doc).forEach((charge) => saved.push({ doc, charge, how: 'flagged' }));
  }
  const byAmount = new Map();
  saved.forEach((s, index) => {
    const amount = Number(s.charge.amount);
    if (!Number.isFinite(amount) || !s.charge.date) return;
    const key = Math.round(Math.abs(amount) * 100);
    if (!byAmount.has(key)) byAmount.set(key, []);
    byAmount.get(key).push({ ...s, index, amount, words: statementWords(String(s.charge.description || '').replace(/\d+/g, ' ')) });
  });
  const taken = new Set();
  const found = new Map();
  const sameDay = (t, s) => s.charge.date === t.date || s.charge.date === t.postedDate;
  const sameText = (t, s, w) => sharesStatementWord(w, s.words) || plain(t.description) === plain(s.charge.description);
  const passes = [
    (t, s, w) => sameDay(t, s) && sameText(t, s, w),
    (t, s, w) => dayGap(s.charge.date, t.date) <= 3 && sameText(t, s, w),
    (t, s) => sameDay(t, s) && label(s.charge.account) === label(t.account),
  ];
  for (const fits of passes) {
    for (const t of transactions) {
      if (found.has(t) || !t.date) continue;
      const w = statementWords(String(t.description || '').replace(/\d+/g, ' '));
      // The same sign wins, so a charge and its refund don't swap fields;
      // then the nearest date, so a line posted two days later doesn't take
      // the field of the same purchase made that day.
      const flipped = (s) => (Math.sign(s.amount) !== Math.sign(t.amount) ? 1 : 0);
      const hit = (byAmount.get(Math.round(Math.abs(t.amount) * 100)) || [])
        .filter((s) => !taken.has(s.index) && !otherAccount(t, s.charge) && fits(t, s, w))
        .sort((a, b) => flipped(a) - flipped(b) || dayGap(a.charge.date, t.date) - dayGap(b.charge.date, t.date))[0];
      if (!hit) continue;
      taken.add(hit.index);
      found.set(t, { doc: hit.doc, how: hit.how, signFlipped: Math.sign(hit.amount) !== Math.sign(t.amount) });
    }
  }
  return found;
}

// ---------------------------------------------------------------------------
// Matching charges to receipts.
// ---------------------------------------------------------------------------
const usableReceipt = (r) => r && r.date && typeof r.total === 'number' && Math.abs(r.total) >= 0.005;

// The receipt's amount is the charge's: CAD, or the foreign amount for a
// receipt in another currency.
function amountFits(r, t) {
  const want = Math.abs(r.total);
  if ((r.currency || 'CAD') === 'CAD') return close(Math.abs(t.amount), want);
  return t.foreignAmount != null && (!t.foreignCurrency || t.foreignCurrency === r.currency)
    && close(Math.abs(t.foreignAmount), want);
}
const sameSign = (r, t) => (r.total < 0) === (t.amount < 0);

// `transactions` should already leave out charges in Slip. Transfers and
// income never match. Receipts with a saved `statement` field are taken
// already and should be left out of `receipts`; `guardReceipts` (default
// `receipts`) are every real receipt, for the duplicate guard.
// `markedReceipts` are receipts waiting on a statement mark: never linked,
// but a charge that may be one of them (the unclear rules below) is unclear
// too, so it joins that mark instead of being added.
// Returns { matches: [{ receipt, transaction, how }], unclear: [{ receipt,
// transaction, reason }] }.
function matchToReceipts(transactions, receipts, { rules = [], guardReceipts = receipts, markedReceipts = [] } = {}) {
  const charges = transactions
    .map((t) => ({ t, bucket: t.bucket || classify(t, rules), words: statementWords(lineText(t)) }))
    .filter((c) => c.t.date && !['transfer', 'income'].includes(c.bucket));
  const byDay = new Map();
  for (const c of charges) {
    const d = day(c.t.date);
    if (!byDay.has(d)) byDay.set(d, []);
    byDay.get(d).push(c);
  }
  const near = (date, maxDays) => {
    const d = day(date);
    const list = [];
    for (let k = -maxDays; k <= maxDays; k++) list.push(...(byDay.get(d + k) || []));
    return list;
  };

  const list = receipts.filter(usableReceipt)
    .map((r) => ({ r, words: receiptWords(r.merchant) }))
    .sort((a, b) => a.r.date.localeCompare(b.r.date) || String(a.r.id).localeCompare(String(b.r.id)));
  const used = new Set();
  const matched = new Map();
  const matches = [];
  const unclear = [];
  const take = (entry, c, how) => {
    used.add(c);
    matched.set(entry.r, c);
    matches.push({ receipt: entry.r, transaction: c.t, how });
  };

  // Exact amount and a shared store word, nearest day first.
  for (const maxDays of [0, 1, 2, 4, 7]) {
    for (const entry of list) {
      if (matched.has(entry.r)) continue;
      const fits = near(entry.r.date, maxDays).filter((c) => !used.has(c) && sameSign(entry.r, c.t)
        && amountFits(entry.r, c.t) && sharesStatementWord(entry.words, c.words));
      if (!fits.length) continue;
      fits.sort((a, b) => dayGap(a.t.date, entry.r.date) - dayGap(b.t.date, entry.r.date));
      take(entry, fits[0], 'store');
    }
  }
  // Amount alone: within a day, when only one charge fits.
  for (const entry of list) {
    if (matched.has(entry.r)) continue;
    const fits = near(entry.r.date, 1).filter((c) => !used.has(c) && sameSign(entry.r, c.t) && amountFits(entry.r, c.t));
    if (fits.length === 1) take(entry, fits[0], 'amount');
  }
  // Unclear: the same amount under another name, or the same store with an
  // amount within 30%.
  const marked = markedReceipts.filter(usableReceipt).map((r) => ({ r, words: receiptWords(r.merchant) }));
  for (const entry of [...list, ...marked]) {
    if (matched.has(entry.r)) continue;
    const r = entry.r;
    const sameAmount = near(r.date, 2).find((c) => !used.has(c) && sameSign(r, c.t) && amountFits(r, c.t));
    const sameStore = near(r.date, 3).find((c) => !used.has(c) && sameSign(r, c.t) && sharesStatementWord(entry.words, c.words)
      && Math.abs(Math.abs(c.t.amount) - Math.abs(r.total)) <= Math.max(1, 0.3 * Math.abs(r.total)));
    const c = sameAmount || sameStore;
    if (!c) continue;
    used.add(c);
    unclear.push({ receipt: r, transaction: c.t, reason: sameAmount ? REASONS.otherName : REASONS.otherAmount });
  }
  // Duplicate guard: a new charge with the same amount as any receipt within
  // 7 days is unclear, not new.
  const guards = guardReceipts.filter(usableReceipt);
  for (const c of charges) {
    if (used.has(c) || c.bucket !== 'spend') continue;
    const r = guards.find((g) => close(Math.abs(g.total), Math.abs(c.t.amount)) && dayGap(c.t.date, g.date) <= 7);
    if (!r) continue;
    used.add(c);
    unclear.push({ receipt: r, transaction: c.t, reason: REASONS.guard });
  }
  return { matches, unclear };
}

// Receipts a charge may still be linked to: real receipts with no charge
// linked and no statement mark. A marked receipt waits for the user, so a
// later run never links it to a different charge than the one it names.
function freeReceipts(receipts) {
  return receipts.filter((r) => !isStatementEntry(r) && !r.statement && !r.statementReview);
}

// Real receipts with a statement mark and no charge linked (for
// matchToReceipts' markedReceipts).
function markedReceipts(receipts) {
  return receipts.filter((r) => !isStatementEntry(r) && !r.statement && r.statementReview);
}

// The statement marks to save for `unclear` pairs: one per receipt. The
// first charge for a receipt is its `charge`; every other charge that may be
// that receipt goes in `others`, so each is recorded and a re-run counts it
// as already in Slip. A receipt marked before keeps its mark and gains the
// new charges in `others`. Returns [{ receipt, statementReview }] for the
// receipts whose mark changes.
function planMarks(unclear) {
  const byReceipt = new Map();
  for (const u of unclear) {
    if (!byReceipt.has(u.receipt)) byReceipt.set(u.receipt, []);
    byReceipt.get(u.receipt).push(u);
  }
  const same = (a, b) => a.account === b.account && a.date === b.date && close(a.amount, b.amount) && a.description === b.description;
  const marks = [];
  for (const [receipt, list] of byReceipt) {
    const old = receipt.statementReview || null;
    const review = old ? { ...old, others: [...(old.others || [])] } : { reason: list[0].reason, charge: statementField(list[0].transaction), others: [] };
    const known = () => [review.charge, ...review.others].filter(Boolean);
    for (const u of list) {
      const charge = statementField(u.transaction);
      if (!known().some((c) => same(c, charge))) review.others.push(charge);
    }
    if (!review.others.length) delete review.others;
    const before = (old?.others || []).length;
    if (!old || (review.others || []).length !== before) marks.push({ receipt, statementReview: review });
  }
  return marks;
}

// ---------------------------------------------------------------------------
// Names and categories.
// ---------------------------------------------------------------------------
const PLACE = /\s+(TORONTO|TORONT|ON|ONTARIO|CANADA|SCARBOROUGH|NORTH YORK|MISSISSAUGA|ETOBICOKE|MONTREAL|VANCOUVER|NEW YORK|SAN FRANCISCO|STOCKHOLM|LONDON|HAMILTON|WASHINGTON|Retail and Grocery|Restaurants|Hotel, Entertainment and Recreation|Professional and Financial Services|Transportation|Personal and Household Expenses|Health and Education|Foreign Currency Transactions|Other Transactions)$/i;

// "MCDONALD'S #40764 TORONTO" -> "McDonald's"; "KRISPY KREME #553" -> "Krispy Kreme".
function cleanName(raw) {
  let s = String(raw || '').replace(/https?:\/\/\S*/ig, ' ').replace(/\/\S*\d\S*/g, ' ').replace(/\S*\d[\d-]{4,}\S*/g, ' ')
    .replace(/\.com\b/ig, '').replace(/\s+/g, ' ').trim();
  for (let k = 0; k < 4; k++) s = s.replace(PLACE, '').trim();
  // A leading store number ("#241 SPORT CHEK") goes first, or the next step
  // would drop the whole name.
  s = s.replace(/^#\s*\d+\s+/, '').replace(/\s*#\s*\d+.*$/, '').replace(/\s+\d{3,}$/, '').replace(/[*]/g, ' ').replace(/\s+/g, ' ').trim();
  const known = normalizeMerchant(s);
  if (known !== s) return known;
  s = s.replace(/^(Mcdonald|MCDONALD)['’]?S\b.*/i, "McDonald's");
  if (s === "McDonald's") return s;
  return /[a-z]/.test(s) ? s : s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase()).replace(/'S\b/g, "'s");
}

// Software, cloud and AI bills. The receipt reader files these under Other
// with a subCategory naming the kind of service, so statement lines do the
// same. Checked before the store rules, so "AMAZON WEB SERVICES" isn't
// Shopping and "GOOGLE *CLOUD" isn't caught by a looser word.
const SERVICES = [
  [/anthropic|claude\.ai|openai|chatgpt|perplexity|midjourney|poke by interaction/, 'AI subscription'],
  [/amazon web services|\baws\b|google \*?cloud|vercel|cloudflare|neon\.tech|\bturso\b|twilio|digitalocean|heroku|netlify|supabase|render\.com|fly\.io|firebase/, 'Cloud services'],
  [/spaceship|namecheap|godaddy|porkbun|hover\.com/, 'Domains'],
  [/google \*?(workspace|gsuite)|workspace[ _]|gsuite|github|\bnotion\b|figma|1password|dropbox|microsoft|msbill|linear\.app|jetbrains|\bcursor\b/, 'Software'],
];

// [category, subCategory] from a statement name.
function guess(name) {
  const v = String(name || '').toLowerCase();
  if (/youtube|google play/.test(v)) return ['Entertainment', 'Subscription'];
  const service = SERVICES.find(([pattern]) => pattern.test(v));
  if (service) return ['Other', service[1]];
  // Apple's bills are mostly apps and iCloud (as on Apple receipts); its
  // online store is hardware.
  if (/apple\.com\/bill|itunes/.test(v)) return ['Entertainment', 'Apps'];
  if (/apple\.com\/ca|apple store/.test(v)) return ['Shopping', 'Electronics'];
  if (/loblaw|metro|sobeys|freshco|no ?frills|costco|grocery|food basics|farm boy|whole foods|trader joe|longo|t&t|rcss|superstore|pc express|hellofresh/.test(v)) return ['Grocery', 'Supermarket'];
  if (/shoppers|sdm|rexall|pharma|drug/.test(v)) return ['Health', 'Pharmacy'];
  if (/tim hortons|starbucks|second cup|coffee|cafe|dunkin/.test(v)) return ['Takeout/Dining', 'Coffee Shop'];
  if (/restaurant|mcdonald|uber eats|doordash|skip|pizza|burger|subway|wendy|taco|popeyes|a&w|kfc|sushi|ramen|grill|bar\b|pub|chipotle|jack astor|\bbao\b|convento|panera|bistro|diner|eatery|taqueria|burrito|noodle|\bpho\b|shawarma|dumpling|bbq|wings|shake shack|krispy kreme|empanada|hambrgr|terroni|brewery|\bcava\b|\bpoke\b/.test(v)) return ['Takeout/Dining', 'Restaurant'];
  if (/ttc|transit|uber|lyft|parking|presto|go transit|bike share|via rail|metrolinx/.test(v)) return ['Transport', 'Transit'];
  if (/air canada|porter|westjet|hotel|airbnb|expedia|flair|united|amtrak|marriott/.test(v)) return ['Transport', 'Travel'];
  if (/netflix|spotify|disney|cineplex|famous player|ticketmaster|steam|\bzoo|museum|wonderland/.test(v)) return ['Entertainment', null];
  if (/amazon|amzn|walmart|wal-mart|uniqlo|ikea|winners|old ?navy|h&m|gap|simons|dollarama|canadian tire|best buy|sport ?chek|sporting life|decathlon|joe ?fresh|staples|indigo|macy/.test(v)) return ['Shopping', null];
  if (/hydro|enbridge/.test(v)) return ['Home', 'Utilities'];
  if (/koodo|rogers|bell|telus|fido|freedom mobile|oxio/.test(v)) return ['Home', 'Phone and internet'];
  if (/manulife|health insurance/.test(v)) return ['Health', 'Insurance'];
  if (/insurance|zipsure/.test(v)) return ['Other', 'Insurance'];
  if (/nslsc/.test(v)) return ['Other', 'Student loan'];
  if (/ymca|goodlife|fitness/.test(v)) return ['Health', 'Fitness'];
  if (/walgreens|cvs/.test(v)) return ['Health', 'Pharmacy'];
  if (/circle k|7.?eleven|macs conv|couche.?tard/.test(v)) return ['Grocery', 'Convenience store'];
  if (/lcbo|wine rack|beer store|saq/.test(v)) return ['Grocery', 'Alcohol'];
  if (/target|thebay|hudson|winners|marshalls/.test(v)) return ['Shopping', null];
  if (/new york times|nytimes|patreon|youtube|google play/.test(v)) return ['Entertainment', 'Subscription'];
  if (/nfta|orca|grt|smovengo|lim ride|stm |metro bike|bixi|velib|communauto|clipper|masabi|port authority|ventra|monorail/.test(v)) return ['Transport', 'Transit'];
  if (/trailways|greyhound|megabus|flixbus|sncf|amtrak/.test(v)) return ['Transport', 'Travel'];
  if (/classpass|rock oasis|climb|bouldering|yoga|volleyball|massage|physio|rehab|chiro|mindfulness/.test(v)) return ['Health', 'Fitness and care'];
  if (/second city|eventbrite|^eb \*|conservatory|gallery|theatre|theater|cinema/.test(v)) return ['Entertainment', null];
  if (/nsf|overdraft/.test(v)) return ['Other', 'Bank fee'];
  return ['Other', null];
}

const RECURRING = /apple\.com\/bill|spotify|netflix|claude|anthropic|openai|chatgpt|koodo|hydro|insurance|goodlife|membership fee|manulife|nslsc|ymca|youtube ?premium|google \*?(cloud|workspace|gsuite)|github|vercel|cloudflare|neon\.tech|turso|twilio|\bnotion\b|classpass|poke by interaction/i;
const stripNumbers = (text) => String(text || '').replace(/\S*\d[\d-]{4,}\S*/g, '').replace(/\s+/g, ' ').trim();

// Names for Transfer lines. `amount` is positive for money out.
function transferName(text, amount = 0) {
  const m = String(text || '').toUpperCase();
  // A card balance transfer arriving in chequing ("MBNA ... PERSONAL BT").
  if (/\bBT$|BALANCE TRANSFER/.test(m) && !/FEE/.test(m)) {
    if (amount < 0) return `Balance transfer from ${/MBNA/.test(m) ? 'MBNA Mastercard' : 'credit card'}`;
    return 'Balance transfer';
  }
  if (/PAYMENT RECEIVED|PAYMENT - THANK|PAYMENT THANK/.test(m)) return 'Card payment received';
  if (/STUDENT LOAN|NSLSC/.test(m) && amount < 0) return 'Student loan received';
  if (/AMERICAN EXPRESS|AMEX/.test(m)) return 'Payment to Amex';
  if (/VISA SIMPLII|SIMPLII.*VISA/.test(m)) return 'Payment to Simplii Visa';
  if (/MBNA/.test(m)) return 'Payment to MBNA Mastercard';
  if (/VISA, TD|TD\/BANQUE/.test(m)) return 'Payment to TD Visa';
  if (/CIBC/.test(m)) return 'Payment to CIBC';
  if (/CANADIAN TIRE|CDN TIRE|TRIANGLE/.test(m)) return 'Payment to Canadian Tire Mastercard';
  if (/WALMART|WAL-MART/.test(m)) return 'Payment to Walmart Mastercard';
  if (/CRA REVENUE/.test(m)) return 'CRA tax instalment';
  if (/ABM WITHDRAWAL|ATM/.test(m)) return 'Cash withdrawal';
  if (/WEALTHSIMPLE/.test(m)) return 'Wealthsimple';
  if (/E-TRANSFER/.test(m)) return /SEND/.test(m) ? 'E-transfer sent' : 'E-transfer received';
  if (/TRANSFER/.test(m)) return 'Transfer between accounts';
  if (/RETURNED PAYMENT/.test(m)) return 'Returned card payment';
  return stripNumbers(text).slice(0, 80) || 'Transfer';
}

// A statement name that matched receipts from one store, which it doesn't
// name (Amex shows some McDonald's as just their street), takes that store's
// name: at least two receipts, and at least three in four from that store.
// `pairs` is [{ description, merchant }] from matched receipts.
const nameKey = (text) => cleanName(text).toLowerCase();
function learnNames(pairs) {
  const seen = new Map();
  for (const { description, merchant } of pairs) {
    if (!description || !merchant) continue;
    const key = nameKey(description);
    if (!seen.has(key)) seen.set(key, []);
    seen.get(key).push(merchant);
  }
  const learned = new Map();
  for (const [key, names] of seen) {
    const counts = new Map();
    names.forEach((name) => counts.set(name, (counts.get(name) || 0) + 1));
    const [top, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
    const first = top.toUpperCase().split(/[^A-Z]/)[0];
    if (count >= 2 && count >= 0.75 * names.length && first && !key.toUpperCase().includes(first)) learned.set(key, top);
  }
  return learned;
}

// Amex names McDonald's in Toronto by street or corner only ("SPADINA AND
// DUNDAS", "196 BLOOR ST", "20 EGLINTON (RELO)"). Every receipt matched to
// such a line so far was McDonald's, so a name made only of Toronto street
// words, with a corner, a street number, "St", "East" or "(Relo)", is
// McDonald's. A single bare word ("Danforth") is left alone.
const STREETS = new Set(('yonge bloor queen king spadina dundas bathurst college dufferin eglinton danforth church wellesley '
  + 'temperance dupont ossington pape cosburn keele finch sheppard steeles lawrence clair front jarvis sherbourne parliament '
  + 'carlton gerrard adelaide richmond wellington bay university davenport harbord kingston jane weston islington kipling '
  + 'warden leslie bayview broadview coxwell woodbine charles portland').split(' '));
const STREET_EXTRAS = new Set(['and', '&', 'st', 'st.', 'street', 'ave', 'avenue', 'east', 'west', 'north', 'south', 'e', 'w', '(relo)', 'relo']);
function streetName(text) {
  const words = cleanName(text).toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 2) return null;
  let streets = 0;
  for (const word of words) {
    if (STREETS.has(word)) streets++;
    else if (!STREET_EXTRAS.has(word) && !/^\d+$/.test(word)) return null;
  }
  return streets ? "McDonald's" : null;
}

// ---------------------------------------------------------------------------
// Keys. The backfill's scheme: label|date|amount|name|n, with "xfer|" in front
// for Transfer and Income, where n counts the same line earlier in the run.
// `transactions` must be in a fixed order (lib/statement-files sorts them).
// ---------------------------------------------------------------------------
function assignKeys(transactions, rules = []) {
  const seen = new Map();
  const keys = new Map();
  for (const t of transactions) {
    const bucket = t.bucket || classify(t, rules);
    const parts = [label(t.account), t.date, round2(t.amount).toFixed(2), lineText(t)];
    if (['transfer', 'income'].includes(bucket)) parts.unshift('xfer');
    const base = parts.join('|');
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    keys.set(t, `stmt:${sha(`${base}|${n}`).slice(0, 40)}`);
  }
  return keys;
}

// The statement field saved on entries and matched receipts.
// `accountLast4` keeps two accounts with the same label apart (RYN-871);
// only the last 4 digits, never the full number.
function statementField(t) {
  return {
    account: label(t.account),
    ...(/^\d{4}$/.test(t.accountLast4 || '') ? { accountLast4: t.accountLast4 } : {}),
    date: t.date,
    amount: round2(t.amount),
    description: String(t.description || lineText(t)).slice(0, 120),
  };
}

// Saved statement lines with no accountLast4 that a statement file can now
// name (RYN-871, scripts/backfill-account-last4.js). Nothing stored on a
// saved line tells same-named accounts apart (label, key and description
// carry no digits), so the files decide: each file line finds its saved
// field the way a re-run does (alreadyInSlip), within the same account label
// only, and gives it the file's last 4. Every line of a label takes part, so
// one with no digits still claims its own field. Returns
// [{ doc, accountLast4, transaction }], one per doc.
function planLast4Backfill(transactions, docs) {
  const byLabel = new Map();
  for (const t of transactions) {
    const name = label(t.account);
    if (!byLabel.has(name)) byLabel.set(name, []);
    byLabel.get(name).push(t);
  }
  const fills = [];
  for (const [name, lines] of byLabel) {
    if (!lines.some((t) => /^\d{4}$/.test(t.accountLast4 || ''))) continue;
    const saved = docs.filter((d) => d.statement && label(d.statement.account) === name);
    for (const [t, hit] of alreadyInSlip(lines, saved)) {
      if (hit.how !== 'saved' || hit.doc.statement.accountLast4 || !/^\d{4}$/.test(t.accountLast4 || '')) continue;
      fills.push({ doc: hit.doc, accountLast4: t.accountLast4, transaction: t });
    }
  }
  return fills;
}

// One importReceipt payload for a charge.
function entryFor(t, bucket, { rule, learned, key }) {
  const amount = round2(t.amount);
  const text = lineText(t);
  let merchant;
  let category;
  let subCategory = null;
  let isSubscription = RECURRING.test(t.description || text);
  if (bucket === 'transfer' || bucket === 'income') {
    category = bucket === 'income' ? 'Income' : 'Transfer';
    merchant = bucket === 'income' ? (stripNumbers(text).slice(0, 80) || 'Income') : transferName(t.description || text, amount);
    isSubscription = false;
  } else {
    const known = learned.get(nameKey(text)) || streetName(text);
    merchant = known || cleanName(text);
    [category, subCategory] = guess(known || text);
    if (bucket === 'rent') {
      merchant = 'Rent';
      [category, subCategory] = ['Home', 'Rent'];
      isSubscription = true;
    }
    if (bucket === 'cardFees') [category, subCategory] = ['Other', /interest|regular purchases/i.test(text) ? 'Interest' : 'Card fee'];
    if (/^REGULAR PURCHASES \d/i.test(text)) merchant = 'Interest';
    if (isMedallionLaundry(t)) {
      merchant = 'Medallion Laundry';
      [category, subCategory] = ['Home', 'Laundry'];
      isSubscription = false;
    }
  }
  if (rule) {
    if (rule.merchant) merchant = rule.merchant;
    if (rule.category) [category, subCategory] = [rule.category, rule.subCategory || null];
    else if (rule.subCategory) subCategory = rule.subCategory;
  }
  return {
    schemaVersion: 1,
    idempotencyKey: key,
    merchant: String(merchant || 'Unknown').slice(0, 100),
    currency: 'CAD',
    total: Math.abs(amount),
    date: t.date,
    type: amount < 0 ? 'refund' : 'purchase',
    category,
    ...(subCategory ? { subCategory } : {}),
    isSubscription,
    source: { client: 'statement' },
  };
}

// Entries to add for charges with no receipt, and Transfer and Income lines.
// Never adds a charge already in Slip (a saved statement field or a used
// key), and never one that matched or may match a receipt, whatever its
// bucket. Pass every transaction read, in order, so keys and the one-to-one
// statement check are the same each run. Options:
//   docs          every Slip doc for the account (for statement fields)
//   matches       [{ receipt, transaction }] from matchToReceipts
//   unclear       [{ receipt, transaction }] from matchToReceipts
//   rules         saved rules
//   existingKeys  idempotency keys already used
//   keys          Map from assignKeys (made here when not given)
// Returns { entries: [{ transaction, bucket, args, statement }], skipped,
// invalid: [{ transaction, errors }] }.
function planEntries(transactions, { docs = [], matches = [], unclear = [], rules = [], existingKeys = new Set(), keys } = {}) {
  const inSlip = alreadyInSlip(transactions, docs);
  const taken = new Set([...matches, ...unclear].map((m) => m.transaction));
  const keyOf = keys || assignKeys(transactions, rules);
  const learned = learnNames([
    ...docs.filter((d) => d.statement && !isStatementEntry(d))
      .map((d) => ({ description: d.statement.description, merchant: d.merchant })),
    ...matches.map((m) => ({ description: lineText(m.transaction), merchant: m.receipt.merchant })),
  ]);
  const skipped = { alreadyInSlip: 0, matched: 0, unknown: 0, keyUsed: 0, zero: 0 };
  const entries = [];
  const invalid = [];
  for (const t of transactions) {
    const bucket = t.bucket || classify(t, rules);
    if (inSlip.has(t)) { skipped.alreadyInSlip++; continue; }
    if (taken.has(t)) { skipped.matched++; continue; }
    if (!ADDED_BUCKETS.includes(bucket)) { skipped.unknown++; continue; }
    if (!t.date || Math.abs(round2(t.amount)) < 0.005) { skipped.zero++; continue; }
    const key = keyOf.get(t);
    if (existingKeys.has(key)) { skipped.keyUsed++; continue; }
    const args = entryFor(t, bucket, { rule: findRule(t, rules), learned, key });
    const { errors } = validateImport(args);
    if (errors.length) { invalid.push({ transaction: t, errors }); continue; }
    entries.push({ transaction: t, bucket, args, statement: statementField(t) });
  }
  return { entries, skipped, invalid };
}

// The names learned from receipts already matched to a charge (see
// learnNames), for an account's docs.
function learnedFromDocs(docs) {
  return learnNames(docs.filter((d) => d.statement && !isStatementEntry(d))
    .map((d) => ({ description: d.statement.description, merchant: d.merchant })));
}

// A saved statement entry left in Other with no subCategory (the import's
// fallback, never a choice the user made) read again with today's rules.
// Returns the fields to update, or null when nothing would change. The name
// changes only when it is still the one the import made.
function recategorize(doc, { rules = [], learned = new Map() } = {}) {
  if (!isStatementEntry(doc) || doc.category !== 'Other' || doc.subCategory || !doc.statement?.description) return null;
  const { description, amount, account, date } = doc.statement;
  const t = { account, date, description, merchant: null, amount: Number(amount) };
  t.kind = lineKind(t, /chequing|savings/i.test(account || '') ? 'bank' : 'card');
  const bucket = classify(t, rules);
  const args = entryFor(t, bucket, { rule: findRule(t, rules), learned, key: null });
  if (args.category === 'Other' && !args.subCategory) return null;
  const changes = { category: args.category };
  if (args.subCategory) changes.subCategory = args.subCategory;
  if (doc.merchant === cleanName(description) && args.merchant !== doc.merchant) {
    changes.merchant = args.merchant;
    changes.merchantKey = merchantKey(args.merchant);
  }
  if (args.isSubscription && !doc.isSubscription) changes.isSubscription = true;
  return changes;
}

module.exports = {
  REASONS,
  planLast4Backfill,
  MEDALLION_RENT_MIN,
  reviewCharges,
  freeReceipts,
  markedReceipts,
  planMarks,
  streetName,
  recategorize,
  learnedFromDocs,
  label,
  ruleProblems,
  findRule,
  classify,
  alreadyInSlip,
  matchToReceipts,
  cleanName,
  guess,
  learnNames,
  assignKeys,
  statementField,
  planEntries,
};
