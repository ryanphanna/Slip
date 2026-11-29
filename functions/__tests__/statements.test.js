const {
  KIND_RULES, classify, parseAmount, splitMerchant, dateInStatement,
  parseAmexCsv, parseAmexPdf, parseSimpliiChequingPdf, describeStatement, dedupeStatements,
} = require('../lib/statements');

// Made-up statements in the layouts pdftotext -layout prints. No real lines.
const AMEX_PDF = `
                American Express Cobalt Card
                Statement of Account
Prepared For                                                     Account Number                Opening Date               Closing Date
TEST PERSON                                                      XXXX XXXXX0 00000             Dec 22, 2030               Jan 21, 2031
ACCOUNT SUMMARY
       Previous Balance                                        -$100.00   Credit Limit                       $1,000.00
Less Payments                                                   $50.00    Available Credit Limit (*)           $500.00
Less Other Credits (incl. $ moved to instl.)                   $300.00    Available Cash Limit                 $100.00
Plus   Interest                                                  $0.00
Plus   Purchases                                              $1,236.84
Plus   Fees (incl. installment fees)                             $12.99
Plus   Credit Advances                                            $0.00
Plus   Other Charges                                             -$5.00
Plus   Monthly Installments (excl. fees)                       $100.00
Equals New Balance                                             $896.83
Your Transactions
Transaction    Posting       Details                                                         Amount ($)
Date           Date
New Payments
Jan 10         Jan 10        PAYMENT RECEIVED - THANK YOU                                      -50.00
                             Reference TESTREF0001
Total of Payment Activity                                                                      -50.00
New Plan It Installment Plans Created by TEST PERSON
Jan 2          Jan 2         INSTALLMENT PLAN FOR $300.00                                      300.00
                             0.00% MTHLY. FEE, 3 MOS.
Total Amount Moved to Plan It Installment Program for TEST PERSON                             300.00
Plan It Installment Program Monthly Fees
Jan 21         Jan 21        MONTHLY INSTALLMENT FEE                                             2.00
Total of Plan It Installment Program Monthly Fees                                               2.00
New Transactions for TEST PERSON
Dec 23         Dec 24        PRETEND GROCER 12            TORONTO                               40.00
Dec 30         Dec 31        MADE UP AIRWAYS              FT WORTH                           1,200.00
                             ROUTING: FROM: NOWHERE
Jan 5          Jan 6         FAKE DINER                   SAN FRANCISCO                         -13.16
                             UNITED STATES DOLLAR 10.00 @ 1.31600
               Cobalt Card
               Statement of Account
                                                                                          Page 4 / 9
Your Transactions
Transaction    Posting   Details                                                     Amount ($)
Date           Date
Jan 8          Jan 9      PRESTO MOBL           TORONTO                                    10.00
Total of New Transactions for                                                           1,236.84
TEST PERSON
Other Account Transactions
Jan 2          Jan 2      INSTALLMENT PLAN FOR $300.00                                 -300.00
Jan 3          Jan 4      SAMPLE STREAM ADY                                              -5.00
                          SampleOffer
Jan 21         Jan 21     MEMBERSHIP FEE INSTALLMENT                                     12.99
Total of Other Account Transactions                                                     -292.01
About Your Credit Limit
`;

const CHEQUING_PDF = `
                                                                 your no fee chequing account
                                                                            statement period:       December 28, 2030 - January 27, 2031
details
trans.       eff.           transaction                                                   funds out           funds in          balance
date         date
Dec 28       Dec 28         BALANCE FORWARD                                                                                       100.00
Dec 30       Dec 29         Medallion-000Test                                              1,000.00                               900.00-
Jan 02       Jan 02         PRETENDCO123456 PAYROLL                                                           1,500.00           600.00
                                                        transactions continue in the next page
trans.       eff.           transaction                                                   funds out           funds in          balance
Jan 03       Jan 03         INTERAC E-TRANSFER SEND Pat                                       20.00                               580.00
Jan 27       Jan 27         INTEREST                                                                               0.02           580.02
                                                                       end of transactions
total funds out                                                                            1,020.00
total funds in                                                                                                1,500.02
closing balance                                                                                                                   580.02
`;

