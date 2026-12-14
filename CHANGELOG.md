# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

### Added
- **Connect Slip to Claude on the web**: Settings now gives a link with the token built in, for apps like claude.ai that can't send a token separately. Treat the link like a password; revoking the token turns it off. Settings offers two choices: Full access (look up spending and save receipts on one connection, for your own Claude) and Add receipts only. (PLA-151)
- **Ask your AI assistant about your spending**: a Full access token from Settings lets Claude or ChatGPT look up monthly totals, receipts, budgets and points, using the same numbers as the web app. Add-receipts-only tokens can't read.
- **A text when receipt reading breaks**: three times a day Slip checks for a run of failed receipts, Gemini key or quota errors, and texts Twilio couldn't deliver to Slip, and texts the owner only if something is wrong, at most once a day per problem. The owner can turn these texts off in Settings, and a Gemini key or quota problem on a photo is now recorded as itself instead of a vague read error, so the check catches it. (RYN-903)
- **Export receipts to CSV**: Export CSV on the Receipts list downloads every receipt matching the current search and filters, not just the ones loaded, ready to open in Excel or Sheets. Transfer and Income show in the category column. (RYN-864)
- **Delete a receipt**: the receipt panel has Delete receipt, with a confirm step. It removes the receipt and its photo, and a later statement import won't add that card charge back. (RYN-865)
- **See the card charge on a receipt**: the receipt panel shows the card or bank line a statement import matched to it, with the account, date, amount and the statement's description. (RYN-868)
- **Charges with no receipt**: the Receipts filter has "From statements, no receipt", listing every card and bank charge saved from a statement without a receipt (transfers and income left out), so purchases that were never photographed are easy to spot. (RYN-868)
- **Budgets on the monthly recap**: each budgeted category shows what's left or how far over, and budgets can be set or changed from the recap page, the same as the BUDGET text. (RYN-866)
- **Spending page**: a year at a glance, with the total, a bar for each month, every category and the top stores, using the same numbers as the monthly recaps. Pick any year with receipts. (RYN-869)
- **Subscriptions list**: the Spending page lists recurring charges from receipts and statements, with how often each charges, its usual amount, the last charge and what it costs a month and a year. Ones that seem to have stopped sit apart and aren't counted in the total. Rent is housing, so it stays out of the list and totals. (RYN-867)
- **Cards & accounts**: the Spending page lists each card and bank account found in imported statements, with the dates it covers, months with no charges, and "No statement since Oct 2026" when one has gone quiet, so a missing import is easy to spot. Statement imports now keep each account's last 4 digits (never the full number), so two accounts with the same name, like two Simplii chequing accounts, show apart; lines saved earlier get them from a re-read of the statement files. (RYN-871)
- **Add a cash purchase by hand**: Add cash purchase on the Receipts list saves a purchase with no receipt (store, date, total, category and an optional note). It counts in totals and budgets like any receipt, gets the same duplicate checks, and shows as entered by hand. (RYN-870)
- **See what year Slip read**: when Slip corrected a photo receipt's year, the receipt panel and its flag show the date as it was first read, such as "read as Nov 2, 2024", so a wrong correction is easy to spot. (RYN-929)
- **Statement import reads MBNA and Simplii Cash Back Visa**: MBNA Mastercard CSVs and PDFs and Simplii Visa PDFs now import, each account is named from its folder, a balance transfer into chequing counts as a transfer in rather than a card payment, and more restaurants and stores get the right category and name.

### Changed
- **Explain this charge notes remember what they answered**: each note is saved with the flags it was about, so the note still makes sense after the flags change. Notes are still acted on later, not automatically. (RYN-868)

### Fixed
- **Cards & accounts showed the same card twice**: older statement lines saved as "Amex Marriott" or "Simplii chequing" now show under Amex Marriott Bonvoy and Simplii No Fee Chequing. Older lines with no last 4 join the account when there's only one of that name; when there are two (the Simplii chequing accounts) they show as "account not known" without a missing-months or no-statement warning, rather than guessing. (RYN-871)
- **Statement imports used up the daily receipt limit**: charges saved from a statement and receipts added by an AI assistant counted toward the 100-a-day and 25-an-hour texting limits, so a big statement import blocked texting receipts for a day. Now only receipts you text or enter yourself count; AI imports keep their own per-token limit.
- **Receipt texts could stall after Slip answered Twilio**: reading a texted receipt ran after the webhook had replied, when the server may slow it to a crawl. Each text is now saved first and read by its own worker, so it always finishes, and Twilio still gets its answer within seconds. (RYN-112)
- **Laundry top-ups filed as rent**: a Medallion charge under $100 from a statement is a laundry-card top-up, so it now files as Home: Laundry even when a saved rule says Medallion is rent.
- **Statement re-runs kept finding the same charges**: when several same-amount charges sat near one receipt, only the first was recorded on its review mark, so every later import offered the rest again. The mark now keeps all of them, and a receipt waiting for review is no longer linked to a different charge; a later charge that may be it joins its mark instead of being added. (RYN-902)
- **Fewer statement charges in Other**: cloud, software and AI bills get the same subcategories as their receipts, McDonald's shown by street name on Amex is named McDonald's, and climbing, massage, transit and events land in their categories. Card cash back now counts as income instead of a refund, and student loan money into chequing as a transfer. Entries already saved in Other can be re-sorted the same way. (RYN-902)
- **MBNA history PDFs lost later months**: a PDF holding several MBNA statements read only the first; each statement in it is now read and checked on its own. (RYN-902)
- **Vague web app errors**: opening or saving a receipt or item without an id, or retrying a failure with nothing stored to read, showed a generic server error instead of saying what was wrong. (RYN-878)
- **Replayed and re-read receipts skipped the checks**: receipts saved by the replay and reparse scripts now get the same check marks as a texted receipt, judged by when it first arrived, and a blank re-read no longer wipes a good receipt. (RYN-880)
- **Retry from the web app couldn't read receipts once deployed**: the retry never had access to the Gemini key, so every retry failed. (RYN-75)
- **Receipt photos read 2 years early**: when the year on a photographed receipt comes out 1 to 3 years before it was sent and only one year fits, Slip first reads it again on the stronger model and uses that read if its date makes sense; if not, it uses the one year that fits, says so in the reply and keeps the receipt flagged to check. Imported receipts are left as they are. (RYN-73)

