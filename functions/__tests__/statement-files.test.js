const fs = require('fs');
const os = require('os');
const path = require('path');
const { folderLabel, accountLabel, accountLast4, readStatementFiles } = require('../lib/statement-files');

// Labels as saved in Slip; made-up digits.
const accounts = {
  pretend: 'Amex Pretend',
  '0001': 'Test No Fee Chequing 0001',
  'Odd Folder': 'Odd Label',
};

describe('account labels', () => {
  test('a prefix wins, then the folder: exact key, a label, or a key word', () => {
    expect(accountLabel('/x/Anything/pretend 2031-01.csv', accounts)).toBe('Amex Pretend');
    expect(folderLabel('/x/Odd Folder/a.csv', accounts)).toBe('Odd Label');
    expect(folderLabel('/x/amex pretend/a.csv', accounts)).toBe('Amex Pretend');
    expect(folderLabel('/x/Test Chequing 0001/a.pdf', accounts)).toBe('Test No Fee Chequing 0001');
    expect(folderLabel('/x/Somewhere Else/a.csv', accounts)).toBeNull();
  });
});

describe('account last 4 (RYN-871)', () => {
  test('from the label, then a 4-digit file-name prefix, then the folder; exactly 4 digits', () => {
    expect(accountLast4('/x/Anything/a.pdf', accounts, 'Test No Fee Chequing 0001')).toBe('0001');
    expect(accountLast4('/x/Anything/0001 2031-01.pdf', {}, 'Test Card')).toBeNull();
    expect(accountLast4('/x/Anything/0001 2031-01.pdf', accounts, 'Test Card')).toBe('0001');
    expect(accountLast4('/x/Test Cash Back Visa 0003/2031-01.pdf', accounts, 'Test Cash Back')).toBe('0003');
    expect(accountLast4('/x/Amex Pretend/a.csv', accounts, 'Amex Pretend')).toBeNull();
    expect(accountLast4('/x/Card 123456/a.csv', accounts, 'Card')).toBeNull();
  });
});

describe('readStatementFiles', () => {
  let dir;
  const write = (folder, name, text) => {
    fs.mkdirSync(path.join(dir, folder), { recursive: true });
    const file = path.join(dir, folder, name);
    fs.writeFileSync(file, text);
    return file;
  };
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slip-statements-')); });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  test('labels CSVs by folder, never reads MBNA as Amex, and takes the month from YYYY-MM', () => {
    const amex = write('Amex Pretend', 'statement 2031-02.csv', [
      'Date,Date Processed,Description,Amount,Foreign Spend Amount,Commission,Exchange Rate,Additional Information,Merchant,Address,City / Province,Postal Code,Country,Reference',
      "20 Jan 2031,21 Jan 2031,PRETEND CAFE,4.50,,,,,PRETEND CAFE,,,,,'R1'",
    ].join('\n'));
    const mbna = write('Card Folder', 'card 2031-02.csv', 'Posted Date,Payee,Address,Amount\n01/20/2031,"PRETEND DINER"," ",-12.00\n');
    const odd = write('Amex Pretend', 'other 2031-02.csv', 'When,What,How Much\n2031-01-20,thing,1.00\n');
    const { inventory, transactions } = readStatementFiles([amex, mbna, odd], { accounts });
    expect(inventory.map((e) => [e.format, e.account, e.month || null, e.parsed])).toEqual([
      ['amex-csv', 'Amex Pretend', '2031-02', true],
      ['mbna-csv', 'MBNA Mastercard', '2031-02', true],
      ['unknown-csv', null, null, false],
    ]);
    expect(transactions.find((t) => t.account === 'MBNA Mastercard')).toMatchObject({ amount: 12, kind: 'purchase' });
    expect(transactions.every((t) => t.accountLast4 === undefined)).toBe(true);
  });

  test("gives each line its account's last 4 from the folder (RYN-871)", () => {
    const mbna = write('Card Folder 0004', 'card 2031-02.csv', 'Posted Date,Payee,Address,Amount\n01/20/2031,"PRETEND DINER"," ",-12.00\n');
    const { transactions } = readStatementFiles([mbna], { accounts });
    expect(transactions[0]).toMatchObject({ account: 'MBNA Mastercard', accountLast4: '0004' });
  });
});

describe('MBNA history PDFs', () => {
  // pdftotext is stood in for: the "PDF" is the made-up text below.
  const statement = (from, to, previous, line, amount, balance) => `
      Statement Period: ${from} to ${to}
      Details of your transactions
      Previous statement balance                                                  $${previous}
                         PURCHASES
      ${line}     PRETEND DINER                                            4444    $${amount}
         Subtotal of Activity                                                     $${amount}
      New Balance                                                                 $${balance}
`;
  const TEXT = `MBNA${statement('02/14/31', '03/13/31', '0.00', '02/20/31     02/21/31', '10.00', '10.00')}`
    + statement('03/14/31', '04/13/31', '10.00', '03/20/31     03/21/31', '5.00', '15.00')
    + statement('04/14/31', '05/13/31', '15.00', '04/20/31     04/21/31', '5.00', '99.00');

  test('each statement is its own month; a failed one is left out and noted', () => {
    jest.isolateModules(() => {
      jest.doMock('child_process', () => ({ execFileSync: (cmd) => (cmd === 'pdftotext' ? TEXT : '') }));
      const files = require('../lib/statement-files');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'slip-mbna-'));
      try {
        const file = path.join(dir, 'history.pdf');
        fs.writeFileSync(file, 'pretend pdf');
        const { inventory, uniqueSources, transactions } = files.readStatementFiles([file]);
        expect(inventory[0]).toMatchObject({ format: 'mbna-pdf', statements: 3 });
        expect(inventory[0].note).toMatch(/3 statements in this file, 1 failed/);
        expect(uniqueSources.map((s) => s.month)).toEqual(['2031-03', '2031-04']);
        expect(transactions.map((t) => [t.date, t.amount])).toEqual([['2031-02-20', 10], ['2031-03-20', 5]]);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
        jest.dontMock('child_process');
      }
    });
  });
});