describe('parseAmount', () => {
  test.each([
    ['1,234.56', 1234.56], ['-1,234.56', -1234.56], ['-$206.00', -206], ['$12.99', 12.99], ['134.91-', -134.91],
  ])('%s', (text, value) => expect(parseAmount(text)).toBe(value));
});

describe('dateInStatement', () => {
  test('December lines on a January statement land in the year before', () => {
    expect(dateInStatement('Dec', 23, '2031-01-21')).toBe('2030-12-23');
    expect(dateInStatement('Jan', 5, '2031-01-21')).toBe('2031-01-05');
  });
});

describe('splitMerchant', () => {
  test('takes the place after the last run of spaces', () => {
    expect(splitMerchant('PRETEND GROCER 12            TORONTO')).toEqual({ merchant: 'PRETEND GROCER 12', location: 'TORONTO' });
  });
  test('leaves single-spaced text whole', () => {
    expect(splitMerchant('MADE UP RAIL INC. MONTREAL')).toEqual({ merchant: 'MADE UP RAIL INC. MONTREAL', location: '' });
  });
  test('takes a run-together city and province', () => {
    expect(splitMerchant("SAMPLE NF #0001      TORONTO    ON")).toEqual({ merchant: 'SAMPLE NF #0001', location: 'TORONTO ON' });
  });
  test('removes masked account numbers', () => {
    expect(splitMerchant('PHONECO ******1234       800-555-0100').merchant).toBe('PHONECO');
    expect(splitMerchant('PHONECO *123456789       800-555-0100').merchant).toBe('PHONECO');
    expect(splitMerchant('LANDLORD CORP 12345678 TORONTO')).toEqual({ merchant: 'LANDLORD CORP', location: 'TORONTO' });
    expect(splitMerchant('Right of offset TO AC123456789').merchant).toBe('Right of offset TO');
    expect(splitMerchant('PRETEND CAFE #1234      TORONTO').merchant).toBe('PRETEND CAFE #1234');
  });
});

describe('parseAmexPdf', () => {
  const result = parseAmexPdf(AMEX_PDF, { sourceFile: 'test' });

  test('reconciles against the printed totals', () => {
    expect(result.reconciliation).toEqual({ ok: true, problems: [] });
    expect(result.account).toBe('Amex Cobalt');
    expect(result.period).toEqual({ from: '2030-12-22', to: '2031-01-21' });
  });

  test('reads every line across a page break, leaving out the plan record', () => {
    expect(result.transactions.map((t) => t.description)).toEqual([
      'PAYMENT RECEIVED - THANK YOU', 'MONTHLY INSTALLMENT FEE', 'PRETEND GROCER 12 TORONTO',
      'MADE UP AIRWAYS FT WORTH', 'FAKE DINER SAN FRANCISCO', 'PRESTO MOBL TORONTO',
      'INSTALLMENT PLAN FOR $300.00', 'SAMPLE STREAM ADY', 'MEMBERSHIP FEE INSTALLMENT',
    ]);
  });

  test('fills dates, reference, foreign amount and kind', () => {
    const [payment, fee, grocer, , diner, presto, plan, offer, membership] = result.transactions;
    expect(payment).toMatchObject({ amount: -50, kind: 'card-payment', ref: 'TESTREF0001', date: '2031-01-10' });
    expect(fee.kind).toBe('fee');
    expect(grocer).toMatchObject({ date: '2030-12-23', postedDate: '2030-12-24', merchant: 'PRETEND GROCER 12', location: 'TORONTO', kind: 'purchase' });
    expect(diner).toMatchObject({ amount: -13.16, foreignAmount: -10, foreignCurrency: 'USD', kind: 'refund' });
    expect(presto.kind).toBe('reload');
    expect(plan.kind).toBe('transfer');
    expect(offer.kind).toBe('refund');
    expect(membership.kind).toBe('fee');
  });

  test('marks a statement whose lines do not add up', () => {
    const broken = parseAmexPdf(AMEX_PDF.replace('-50.00\n                             Reference', '-60.00\n                             Reference'));
    expect(broken.reconciliation.ok).toBe(false);
    expect(broken.reconciliation.problems.join(' ')).toMatch(/payments/);
  });
});

