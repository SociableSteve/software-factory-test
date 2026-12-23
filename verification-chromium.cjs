'use strict';
const { chromium } = require('/opt/factory/playwright');
const { createServer } = require('./server');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sorting-'));
  const revision = 'a'.repeat(40);
  const release = path.join(dir, revision);
  fs.mkdirSync(release);
  // The service requires the canonical columns, integer totals, and seeded first rows.
  const report = {
    csvExport: true,
    columns: ['Customer', 'Total'],
    rows: [
      ['Ada', 42], ['Grace, Jr.', 17], ['alpha', 10], ['Alpha', 2],
      ['ALPHA', 2], ['beta', 10], ['Beta', -1], ['delta', 3],
    ],
  };
  fs.writeFileSync(path.join(release, 'report.json'), JSON.stringify(report));
  fs.symlinkSync(release, path.join(dir, 'current'));
  const priorDirectory = process.env.FACTORY_TEST_REPORT_DIR;
  process.env.FACTORY_TEST_REPORT_DIR = dir;
  const server = createServer(0);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  try {
    const apiReport = await fetch(`${base}/report`);
    assert.equal(apiReport.status, 200);
    assert.deepEqual(await apiReport.json(), report);
    const apiCsv = await fetch(`${base}/report.csv`);
    assert.equal(apiCsv.status, 200);
    assert.equal(apiCsv.headers.get('x-report-revision'), revision);
    assert.equal(await apiCsv.text(), 'Customer,Total\r\nAda,42\r\n"Grace, Jr.",17\r\nalpha,10\r\nAlpha,2\r\nALPHA,2\r\nbeta,10\r\nBeta,-1\r\ndelta,3\r\n');

    const page = await browser.newPage();
    const response = await page.goto(`${base}/dashboard`);
    assert.equal(response.status(), 200);
    await page.getByRole('heading', { name: 'Report' }).waitFor();
    assert.equal(await page.locator('tbody tr').count(), report.rows.length);

    const shownNames = () => page.locator('tbody tr').evaluateAll(rows => rows.filter(row => !row.hidden).map(row => row.cells[0].textContent));
    const shownTotals = () => page.locator('tbody tr').evaluateAll(rows => rows.filter(row => !row.hidden).map(row => row.cells[1].textContent));
    const sort = page.getByLabel('Sort order');
    const totalHeader = page.getByRole('button', { name: 'Total' });
    const customerHeader = page.getByRole('button', { name: 'Customer' });

    await totalHeader.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await shownTotals(), ['-1', '2', '2', '3', '10', '10', '17', '42']);
    assert.equal(await page.locator('th').nth(1).getAttribute('aria-sort'), 'ascending');
    assert.equal(await sort.inputValue(), '1');
    assert.match(await page.locator('#sort-announcement').textContent(), /Total sorted ascending/);
    await page.keyboard.press('Enter');
    assert.deepEqual(await shownTotals(), ['42', '17', '10', '10', '3', '2', '2', '-1']);
    assert.equal(await page.locator('th').nth(1).getAttribute('aria-sort'), 'descending');
    // Equal numeric values preserve the initial alpha/Alpha report order in both directions.
    const tied = await page.locator('tbody tr').evaluateAll(rows => rows.filter(row => row.cells[1].textContent === '10').map(row => row.cells[0].textContent));
    assert.deepEqual(tied, ['alpha', 'beta']);

    await customerHeader.focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await shownNames(), ['Ada', 'alpha', 'Alpha', 'ALPHA', 'beta', 'Beta', 'delta', 'Grace, Jr.']);
    const alphaTies = await page.locator('tbody tr').evaluateAll(rows => rows.filter(row => /^alpha$/i.test(row.cells[0].textContent)).map(row => row.cells[0].textContent));
    assert.deepEqual(alphaTies, ['alpha', 'Alpha', 'ALPHA']);
    assert.equal(await sort.inputValue(), '0');
    assert.equal(await page.locator('th').nth(0).getAttribute('aria-sort'), 'ascending');

    await page.getByLabel(/Search by Customer/).fill('be');
    assert.deepEqual(await shownNames(), ['beta', 'Beta']);
    await page.getByLabel('Compact').check();
    assert.equal(await page.locator('body').getAttribute('data-density'), 'compact');
    await sort.selectOption('1');
    assert.equal(await page.locator('th').nth(0).getAttribute('aria-sort'), null);
    assert.equal(await page.locator('th').nth(1).getAttribute('aria-sort'), 'ascending');
    assert.deepEqual(await shownNames(), ['Beta', 'beta']);
    await customerHeader.focus();
    await page.keyboard.press('Enter');
    assert.equal(await sort.inputValue(), '0');
    assert.equal(await page.locator('th').nth(0).getAttribute('aria-sort'), 'ascending');
    await sort.selectOption('original');
    assert.deepEqual(await shownNames(), ['beta', 'Beta']);
    assert.equal(await page.locator('th').nth(0).getAttribute('aria-sort'), null);
    assert.equal(await page.locator('th').nth(1).getAttribute('aria-sort'), null);
    assert.match(await page.locator('#sort-announcement').textContent(), /Original report order restored/);
    await page.getByLabel(/Search by Customer/).fill('');
    assert.deepEqual(await shownNames(), report.rows.map(row => row[0]));
    assert.equal(await page.locator('body').getAttribute('data-density'), 'compact');
    console.log('Chromium dashboard sorting, API, filtering, density, keyboard, and synchronization checks passed');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    if (priorDirectory === undefined) delete process.env.FACTORY_TEST_REPORT_DIR;
    else process.env.FACTORY_TEST_REPORT_DIR = priorDirectory;
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
