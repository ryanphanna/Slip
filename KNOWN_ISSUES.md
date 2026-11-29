# Known Issues

Documented parsing edge cases and known limitations.

---

## Open

## Year Misread as 2 Years Earlier (6 read as 4)

**What happens:** Two independently confirmed receipts (Indigo, No Frills) had their year misread by exactly 2 years — a clearly-printed "2026" was extracted as "2024". Both receipts printed the correct year in plain numerals, more than once in one case, so this isn't a token-order ambiguity (see date parsing guidance already in the prompt) — Gemini just misread the digit.

**Impact:** Affected receipts sort and filter as if 2 years older than they actually are. Confirmed on 2 of 6 total 2024-dated receipts in the database as of 2026-09-03 (the other 4 have no receipt image — imported order history, not OCR'd, so not at risk of this).

**Workaround:** Manually correct the date on the receipt's edit screen if you spot one.

**Fix (2026-09-03):** Added explicit guidance to the Gemini prompt (`functions/lib/gemini.js`) to read the year digit by digit, flagged 6/4 as an easily-confused pair, and to cross-check the date against itself when it's printed more than once on the same receipt. Not yet verified against a real recurrence — revisit if this keeps happening.

**Recurrence (RYN-73):** A re-test still read the wrong year on 2 of 27 receipts, even with today's date in the prompt.

**Fix (2026-11-29):** Photo reads are now corrected after the read (`correctedReceiptYear` in `functions/lib/validate.js`): when the year is 1–3 years early and exactly one later year puts the same month and day in the normal window before the receipt arrived (at most 120 days before, not after), that year is used. The receipt stays flagged "Check the date", keeps its photo, and stores what was read in `dateCorrectedFrom`. Imports (email, AI assistant, statements) are never corrected, since their receipts can really be old. A genuinely old photo from the same time of year a few years back would be wrongly moved forward; the flag and `dateCorrectedFrom` make that easy to spot and undo.

**Second read (2026-11-29):** Before that correction, a photo read whose year looks 1–3 years early is read once more on the Pro model (`readPhotos` in `functions/lib/receipt-pipeline.js`), unless the first read already came from Pro. If Pro's date is real, not after arrival and not 1–3 years early itself, Pro's whole read is used with no `dateCorrectedFrom`; otherwise (still early, no date, error or timeout) the correction above applies.

---

## Resolved

## IKEA Proportional Discount Receipts

**What happens:** When IKEA runs a storewide promo (e.g. "$35 off $120"), the discount is applied proportionally to each eligible item as an inline sub-line on the receipt. At the bottom, a summary coupon line shows the total discount (e.g. `$35 off $120  -35.00`).

Gemini correctly captures the post-discount net price for each item, but also captures the bottom summary line as an additional `−$35.00` line item — double-counting the discount at the line-item level. The total and subtotal fields are unaffected and remain correct.

**Impact:** Line item prices are accurate. The item list contains a spurious `Coupon $35 off $120  −$35.00` entry that makes the items sum to less than the subtotal. Total spend tracking is not affected.

**Workaround:** None currently. Manually delete the coupon line item if precise per-item breakdown matters on an affected receipt.

**Fix (2026-06-27):** Added a "Discounts" rule to the Gemini prompt (`functions/lib/gemini.js`) telling it not to add a bottom-of-receipt discount summary as a line item when per-item prices already reflect the discount. Verified 2026-09-05: both known bad receipts predate this fix (2025-08-28), and all 6 IKEA receipts parsed since have clean item lists with no recurrence.