describe('parseSimpliiChequingPdf', () => {
  const result = parseSimpliiChequingPdf(CHEQUING_PDF, { sourceFile: 'test' });

  test('reconciles totals and the running balance', () => {
    expect(result.reconciliation).toEqual({ ok: true, problems: [] });
    expect(result.opening).toBe(100);
    expect(result.closing).toBe(580.02);
  });

  test('takes signs from the running balance and the date from the effective date', () => {
    expect(result.transactions.map((t) => [t.date, t.postedDate, t.amount, t.kind])).toEqual([
      ['2030-12-29', '2030-12-30', 1000, 'rent'],
      ['2031-01-02', '2031-01-02', -1500, 'income'],
      ['2031-01-03', '2031-01-03', 20, 'etransfer-person'],
      ['2031-01-27', '2031-01-27', -0.02, 'interest'],
    ]);
  });

  test('flags a row that breaks the running balance', () => {
    const broken = parseSimpliiChequingPdf(CHEQUING_PDF.replace('20.00                               580.00', '25.00                               580.00'));
    expect(broken.reconciliation.ok).toBe(false);
    expect(broken.reconciliation.problems.join(' ')).toMatch(/running balance/);
  });
});

describe('parseAmexCsv', () => {
  const csv = [
    'Date,Date Processed,Description,Amount,Foreign Spend Amount,Commission,Exchange Rate,Additional Information,Merchant,Address,City / Province,Postal Code,Country,Reference',
    '03 Feb 2031,04 Feb 2031,PRETEND CAFE           TORONTO,4.50,,,,,PRETEND CAFE           TORONTO,1 FAKE ST,"TORONTO\nON",A1A 1A1,CANADA,\'TESTREF0002\'',
    '05 Feb 2031,05 Feb 2031,SAMPLE APP  SAN FRANCISCO,13.50,10.00 USD,,1.35,,SAMPLE APP  SAN FRANCISCO,,,,,\'TESTREF0003\'',
    '06 Feb 2031,06 Feb 2031,PAYMENT RECEIVED - THANK YOU,-100.00,,,,,,,,,,\'TESTREF0004\'',
  ].join('\n');

  test('reads dates, merchant column, foreign amount, reference and kind', () => {
    const rows = parseAmexCsv(csv, { account: 'Amex Cobalt', sourceFile: 'test' });
    expect(rows[0]).toMatchObject({ date: '2031-02-03', postedDate: '2031-02-04', merchant: 'PRETEND CAFE', location: 'TORONTO ON, CANADA', amount: 4.5, ref: 'TESTREF0002', kind: 'purchase' });
    expect(rows[1]).toMatchObject({ foreignAmount: 10, foreignCurrency: 'USD' });
    expect(rows[2]).toMatchObject({ amount: -100, kind: 'card-payment' });
  });
});

describe('classify', () => {
  const kind = (description, amount, type) => classify({ description, amount }, type);
  test.each([
    ['PAYMENT THANK YOU/PAIEMENT MERCI', -50, 'card', 'card-payment'],
    ['American Express', 500, 'bank', 'card-payment'],
    ['VISA, CIBC/BANQUE CIBC', 80, 'bank', 'card-payment'],
    ['VISA SIMPLII FINANCIAL', 80, 'bank', 'card-payment'],
    ['EFT REVERSAL AMEX BANK OF CANA', -80, 'bank', 'card-payment'],
    ['Wealthsimple Investments Inc.', 200, 'bank', 'transfer'],
    ['TRANSFER IN', -200, 'bank', 'transfer'],
    ['PRETEND CO PAYROLL', -2000, 'bank', 'income'],
    ['CANADA LIFE', -90, 'bank', 'income'],
    ['Paiement fédéral/Federal Pmt', -60, 'bank', 'income'],
    ['INTEREST', -0.05, 'bank', 'interest'],
    ['OVERLIMIT FEE', 29, 'card', 'fee'],
    ['NSF S/C', 45, 'bank', 'fee'],
    ['ABM WITHDRAWAL', 60, 'bank', 'cash'],
    ['INTERAC E-TRANSFER SEND Pat', 20, 'bank', 'etransfer-person'],
    ['Medallion-000Test', 1000, 'bank', 'rent'],
    ['TORONTO HYDRO', 40, 'bank', 'bill'],
    ['NSLSC', 10, 'bank', 'bill'],
    ['Prêt étudiant/Student Loan', -5000, 'bank', 'transfer'],
    ['Cash Back Credit Issued', -50, 'card', 'income'],
    ['CASH BACK REWARD', -12.5, 'card', 'income'],
    ['PRETEND CASH BACK STORE', -12.5, 'card', 'refund'],
    ['KOODO MOBILE PAC', 50, 'card', 'bill'],
    ['STARBUCKS 800-782-72 800-782-7282', 75, 'card', 'reload'],
    ['PRETEND GROCER', 12, 'card', 'purchase'],
    ['PRETEND GROCER', -12, 'card', 'refund'],
    ['PRETEND GROCER', 12, 'bank', 'unknown'],
  ])('%s (%s, %s) is %s', (description, amount, type, expected) => {
    expect(kind(description, amount, type)).toBe(expected);
  });

  test('every rule names a kind from the list', () => {
    const kinds = ['purchase', 'refund', 'card-payment', 'transfer', 'income', 'interest', 'fee', 'cash', 'etransfer-person', 'rent', 'bill', 'reload', 'unknown'];
    KIND_RULES.forEach((rule) => expect(kinds).toContain(rule.kind));
  });
});

