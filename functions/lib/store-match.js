// Store-name matching: do two store names (or a store name and a bank
// statement line) look like the same place? Both the receipts-file import
// (email-file.js) and the statement import (statement-import.js) use it, each
// with its own settings, so their results stay as they were.

// Words that never identify a store.
const STOP_WORDS = new Set(['the', 'and', 'inc', 'ltd', 'canada', 'store', 'cafe']);

// Statement lines also carry places and statement category words, which
// never count either.
const STATEMENT_STOP_WORDS = new Set([...STOP_WORDS, ...('toronto ontario north york new san francisco montreal vancouver stockholm '
  + 'hamilton washington scarborough mississauga london los angeles seattle chicago boston ottawa quebec etobicoke markham vaughan '
  + 'brampton calgary santa monica buffalo niagara falls retail grocery restaurants hotel entertainment recreation professional '
  + 'financial services transportation personal household expenses health education foreign currency transactions other www com '
  + 'http https online app').split(' ')]);

// The names statements use for a store, keyed by part of the receipt's name.
const ALIASES = {
  amazon: ['amzn'], uber: ['ubertrip', 'ubereats'], 'tim hortons': ['tims'], mcdonalds: ['mcdonald'],
  loblaws: ['loblaw', 'express'], 'via rail': ['viarail'], simons: ['lamaisonsimons'], shoppers: ['sdm'],
  superstore: ['rcss'], anthropic: ['claude'], 'x (twitter)': ['corp'], 'no frills': ['nofrills'], nofrills: ['frills'],
};

const APOSTROPHES = /[’']/g;

// The words that identify a store: "Wingstop Canada" and "Wingstop" share
// "wingstop"; "Ferries to Toronto Island Park" and "Toronto Island Ferry"
// share "toronto" and "island". Options:
// - stopWords: words to leave out (default STOP_WORDS)
// - joinApostrophes: "Tim Horton's" -> "hortons" rather than "horton"
// - dropNumbers: leave out words made only of digits ("1234")
function storeWords(text, { stopWords = STOP_WORDS, joinApostrophes = false, dropNumbers = false } = {}) {
  let clean = String(text || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  if (joinApostrophes) clean = clean.replace(APOSTROPHES, '');
  return new Set(clean.replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((word) => word.length >= 3 && !(dropNumbers && /^\d+$/.test(word)) && !stopWords.has(word)));
}

// Two word sets share a word. With `prefix`, a word of 4+ letters starting
// another of 4+ letters also counts ("loblaw", "loblaws").
function shareWord(a, b, { prefix = false } = {}) {
  for (const x of a) {
    for (const y of b) {
      if (x === y) return true;
      if (prefix && x.length >= 4 && y.length >= 4 && (x.startsWith(y) || y.startsWith(x))) return true;
    }
  }
  return false;
}

// Two store names share an identifying word (exact words, default stop list).
function sameStore(a, b) {
  return shareWord(storeWords(a), storeWords(b));
}

// Statement settings: places and category words left out, apostrophes
// joined, numbers dropped, prefixes match.
const STATEMENT_OPTIONS = { stopWords: STATEMENT_STOP_WORDS, joinApostrophes: true, dropNumbers: true };

function statementWords(text) {
  return storeWords(text, STATEMENT_OPTIONS);
}

// A receipt's store words, with the names statements use for that store.
function receiptWords(merchant) {
  const found = statementWords(merchant);
  const name = String(merchant || '').toLowerCase().replace(APOSTROPHES, '');
  for (const [alias, list] of Object.entries(ALIASES)) if (name.includes(alias)) list.forEach((w) => found.add(w));
  return found;
}

function sharesStatementWord(a, b) {
  return shareWord(a, b, { prefix: true });
}

module.exports = { storeWords, shareWord, sameStore, statementWords, receiptWords, sharesStatementWord, STOP_WORDS, STATEMENT_STOP_WORDS };
