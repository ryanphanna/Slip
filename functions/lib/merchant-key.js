// The search and duplicate key for a merchant name: trimmed and lower-case,
// so "Costco " and "COSTCO" match. Null when there is no name. Saved on every
// receipt as `merchantKey`.
function merchantKey(name) {
  return name ? String(name).trim().toLowerCase() : null;
}

module.exports = { merchantKey };
