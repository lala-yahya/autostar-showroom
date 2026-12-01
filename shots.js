const puppeteer = require('puppeteer-core');
const BASE = 'http://127.0.0.1:3000';
const OUT = '/downloads/shots';

(async () => {
  const browser = await puppeteer.launch({
    executablePath: '/usr/bin/google-chrome',
    headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars']
  });
  const page = await browser.newPage();
  const shot = async (name, opts = {}) => {
    await page.screenshot({ path: `${OUT}/${name}.png`, fullPage: opts.full !== false });
    console.log('shot', name);
  };
  const go = async (p) => page.goto(BASE + p, { waitUntil: 'networkidle0' });
  const clearCookies = async () => {
    const cdp = await page.createCDPSession();
    await cdp.send('Network.clearBrowserCookies');
  };

  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1.5 });

  /* ---- customer flow ---- */
  await go('/register');
  await page.type('input[name=name]', 'أحمد سيد');
  await page.type('input[name=email]', 'ahmed.sayed@example.com');
  await page.type('input[name=phone]', '01001234567');
  await page.type('input[name=password]', 'Customer#2026');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type=submit]')]);

  await go('/requests/new');
  await page.type('input[name=subject]', 'كيا سبورتاج 2023 أو حاجة زيها');
  await page.type('textarea[name=body]', 'ميزانيتي حوالي ١.٩ مليون جنيه، بفضّل أوتوماتيك وفتحة سقف، ومحتاجها قبل آخر الشهر لو متاحة.');
  await shot('04-request-form');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('form.form button[type=submit]')]);
  await page.type('textarea[name=body]', 'لو مفيش سبورتاج، عندكم توسان بنفس السعر؟');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('.composer button')]);
  await shot('05-thread-customer');
  const reqId = page.url().split('/').pop().split('?')[0];
  console.log('request id', reqId);

  await go('/account/requests');
  await shot('06-my-requests', { full: false });

  /* ---- public views (logged out) ---- */
  await clearCookies();
  await go('/');
  await shot('01-home');
  await go('/cars/3');
  await shot('02-car-detail');
  await go('/login');
  await shot('03-login', { full: false });

  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true });
  await go('/');
  await shot('07-home-mobile');
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1.5 });

  /* ---- admin ---- */
  await clearCookies();
  await go('/login');
  await page.type('input[name=email]', 'admin@autostar.local');
  await page.type('input[name=password]', 'AutoStar#2026');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('button[type=submit]')]);
  await shot('08-admin-dashboard');

  await go('/admin/requests/' + reqId);
  await page.type('textarea[name=body]', 'أهلاً أحمد، عندنا سبورتاج ٢٠٢٣ كسر زيرو بـ١٫٩٥ مليون، وفيه توسان ٢٠٢٢ بـ١٫٨ مليون. تحب أبعتلك صور وتفاصيل أكتر؟');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('.composer button')]);
  await shot('09-admin-thread');

  page.on('dialog', (d) => d.accept());
  await go('/admin/cars');
  await page.type('input[name=brand]', 'هيونداي');
  await page.type('input[name=model]', 'توسان');
  await page.$eval('input[name=year]', (el) => { el.value = ''; });
  await page.type('input[name=year]', '2022');
  await page.type('input[name=price]', '1800000');
  await page.$eval('input[name=km]', (el) => { el.value = ''; });
  await page.type('input[name=km]', '40000');
  await page.type('input[name=color]', 'أبيض');
  await page.type('textarea[name=description]', 'فل أوبشن، فتحة سقف بانوراما، صيانة منتظمة في التوكيل.');
  const fileInput = await page.$('input[name=image]');
  await fileInput.uploadFile('/downloads/car-showroom/public/cars/hyundai-elantra.jpg');
  await Promise.all([page.waitForNavigation({ waitUntil: 'networkidle0' }), page.click('form.grid-form button[type=submit]')]);
  await shot('10-admin-cars');
  console.log('added car -> rows:', await page.$$eval('.table tbody tr', (r) => r.length));

  // now delete the car we just added (row containing توسان)
  const deleted = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.table tbody tr')];
    const row = rows.find((r) => r.textContent.includes('توسان'));
    if (!row) return 'row-not-found';
    row.querySelector('form').submit();
    return 'submitted';
  });
  await page.waitForNavigation({ waitUntil: 'networkidle0' });
  console.log('delete:', deleted, '-> rows now:', await page.$$eval('.table tbody tr', (r) => r.length));

  await go('/admin/requests');
  await shot('11-admin-requests', { full: false });

  await go('/admin/logins');
  await shot('12-admin-logins');

  await go('/admin/outbox');
  await page.evaluate(() => { const d = document.querySelectorAll('details')[0]; if (d) d.open = true; });
  await new Promise((r) => setTimeout(r, 600));
  await shot('13-admin-outbox');

  await go('/admin/users');
  await shot('14-admin-users');
  await page.evaluate(() => {
    const rows = [...document.querySelectorAll('.table tbody tr')];
    const row = rows.find((r) => r.textContent.includes('ahmed.sayed'));
    if (row) row.querySelector('form').submit();
  });
  await page.waitForNavigation({ waitUntil: 'networkidle0' });
  await shot('15-admin-reset-password', { full: false });

  await browser.close();
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
