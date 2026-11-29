const fs = require('fs');
const os = require('os');
const path = require('path');
const { folderLabel, accountLabel, readStatementFiles } = require('../lib/statement-files');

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
  });
});