describe('describeStatement', () => {
  test('names formats only listed in the inventory', () => {
    expect(describeStatement('Royal Bank of Canada\nFrom January 11, 2031 to February 10, 2031\nNo activity for this period'))
      .toEqual({ format: 'rbc-chequing-pdf', label: 'RBC chequing', period: { from: '2031-01-11', to: '2031-02-10' }, noActivity: true });
    expect(describeStatement('Simplii Financial Cash Back Visa* Card\nDecember 4 to January 3, 2031').period)
      .toEqual({ from: '2030-12-04', to: '2031-01-03' });
    expect(describeStatement('¢£¤ ÀÁ Ððñò àá').format).toBe('unreadable-pdf');
  });
});

describe('dedupeStatements', () => {
  const tx = (date, amount, description, ref = null) => ({ account: 'Amex Cobalt', date, amount, description, ref });

  test('keeps two identical lines in one statement and drops the copy in another', () => {
    const coffee = () => [tx('2031-01-05', 3, 'PRETEND CAFE'), tx('2031-01-05', 3, 'PRETEND CAFE')];
    const { transactions, dropped } = dedupeStatements([
      { kind: 'pdf', account: 'Amex Cobalt', month: '2031-01', transactions: coffee() },
      { kind: 'pdf', account: 'Amex Cobalt', month: '2031-01', transactions: [...coffee(), tx('2031-01-06', 3, 'PRETEND CAFE')] },
    ]);
    expect(transactions).toHaveLength(3);
    expect(dropped.duplicateLines).toBe(2);
  });

  test('a month with a CSV takes the CSV over the PDF', () => {
    const { transactions, dropped } = dedupeStatements([
      { kind: 'pdf', account: 'Amex Cobalt', month: '2031-01', transactions: [tx('2031-01-05', 3, 'PRETEND CAFE TORONTO')] },
      { kind: 'csv', account: 'Amex Cobalt', month: '2031-01', transactions: [tx('2031-01-05', 3, 'PRETEND CAFE  TORONTO', 'R1')] },
    ]);
    expect(transactions).toEqual([tx('2031-01-05', 3, 'PRETEND CAFE  TORONTO', 'R1')]);
    expect(dropped.coveredByCsv).toBe(1);
  });

  test('matches on the reference when there is one', () => {
    const { transactions } = dedupeStatements([
      { kind: 'csv', account: 'Amex Cobalt', month: '2031-01', transactions: [tx('2031-01-05', 3, 'A', 'R1')] },
      { kind: 'csv', account: 'Amex Cobalt', month: '2031-02', transactions: [tx('2031-01-06', 3, 'B', 'R1')] },
    ]);
    expect(transactions).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// MBNA and Simplii Cash Back Visa. Made-up lines in the printed layouts.
// ---------------------------------------------------------------------------
const {
  csvFormat, parseMbnaCsv, parseMbnaPdf, parseSimpliiVisaPdf,
} = require('../lib/statements');

const MBNA_CSV = [
  'Posted Date,Payee,Address,Amount',
  '03/02/2031,"PRETEND DINER"," ",-25.50',
  '03/03/2031,"BALANCE TRANSFER TRANS"," ",-500.00',
  '03/03/2031,"BALANCE TRANSFER FEE"," ",-20.00',
  '03/04/2031,"INTEREST ADJUSTMENT"," ",4.10',
  '03/05/2031,"PAYMENT"," ",100.00',
].join('\n');

const MBNA_PDF = `
                    MBNA
                                                                         Statement Period: 02/14/31 to 03/13/31
                     Details of your transactions
                     Trans           Posting                                                Promotional          Reference
                     Date            Date             Description                                   AIR             Number          Amount ($)
                     Previous statement balance                                                                                         $100.00
                                             PAYMENTS
                     02/20/31     02/21/31   PAYMENT                                                                    1111          -$100.00
                                             Total                                                                                    -$100.00
                                             BALANCE TRANSFERS AND ACCESS CHEQUES
                     02/20/31     02/21/31   BALANCE TRANSFER TRANS                                  0.00%              2222           $500.00
                                             Total                                                                                     $500.00
                                                      INTEREST CHARGED
                     02/20/31        02/20/31         INTEREST ADJUSTMENT                                               3333            -$4.10
                                                      FEES CHARGED
                     02/20/31        02/21/31         BALANCE TRANSFER FEE                           0.00%              2222            $20.00
                        Subtotal of Activity                                                                                          $415.90
                     New Balance                                                                                                      $515.90
`;

const VISA_PDF = `
                              Simplii FinancialTM
                              Cash Back Visa* Card
                                                                                       February statement period
                                                                                       January 4 to February 3, 2031
                              Your account at a glance
                              Previous balance                                                $20.00         Lost/Stolen           1 000 000-0000
                                  Payments                                  $20.00
                                  Other credits                              10.00
                              Total credits                                                     -            $30.00
                                  Purchases                                 60.00
                                  Cash advances                               0.00
                                  Interest                                    0.00                           Interest rates            Annual
                                  Fees                                        0.00
                              Total charges                                                     +            $60.00
                              New balance                                                       =            $50.00
         Transactions from January 4 to February 3, 2031
         Your payments
         Trans            Post
         date             date             Description                                                     Amount($)
         Jan 26           Jan 27           PAYMENT THANK YOU/PAIEMENT MERCI                                    20.00
         Total payments                                                                                       $20.00
         Your new charges and credits
         Jan 02           Jan 05 Ý PRETEND CAFE #12/ TORONTO ON                     Restaurants                 15.00
         Jan 17           Jan 19             PRETEND GROCER      TORONTO   ON         Retail and Grocery          45.00
         Jan 25           Jan 26 Ý PRETEND KITS       Toronto ON                    Retail and Grocery         -10.00
         Total for 0000 XXXX XXXX 0000                                                                         $50.00
Information about your Simplii Financial Cash Back Visa Card account
`;

describe('csvFormat', () => {
  test('tells MBNA from Amex by the header, and leaves others unread', () => {
    expect(csvFormat(MBNA_CSV)).toBe('mbna-csv');
    expect(csvFormat('﻿Date,Date Processed,Description,Amount,Merchant\n')).toBe('amex-csv');
    expect(csvFormat('Date,Description,Amount\n')).toBe('unknown-csv');
  });
});

describe('parseMbnaCsv', () => {
  test('flips the sign (MBNA prints charges negative) and names kinds', () => {
    const rows = parseMbnaCsv(MBNA_CSV, { sourceFile: 'test' });
    expect(rows.map((t) => [t.date, t.amount, t.kind])).toEqual([
      ['2031-03-02', 25.5, 'purchase'],
      ['2031-03-03', 500, 'transfer'],
      ['2031-03-03', 20, 'fee'],
      ['2031-03-04', -4.1, 'fee'],
      ['2031-03-05', -100, 'card-payment'],
    ]);
    expect(rows[0].account).toBe('MBNA Mastercard');
  });
});

describe('parseMbnaPdf', () => {
  test('reads each section and reconciles to the new balance', () => {
    const result = parseMbnaPdf(MBNA_PDF, { sourceFile: 'test' });
    expect(result.reconciliation).toEqual({ ok: true, problems: [] });
    expect(result.period).toEqual({ from: '2031-02-14', to: '2031-03-13' });
    expect(result.transactions.map((t) => [t.date, t.description, t.amount, t.kind])).toEqual([
      ['2031-02-20', 'PAYMENT', -100, 'card-payment'],
      ['2031-02-20', 'BALANCE TRANSFER TRANS', 500, 'transfer'],
      ['2031-02-20', 'INTEREST ADJUSTMENT', -4.1, 'fee'],
      ['2031-02-20', 'BALANCE TRANSFER FEE', 20, 'fee'],
    ]);
    expect(describeStatement(MBNA_PDF).format).toBe('mbna-pdf');
  });

  test('a wrong new balance fails', () => {
    expect(parseMbnaPdf(MBNA_PDF.replace('$515.90', '$516.90')).reconciliation.ok).toBe(false);
  });

  // A history file: the statement above, then the next month's.
  const NEXT = `
                                                                         Statement Period: 03/14/31 to 04/13/31
                     Details of your transactions
                     Previous statement balance                                                                                         $515.90
                                             PURCHASES
                     03/20/31     03/21/31   PRETEND DINER                                                              4444            $25.50
                        Subtotal of Activity                                                                                           $25.50
                     New Balance                                                                                                      $541.40
`;

  test('a file with several statements reads and checks each one', () => {
    const result = parseMbnaPdf(MBNA_PDF + NEXT, { sourceFile: 'test' });
    expect(result.reconciliation).toEqual({ ok: true, problems: [] });
    expect(result.period).toEqual({ from: '2031-02-14', to: '2031-04-13' });
    expect(result.statements.map((s) => [s.period.to, s.transactions.length])).toEqual([['2031-03-13', 4], ['2031-04-13', 1]]);
    expect(result.transactions).toHaveLength(5);
  });

  test('one bad statement in a history file is named', () => {
    const result = parseMbnaPdf(MBNA_PDF + NEXT.replace('$541.40', '$540.40'));
    expect(result.reconciliation.ok).toBe(false);
    expect(result.statements.map((s) => s.reconciliation.ok)).toEqual([true, false]);
    expect(result.reconciliation.problems[0]).toMatch(/^statement 2 \(2031-04-13\): new balance/);
  });
});

describe('parseSimpliiVisaPdf', () => {
  test('reads payments as money in, drops the spend category, and reconciles', () => {
    const result = parseSimpliiVisaPdf(VISA_PDF, { sourceFile: 'test' });
    expect(result.reconciliation).toEqual({ ok: true, problems: [] });
    expect(result.period).toEqual({ from: '2031-01-04', to: '2031-02-03' });
    expect(result.transactions.map((t) => [t.date, t.merchant, t.amount, t.kind])).toEqual([
      ['2031-01-26', 'PAYMENT THANK YOU/PAIEMENT MERCI', -20, 'card-payment'],
      ['2031-01-02', 'PRETEND CAFE #12/ TORONTO ON', 15, 'purchase'],
      ['2031-01-17', 'PRETEND GROCER', 45, 'purchase'],
      ['2031-01-25', 'PRETEND KITS', -10, 'refund'],
    ]);
    expect(result.transactions[2].location).toBe('TORONTO ON');
    expect(describeStatement(VISA_PDF).format).toBe('simplii-visa-pdf');
  });

  test('a missing line fails', () => {
    expect(parseSimpliiVisaPdf(VISA_PDF.replace(/^.*PRETEND GROCER.*$/m, '')).reconciliation.ok).toBe(false);
  });
});

describe('balance transfers', () => {
  test('into chequing is a transfer; on the card the transfer and its fee differ', () => {
    expect(classify({ description: 'MBNA Canada Personal BT', amount: -500 }, 'bank')).toBe('transfer');
    expect(classify({ description: 'BALANCE TRANSFER TRANS', amount: 500 }, 'card')).toBe('transfer');
    expect(classify({ description: 'BALANCE TRANSFER FEE', amount: 20 }, 'card')).toBe('fee');
  });
});