## [1.7.0] — 2026-11-06

### Added
- **Web app**: sign in with your phone to browse, search, filter, edit and retry receipts, with real page addresses and a layout that works on phones. Only the approved phone numbers that can text Slip can use it. (CIV-182, CIV-1031, CIV-1089, CIV-1104)
- **Items list**: a searchable list of everything bought, with quantities and store item numbers (Target, IKEA). Items count as verified only after you approve them.
- **Notifications and monthly recap**: failed receipts and monthly recaps share one Notifications page. Each recap opens as a full page with every category, the change from the month before, top stores and that month's receipts. Recap texts can be turned off in Settings. (CIV-1073)
- **Points page**: loyalty balances from the latest receipt that printed one, grouped by program (PC Optimum, Scene+, Be Well, moi), with what they're worth at least and six months of points earned. (CIV-1130)
- **Save receipts through your own AI assistant**: a token from Settings, which you can revoke and which can only add receipts, lets Claude or ChatGPT read a receipt and save it. Retries never save twice, imports are capped at 10 an hour, and the assistant must say which currency the receipt is in. (#40, CIV-434)
- **Bulk import from email**: an AI assistant reads old receipt emails and a local script loads them all at once, through the same checks as every other receipt. (CIV-1129)
- **Card and bank statement import**: one command matches each charge to its receipt, flags unclear ones, saves the rest (rent, bills, transfers, income) and skips charges already in Slip. (CIV-1186)
- **Target history import**: past Target purchases can be imported item by item without creating duplicates.
- **Transfer and Income categories**: card payments, moves between your own accounts and pay are tracked, but left out of every spending total and budget. (CIV-1189)
- **Several receipts in one text**: Slip first works out which photos belong together, then saves and confirms each receipt separately. A long receipt across several photos is still one receipt. (CIV-1113)

### Changed
- **Receipts that need a second look are flagged**: a likely wrong year, amounts that don't add up, a missing date or items, or a possible duplicate. The web app has a Flagged filter that shows why, with "Looks right" to clear it or "Explain this charge" to leave a note. Flags that need nothing from you have a dashed outline. Flagged receipts keep their photo past the 30-day photo cleanup. (CIV-431, CIV-432, CIV-433, CIV-1194)
- **Every new receipt gets the same checks**: texts, retries and AI imports used to each run their own copy, so fixes reached one and not the others. (CIV-1132)
- **Monthly numbers use the date on the receipt**: TOTAL, SUMMARY, BUDGET, the weekly budget text, the recap and the assistant now agree. Receipts with no date count in the month they were sent. (CIV-1112)
- **Totals no longer mix currencies**: a US$45 receipt was added into CAD totals. Totals and budgets are now CAD only, and other currencies show on their own "Also spent" line. (CIV-186)
- **Repeat purchases are kept**: two identical coffees in one day used to count as a duplicate. Only a resend within 10 minutes is dropped now; a later match is saved and flagged. (CIV-203)
- **Old failure records are cleaned up**: a daily job deletes closed failure records, with their pasted text and unused photos, 90 days after closing. It only logs what it would delete until switched on.

### Fixed
- **Wrong receipt years**: a clearly printed 2026 was read as 2024, and Loblaws' year-first dates as 2019. The receipt reader now gets today's date and a hint about Loblaws' date order.
- **Store names changed by mistake**: "Metrolinx" became Metro and "Uber Eats (Walmart)" became Walmart. Known store names now only match as whole words, and not in brackets after another name. (CIV-199, CIV-1159)
- **Retry saved duplicates**: retrying an already-recovered receipt, or double-clicking Retry, saved extra copies and paid for extra AI reads. Retries now run one at a time, capped at 10 an hour. Failed pasted texts keep their text so they can be retried. (CIV-181)
- **False "failed" messages after a save**: a problem after saving, such as the confirmation text failing, no longer reports a failure or invites a retry that saves a duplicate. (CIV-195, CIV-196)
- **Bad edits overwrote good data**: impossible dates, invalid currencies, totals like "1,234.50" (saved as 1) and junk item values are now rejected with a clear message. (CIV-185)
- **BUDGET accepted any word**: a misspelled category created a budget that never matched anything. It now replies with the valid categories instead.
- **Text messages hung on a database error** during the duplicate check, until Twilio retried.
- **Web app bugs**: phone sign-in broke, "Load more" crashed, receipt photos didn't load, and the inbox went blank while the database was being set up.

### Security
- **The AI-import address turns away junk requests** before touching the database, so a flood of bad requests can't delay real imports. (CIV-201)
- **Dependency updates**: fixed known vulnerabilities, including a critical one in the backend and several high ones in the web app. (CIV-202)

## [1.6.2] — 2026-08-01

### Fixed
- **Receipt parsing accuracy**: fixed several parsing bugs found in a manual audit — a null `total` no longer slips past the Flash→Pro retry, ambiguous abbreviated dates (MM/DD/YY vs DD/MM/YY vs YY/MM/DD) are now inferred per-receipt instead of assumed, merchant names are no longer hallucinated or confused with app pickup-location names, and multi-unit line items now carry a `quantity` instead of collapsing into one combined-price entry. Non-receipt text messages (e.g. mistyped commands) no longer save empty junk receipts.
- **Location field**: rejected the literal strings "undefined"/"null" instead of saving them as the receipt's location.
- **Duplicate detection**: an audit found 14 real purchases logged 2-3 times each, undetected because duplicate matching compared merchant names case-sensitively (e.g. "OLD NAVY" vs "Old Navy" didn't match). Duplicate checks now compare a normalized merchant key instead. Backfilled the key onto all existing receipts and removed the 14 confirmed duplicates.
- **Empty item list retry**: extended the Flash→Pro retry guard to also fire when a receipt parses with zero items — found a purchase where one parse attempt lost the entire item list despite a valid total.
- **Refund totals inflating spending reports**: refund amounts weren't consistently stored as negative, so 3 of 4 refunds were being added to TOTAL/SUMMARY spend instead of subtracted. Refund sign is now enforced at write time regardless of what the parser returns.
- **Voided POS lines hallucinated as fake charges**: a cancelled item (rung up then voided at the register) was being turned into extra fabricated line items instead of netting to zero. Corrected one affected receipt and added a prompt instruction to recognize the void pattern going forward.

## [1.6.1] — 2026-07-24

### Fixed
- **Dependency Upgrades (Security)**: Upgraded `axios` to `1.18.1` and `protobufjs` to `7.6.5` in `functions` to address 9 open Dependabot security vulnerabilities. Also updated `firebase-functions`, `firebase-admin`, and `@google-cloud/logging` to their latest versions.

## [1.6.0] — 2026-07-12

### Added
- **Monthly digest** (`exports.monthlyDigest`): Scheduled function (1st of each month, 9 AM ET) that sends each allowlisted user last month's total and category breakdown via SMS. Skips users with no receipts that month.
- **Weekly budget check** (`exports.weeklyBudgetCheck`): Scheduled function (Sundays 6 PM ET) that sends each user their current-month budget status. Over-budget categories are marked with a warning, and approaching-limit (≥80%) categories are marked as near limit. Skips users with no budgets set.
- **`lib/digest.js`**: Shared logic for `sendMonthlyDigest` and `sendWeeklyBudgetCheck`.
- **`query.getLastMonthStats`**: Query helper for previous-month receipts, used by the monthly digest.
- **Gemini timeouts**: All `model.generateContent` calls now wrapped with `Promise.race` against a 90-second timeout (`GEMINI_TIMEOUT_MS`). Previously, a hung Gemini call could stall indefinitely.
- **`fetchMedia` timeout**: Each fetch in the Twilio media redirect loop now uses `AbortController` with a 20-second per-request timeout (`FETCH_MEDIA_TIMEOUT_MS`). Previously, a slow CDN could hang the function.
- **Firestore index**: Added composite index on `from + merchant + total + date` to support the new date-based duplicate check query.
- **`scripts/reparse.js`**: Re-parse one or more receipts from their stored GCS images and update Firestore in place. Supports `--dry-run`. Useful after prompt changes to fix historically bad parses.
- **`scripts/setup-lifecycle.js`**: Applies GCS lifecycle rule to auto-delete `receipts-temporary/` objects after 30 days. Was previously documented in the changelog but never actually configured.

### Fixed
- **Duplicate detection across days**: `findDuplicate` now runs a second query matching `merchant + total + date` with no time window, so re-uploading an old receipt days later is correctly rejected. Previously only a 10-minute recency window was checked.
- **Old Navy merchant normalization**: Added "old navy" to the normalization map so "OLD NAVY" and "Old Navy" both resolve to "Old Navy", enabling duplicate detection to match across casing variants.
- **Null date re-parse**: Image receipts that return `date: null` from Gemini Flash now automatically retry with the Pro model. Every real receipt has a date; a null result from Flash indicates a missed extraction.
- **Confidence saved to Firestore**: Receipt `confidence` score (from Gemini) is now persisted alongside the receipt document, enabling future queries for low-confidence entries.
- **Confidence not saved on replay**: `replay.js` was not carrying `raw.confidence` through to Firestore, unlike the main handler. Now consistent.
- **Duplicate SMS message**: Removed "recently" from the duplicate notification message since the match may be against a receipt logged days prior.
- **Missing date user warning**: If a receipt saves with no date (after all fallbacks), the confirmation SMS now tells the user and invites a re-send.

### Changed
- **Gemini prompt**: Tightened date extraction guidance ("check top, bottom, header, footer"), made item completeness explicit ("include every line item, do not skip"), and added clarity on zero-total loyalty receipts.
- **Dependency Upgrades**: Upgraded `firebase-admin` to `^14.1.0`, `@emnapi/core` to `^1.11.2`, and `@emnapi/runtime` to `^1.11.2` in `functions` (merges Dependabot PR branches).
- **Progressive onboarding and contextual tips**: Simplified the welcome message to introduce Slip and invite users to text a photo, screenshot, or paste receipt text. Added contextual tips that surface commands dynamically (e.g., suggesting `TOTAL` after their first logged receipt, and suggesting `BUDGET` when `TOTAL` is run without active budgets). Separated greetings (`HELLO`, `HI`, etc.) from help keywords (`INFO`, `HELP`) to deliver targeted welcome vs. command list responses. Bypasses the Flash model and routes first-time user receipts directly to the Pro model (`gemini-pro-latest`) to guarantee maximum accuracy and quality for their initial experience.

## [1.5.1] — 2026-06-18

### Fixed
- Double line break before TOTAL hint message.
- Updated tests to account for async IIFE receipt processing pattern and reworded error messages.

## [1.5.0] — 2026-06-18

### Added
- **TOTAL command overhaul**: `TOTAL` now defaults to last 30 days with a hint to try `TOTAL MONTH` or `TOTAL YEAR`. Added `TOTAL MONTH` (current month), `TOTAL YEAR` (current year), and `TOTAL 30` (explicit 30-day window). Fixed "1 receipts" grammar bug.
- **Randomized error openers**: Error SMS messages now open with a randomly chosen casual exclamation (Uh oh!, Whoops!, Whoopsie!, Shoot!, Dang it!, Oh no!, Yikes!, That wasn't supposed to happen!) instead of a static prefix.

### Changed
- Rewrote error messages (rate limit, too many attachments, unreadable image, text too long, invalid budget syntax, receipt parse failure) to be friendlier and drop technical details like MB limits.

## [1.4.0] — 2026-06-18

### Added
- **Permanent and Temporary Image Routing**: Route receipt images saved in Google Cloud Storage into either `receipts-temporary/` (for auto-deletion after 30 days) or `receipts-permanent/` (for indefinite retention) based on validated receipt properties. Specifically, images are saved to `receipts-permanent/` if the receipt total is $100 or higher, the category is "Health" or "Home", the extraction confidence is low (< 0.8), or the merchant matches "ikea" (case-insensitive). All other receipt images default to `receipts-temporary/`. (resolves Linear issue AI-87)
- **First-Time User Onboarding & Greetings**: Intercept greeting/help/info keywords (`HELLO`, `HI`, `START`, `HELP`, `INFO`, etc.) to send a user-friendly onboarding welcome message. Additionally, intercept receipt parsing failures for first-time users (who have zero receipts logged in the database) and guide them with the same onboarding message rather than returning raw parser error details.
- **Extended Gemini Spending Tools**: Added `merchant` and `category` query filters to the `getSpendingTotal` and `getSpendingByCategory` tool definitions and backend logic.
- **Search Receipts Tool**: Implemented a new `searchReceipts` Gemini function-calling tool that searches receipts by merchant name, category, subcategory, or item name matches (case-insensitive partial match), with support for minimum/maximum amount constraints and dates.
- **Budgeting System & Targets**: Added a Firestore-backed `budgets` collection. Designed SMS commands `BUDGET` (lists active budgets and percentage spent this month) and `BUDGET <category> <limit>` (sets a limit for a category). Integrates budget progress inside success SMS receipts confirmations (e.g. `Budget: $25.50/$500 spent ($474.50 left)`). Exposes `setCategoryBudget` and `getBudgetStatus` function-calling tools to Gemini for natural language query/set capabilities.
- **Firestore Security Hardening**: Added rules to `firestore.rules` to block client-side access to the new `budgets` collection.
- **Line-Item Category Splits**: Extended the Gemini Vision prompt in `gemini.js` to extract individual categories for each line item on the receipt (e.g. at Walmart, milk is classified as "Grocery", socks as "Shopping"). The validation layer sanitizes these category assignments with robust fallback to the receipt's main category.
- **Granular Spending Aggregations**: Created a shared spending aggregation utility in `query.js` to sum category spending at the item level. Apportions receipt differences (such as tax, tips, or discounts) back to the main category, ensuring exact dollar-for-dollar calculations. Used this utility across all budgets, SMS summaries, and Gemini spending tools.
- **Smart Subscription Tracking**: Extended the Gemini extraction schema and receipt validation layer to flag subscriptions with an `isSubscription` boolean. Added a new `getSubscriptions` query tool to fetch and aggregate active subscription overhead (last 60 days) grouped and deduplicated by merchant.
- **Merchant Name Normalization Map**: Added a centralized `MERCHANT_NORMALIZE_MAP` in `lib/config.js` that maps various raw merchant spelling and casing styles to canonical versions, including suffix/substring matching (e.g. `'Walmart Supercenter'` → `'Walmart'`). Applied at write time in `validate.js` and at read time in `spending-tools.js` for correct aggregation without database backfills.
- **Natural Language Spending Query CLI**: Added `scripts/ask.js` — a local CLI tool powered by Gemini function calling that answers natural language questions about spending (e.g. `node scripts/ask.js "how much did I spend last month?"`).

### Changed
- **Minimum Instance Warm-up**: Set `minInstances: 1` to keep one Cloud Run instance always alive, eliminating cold start timeouts (Twilio's 15s webhook limit was regularly exceeded after idle periods or deployments).
- **Async Receipt Processing**: ACK Twilio immediately on receipt submissions and process (Gemini parsing, Firestore save) in the background. Prevents Twilio webhook timeouts on image receipts where Gemini can take 15–30 seconds. Result SMS is sent when processing completes.
- **Centralized Configurations**: Refactored the storage routing logic (prefixes, thresholds, categories, merchants) and onboarding greeting assets (keywords, message copy) out of `image-store.js` and `index.js` and into the central `lib/config.js`.
- **Latency Optimization and Parallelization**: Parallelized Twilio media downloads, GCS uploads, and Firestore duplicate checking using `Promise.all`, reducing webhook execution time by up to 2-3 seconds for multi-image messages.
- **Function Resource Optimization**: Configured memory allocation to `512MiB` and concurrency to `1` in `functions/index.js` to prevent OOM failures under concurrent request spikes.

### Fixed
- **Missing Firestore Composite Index (primary root cause)**: Added `from ASC + createdAt ASC` composite index to `firestore.indexes.json`. `checkRateLimit` uses a range query (`createdAt >= 24h ago`) that requires this index — its absence caused `FAILED_PRECONDITION` on every single request, crashing the handler before any response was sent. Wrapped `checkRateLimit` in `.catch()` to fail open on future index/Firestore errors.
- **Gemini Model Update**: Updated receipt parsing models from the defunct `gemini-3.1-pro` (404 since May 2026) to `gemini-flash-latest` (Flash tier) and `gemini-pro-latest` (Pro fallback). This restores receipt image and text parsing, which has been broken since late May.
- **CI Dependency Resolution Conflict**: Added `firebase-admin` package override to enforce root-level version alignment (`^14.0.0`), correcting the npm ERESOLVE crash on the Functions CI server.
- **Two-Tier Rate Limiting**: Redesigned `checkRateLimit` to check both hourly (25/hr) and daily (100/day) limits in a single Firestore read, supporting bulk backfills while preventing spam.
- **Twilio Webhook Verification Hardening**: Enforced signature validation unconditionally; removed insecure `?token=` query parameter fallback that exposed `TWILIO_AUTH_TOKEN` in Cloud Run request logs.
- **firebase-admin v14 API Compatibility**: Added polyfill for `admin.firestore()` and `admin.storage()` top-level getters, fixing crashes in local scripts after the v14 modular SDK upgrade.
- **Replay Script Credential Propagation**: Fixed `scripts/replay.js` not writing secrets to `process.env`, causing 401 Twilio and 403 Gemini errors during local replay runs.
- **Missing Firestore Indexes**: Added composite indexes for date-range queries in `spending-tools.js` and `isSubscription`-scoped queries, fixing "missing required index" errors.
- **Storage Bucket Not Configured in Local Scripts**: Fixed `admin.initializeApp()` to always pass `storageBucket`, resolving bucket errors when running scripts locally.





## [1.3.2] — 2026-06-17

### Changed
- **Roadmap restructuring**: Restructured the project roadmap into a top-level `ROADMAP.md` indexing specialized sub-roadmaps under the `docs/` directory (`docs/FEATURES.md`, `docs/PRODUCT.md`, and `docs/TECHNICAL.md`) for cleaner tracking. (resolves Linear issue AI-86)
- **Dependency upgrades**: Upgraded `firebase-admin` to `^14.0.0` and `@google-cloud/logging` to `^11.2.3` (merges Dependabot PR branches).

## [1.3.1] — 2026-06-17

### Security
- **CVE: js-yaml DoS vulnerability**: Added `js-yaml ^4.2.0` override to resolve the quadratic-complexity DoS vulnerability (CVE-2026-53550 / GHSA-h67p-54hq-rp68) in nested dependencies via Jest's dependency chain. (resolves Linear issue AI-84)
- **CodeQL: Incomplete URL substring sanitization**: Replaced `startsWith` substring assertions in `twilio.test.js` with exact `toContain` matches to satisfy CodeQL's security scanning alerts (js/incomplete-url-substring-sanitization). (resolves Linear issue AI-85)

## [1.3.0] — 2026-06-17

### Added
- **AI spending query tools & CLI**: Introduced five Gemini function-calling tools (`getSpendingTotal`, `getSpendingByCategory`, `getTopMerchants`, `getRecentReceipts`, `getMonthlySummary`) and a CLI utility at `functions/scripts/ask.js` to query spending in natural language.

### Fixed
- **Local replay script storage**: Passed `storageBucket` to `admin.initializeApp` inside `functions/lib/admin.js` to ensure local replay scripts resolve image paths correctly.
- **Local replay script env & index**: Set `TWILIO_*` and `GEMINI_API_KEY` in `process.env` inside the replay script, and added the composite index `(from, merchant, total, createdAt ASC)` in `firestore.indexes.json` for duplicate checking.
- **Cloud Build npm resolution**: Added `@emnapi/core` and `@emnapi/runtime` as dev dependencies in `functions/package.json` to prevent Cloud Build deployment lockfile mismatches on Linux.

### Security
- **Dependency overrides**: Patched CRLF injection in `form-data` (override to `^4.0.6`) and DoS/shadow vulnerabilities in `protobufjs` (override to `^7.6.4`) in `functions/package.json`.

## [1.2.6] — 2026-06-17

### Security
- **CVE: @grpc/grpc-js malformed message/request crashes**: Added `@grpc/grpc-js ^1.14.4` override to force the patched version, resolving Dependabot alerts #8 and #9 introduced transitively via `@google-cloud/logging`.
- **CodeQL: Incomplete URL substring sanitization** (remediation): Hardened hostname assertions in `twilio.test.js` by replacing `endsWith()` checks with exact matches for the expected Cloud Functions URL. This resolves the remaining CodeQL alerts where a trusted hostname suffix could be preceded by an arbitrary host.

### Fixed
- **Allowlisted Twilio fallback**: inbound messages from approved phone numbers now continue even if Twilio signature validation is unavailable or mismatched, restoring receipt logging while still rejecting unknown senders.
- **Replay backfill**: `functions/scripts/replay.js` now backfills all eligible unprocessed inbound MMS instead of only the last 10 messages, handles multi-photo messages, and stays silent by default to avoid SMS spam.
- **Local Firestore auth fallback**: admin scripts now use a local service-account JSON file or Application Default Credentials, so replay/query/delete no longer depend on `gcloud` being installed.
- **Gemini latest aliases**: receipt parsing and local Gemini probes now use the live `gemini-flash-latest` and `gemini-pro-latest` aliases.

## [1.2.5] — 2026-05-30

### Fixed
- **Screenshot parsing fallback**: Added an OCR-based retry path when Gemini vision parsing fails, plus more tolerant JSON extraction and clearer SMS error hints when a receipt can't be read.

### Security
- **CodeQL: Incomplete URL substring sanitization** (`js/incomplete-url-substring-sanitization`): Replaced `String#includes()` URL assertions in `twilio.test.js` with `startsWith()` for full protocol+host prefix checks (anchors match to the start of the URL) and `new URL().hostname` / `new URL().pathname` parsing for host-fragment and path checks. Eliminates the pattern where a trusted hostname could pass a substring check by appearing anywhere in a crafted URL.
- **CodeQL: Workflow does not contain permissions**: Added `permissions: contents: read` to the `test` job in `functions-ci.yml`, pinning `GITHUB_TOKEN` to least-privilege read-only access instead of inheriting the default write scope.

## [1.2.4] — 2026-05-27

### Changed
- **Gemini parsing refactoring (Priority 1)**: Extracted the authoritative PROMPT and all Gemini Vision logic (Flash primary + Pro fallback on low confidence, JSON cleanup, multi-image support) into a new shared `functions/lib/gemini.js`. Both `lib/receipt.js` (production) and `scripts/test-parse.js` now delegate to it, eliminating duplication. The shared module is usable from both Cloud Functions (secret-based) and local scripts (env var).
- **Centralized config (Priority 2)**: Created `functions/lib/config.js` and moved all magic numbers/limits (image sizes, media attachments, body text length, rate limiting, duplicate window, function timeout) into one place. Updated `index.js` and `store.js` to use it. Error messages now stay in sync automatically.
- **Twilio URL generation tests (Priority 3)**: Added unit tests for the complex `buildRequestUrls` function (and `parseForwardedValues`) in `lib/twilio.js`. Exported the helpers for testability. Covers forwarded headers, path variants, Cloud Functions URL generation, and fallback behavior. 8 new tests added.

## [1.2.3] — 2026-05-26

### Added
- **Functions CI**: Added a GitHub Actions workflow that runs `npm ci`, `npm test`, and `npm run check:release` for function, Firebase runtime, and Firestore index changes.

### Fixed
- **Dependency vulnerabilities**: Updated the npm lockfile and added a `uuid` override to resolve the moderate npm audit findings reported by GitHub.

## [1.2.2] — 2026-05-26

### Fixed
- **Twilio webhook authentication**: invalid Twilio signatures are rejected with `403 Forbidden` even when the sender is allowlisted, restoring fail-closed request authentication.
- **Twilio runtime config resolution**: Twilio validation, SMS replies, and media fetches now read the mounted runtime config path consistently instead of calling duplicate secret params directly.
- **Signed smoke test config**: `npm run smoke` now loads local `.env` values and falls back to Firebase Secret Manager, so it works without duplicating production config locally.
- **Signed smoke test signatures**: smoke tests now use Twilio's official signature helper and the webhook accepts exact URL signatures alongside Twilio's normalized URL validation.
- **LAST command accuracy**: `LAST` now queries the sender's newest receipt directly instead of sampling recent global receipts and filtering locally.

## [1.2.1] — 2026-05-20

### Added
- **Startup runtime health logging**: The `sms` function now logs a one-time startup health summary per revision, including whether `ALLOWED_PHONES`, `WEBHOOK_URL`, Twilio credentials, and Gemini credentials are actually loaded in production.
- **Signed production smoke test**: Added `functions/scripts/smoke.js` and `npm run smoke` to exercise the live webhook with a correctly signed synthetic Twilio request and verify that a reply SMS is emitted.
- **Webhook failure check script**: Added `functions/scripts/check-webhook-health.js` and `npm run check:webhook-health` to flag repeated inbound Twilio `11200` webhook failures.
- **Release check script**: Added `functions/scripts/release-check.js` and `npm run check:release` to catch Firebase runtime drift and missing required Firestore indexes before deploy.

### Fixed
- **Media fetch CDN redirect**: The strict `ALLOWED_MEDIA_HOSTS` check was applied to every redirect in the chain, blocking Twilio CDN redirects to S3 or CloudFront. Now only the initial webhook-supplied URL is validated against the allowlist (SSRF protection on user-controlled input); CDN redirects enforce HTTPS only.
- **Function timeout**: Default Cloud Run timeout of 60s was too short for Gemini Flash + optional Pro fallback. Increased to 180s.
- **Index-light command path**: `LAST` and hourly rate limiting no longer depend on Firestore composite indexes for `from + createdAt`, so inbound command replies do not hard-fail if indexes lag behind deployment.
- **Runtime config loading**: `ALLOWED_PHONES` and `WEBHOOK_URL` now resolve cleanly through the same runtime-health path used for startup diagnostics instead of silently drifting between local envs and deployed secrets.
- **Twilio config drift recovery**: `ALLOWED_PHONES` and `WEBHOOK_URL` are now mounted as Firebase secrets in production, which closes the gap between local `.env` analysis and actual runtime config.

### Changed
- **Firebase runtime alignment**: `firebase.json` now targets `nodejs22`, matching `functions/package.json` and avoiding the stale Node 20 deployment path.
- **Operational docs**: env examples document the production secret set, deploy order, smoke testing, and webhook health checks.
- **Twilio webhook handling**: Allowed senders currently bypass strict Twilio signature rejection while signature mismatches remain logged, restoring service without hiding the underlying validation issue.

## [1.2.0] — 2026-05-05

### Added
- **Confidence-Based Fallback**: The system now requests a `confidence` score from Gemini. If the primary `gemini-3-flash` model returns low confidence (< 0.8), it automatically falls back to `gemini-3.1-pro` for a more accurate re-parse.
- **Item Count in SMS**: Confirmation messages now include the number of items extracted (e.g., `(Grocery, 8 items)`).
- **Low Confidence Warning**: If the final extraction confidence is still low (< 0.7), the confirmation SMS is prefixed with a warning.
- **Message Idempotency**: Added a check for Twilio `MessageSid` at the beginning of the function. Exact retries from Twilio are now handled instantly without invoking the Gemini API or Storage.
- **Hourly Rate Limiting**: Added a safety valve to limit the number of receipts logged per phone number per hour (default: 15). Protects against abuse and accidental loops.
- **SMS Text Commands**: Added support for direct querying via SMS. Use `TOTAL` (monthly spend), `SUMMARY` (category breakdown), `LAST` (latest receipt), or `INFO`.
- **Duplicate Detection**: Implemented a check to prevent redundant receipt entries by matching merchant, total, and sender within a 10-minute window.
- **Dependabot Configuration**: Enabled weekly automated `npm` dependency updates for the `functions` directory via `.github/dependabot.yml`.
- **User Blocklist (Roadmap)**: Added a strategy for blocking abusive users using a Firestore `blocklist` collection with salted SHA-256 hashes for privacy.

### Fixed
- **Structured JSON Logging**: Migrated from `console` to `firebase-functions/logger` for better observability and filtering in Google Cloud Logs. Includes relevant metadata like `messageSid` and masked phone numbers.
- **Storage Path Sanitization**: Implemented alphanumeric sanitization for `messageSid` in `functions/lib/image-store.js` to prevent potential path traversal vulnerabilities in Cloud Storage.
- **PII Masking in Logs**: Added `maskPhone` utility to `functions/index.js` to hide all but the last 4 digits of phone numbers in console logs, preventing accidental exposure of personal data.

### Changed
- **Dependency Upgrades**: Upgraded `twilio` to v6.0.0 and `@google/generative-ai` to v0.24.1. Core Firebase SDKs are verified as up-to-date.
- **Gemini Model Upgrade**: Upgraded the parsing pipeline to use the 2026 fleet: `gemini-3-flash` as the primary model and `gemini-3.1-pro` as the fallback for maximum accuracy and reasoning.
- **Security Housekeeping**: Removed the deprecated and unused `functions/lib/telegram.js` library following the migration to Twilio.

---

## [1.1.3] — 2026-05-05


### Fixed
- **Webhook authentication restored**: removed temporary Twilio signature bypass and added robust validation across forwarded host/protocol URL variants.
- **Allowlist fail-closed**: missing `ALLOWED_PHONES` now rejects requests instead of allowing all senders.
- **Media fetch hardening**: restricted media downloads to approved Twilio HTTPS hosts with controlled redirect handling to block SSRF and credential forwarding to arbitrary domains.
- **Input abuse limits**: added bounds for max attachments, per-image size, total media size, and max text body length.
- **Error response sanitization**: removed internal exception details from user-facing SMS errors.
- **Security housekeeping**: removed tracked log artifacts and added ignore rules for logs, local service account key files, and assistant-local markdown artifacts.
- **Dependency vulnerability remediation**: added dependency overrides and lockfile updates resolving Dependabot/npm audit findings (including path-to-regexp, protobufjs, fast-xml-parser, and @tootallnate/once transitive issues).

---

## [1.1.2] — 2026-05-04

### Added
- **Image Storage**: Receipt images are now saved to Firebase Storage under `receipts/{messageSid}/{index}.jpg` before parsing. Storage path is saved to the Firestore document as `imagePaths`. Storage failures are non-fatal — the receipt is still saved if the image upload fails.
- **Storage Rules**: `storage.rules` blocks all client-side reads and writes — images are server-only.
- **30-day lifecycle**: GCS bucket lifecycle rule auto-deletes images after 30 days (configured manually in GCS console).

---

## [1.1.1] — 2026-05-04

### Fixed
- **Prompt: inline discount handling** — Gemini now records the final net price per item after inline per-item discounts and omits the coupon summary line at the bottom of the receipt (e.g. IKEA "$35 off $120" total), which was previously being double-counted as a separate line item.

### Changed
- **`test-parse.js`**: synced prompt with `receipt.js`; now accepts multiple image paths as arguments for testing multi-image receipts locally; added items-sum vs subtotal check at the end of output.
- **`query.js`**: now prints Firestore doc ID alongside each receipt for use with `delete.js`.
- **`delete.js`**: new script for deleting receipts by ID, date, date range, or all.

---

## [1.1.0] — 2026-05-04

### Added
- **Text Receipt Extraction**: You can now copy and paste the raw text of an email receipt directly into the SMS thread. The backend detects empty media payloads, extracts the text, and feeds it into the exact same Gemini prompt for seamless JSON parsing.
- **Multi-Image Stitching**: Twilio webhooks containing multiple images (e.g. 2 or 3 photos of a very long CVS receipt) are now bundled together and passed simultaneously to Gemini. Gemini seamlessly stitches the context across the photos into a single JSON extraction.
- **Hyper-Differentiated Categorization**: Replaced generic 'Food' category with 'Takeout/Dining' and added a dynamic 'subCategory' extraction in Gemini (e.g., 'Coffee Shop', 'Fast Food', 'Supermarket') for granular tracking.
- **Loyalty & Currency Metadata**: Added robust extraction for `loyaltyPointsEarned`, `loyaltyPointsBalance`, and inferred `currency` to the Gemini schema and validation layer.

### Changed
- **Node.js Environment**: Upgraded Firebase Cloud Functions runtime to Node.js 22 to address decommissioning warnings, alongside bumps to core `firebase-functions` and `firebase-admin` dependencies.
- **Twilio Signature Validation Bypassed**: Signature validation is conditionally disabled to ensure pipeline stability against Cloud Run proxy header mutability, relying fully on `ALLOWED_PHONES` allowlist for security.
- **Gemini Pipeline Hardening**: Enforced `responseMimeType: 'application/json'` on model generation to prevent strict JSON parsing crashes caused by conversational hallucinations, and added an automated fallback to `gemini-3.1-pro` if `gemini-3-flash` fails.
- **Error Transparency**: Piped internal error logs directly into the SMS failure response (e.g. `Couldn't read that receipt. Error: ...`) to enable real-time debugging without needing to pull delayed Google Cloud logs.

## [1.0.0] — 2026-05-04

### Changed
- **Upgraded vision model to `gemini-3-flash`**: replaces `gemini-2.0-flash`, which is deprecated and shuts down June 1 2026; same price, better OCR accuracy.
- **Migrated intake from Telegram to Twilio SMS/MMS**: replaced `lib/telegram.js` with `lib/twilio.js`; webhook now receives Twilio form-encoded POST data instead of Telegram JSON updates.
- **Twilio signature validation**: validates `X-Twilio-Signature` header using `WEBHOOK_URL` env var to match the exact URL configured in Twilio's dashboard; eliminates proxy header mismatches behind Cloud Run.
- **Response timing fix**: HTTP response to Twilio is now sent *after* all async work (Gemini parsing, Firestore write, SMS reply) completes, preventing Cloud Run from throttling CPU mid-execution.
- **Twilio media fetch**: images fetched from `MediaUrl0` using HTTP Basic Auth (Account SID + Auth Token) as required by Twilio's media API.
- **Allowlist now uses phone numbers**: `ALLOWED_PHONES` env var (E.164 format) replaces `ALLOWED_CHATS`.
- **Switched vision model to Gemini**: `parseReceiptFromBase64` replaces `parseReceiptFromUrl` as the core parsing entry point; URL-based fetch kept for `test-parse.js`.

### Added
- **Twilio MMS Webhook**: Firebase Function (`exports.sms`) that receives incoming MMS, validates the Twilio signature, and dispatches to receipt parsing.
- **Gemini Vision Parsing**: Fetches the MMS image from Twilio (with auth), sends to `gemini-3-flash`, and returns structured JSON with merchant, location, date, total, subtotal, tax, items, category, and currency.
- **Store Location Extraction**: Gemini prompt now extracts the store address as printed on the receipt and saves it as the `location` field.
- **Input Validation**: Cleans and validates parsed receipt data before writing — normalizes numbers, checks date format, coerces unknown categories to `Other`.
- **Idempotency**: Deduplicates on Twilio `MessageSid` — if a message was already processed (e.g. from Twilio retries), the function returns immediately without re-parsing or re-saving.
- **Image Validation**: Rejects non-image MIME types (only allows JPEG, PNG, GIF, WebP, HEIC/HEIF) and enforces a 10 MB file size limit before sending to Gemini.
- **Allowlisting**: Rejects requests from phone numbers not in `ALLOWED_PHONES` env var to prevent unauthorized API usage.
- **Firestore Storage**: Writes validated receipts to the `receipts` collection with a server-side `createdAt` timestamp and sender phone number.
- **Secret Manager Integration**: Migrated credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER`, `GEMINI_API_KEY`) from `.env` to Google Cloud Secret Manager for secure production deployment.
- **SMS Reply**: Confirms saved receipt with merchant, total, and category (e.g. `Saved: T&T Supermarket — $23.14 (Grocery)`).
- **Query Script**: `scripts/query.js` for pulling receipts from Firestore locally, with `--category`, `--month`, and `--limit` flags.
- **Test Parse Script**: `scripts/test-parse.js` for running Gemini Vision parsing against a local image file without Firebase or Twilio.
- **Firestore Indexes**: Composite indexes on `(category, createdAt)`, `(date, createdAt)`, and `(merchant, createdAt)`.
- **Firestore Rules**: Denies all client-side reads and writes — receipts are server-only.
