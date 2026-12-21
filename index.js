require('dotenv').config();
const puppeteer = require('puppeteer');
const axios = require('axios');

const LOGIN_URL = 'https://bws.onsinch.com/';
const JOBS_URL = 'https://bws.onsinch.com/react/position';

let browser, page;
let previousJobCount = 0; // start od 0 -> pierwsze powiadomienie to test
let seenRows = new Set(); // zlecenia widziane wcześniej

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function notifyTelegram(text) {
   await axios.post(`https://api.telegram.org/bot${process.env.TELEGRAM_TOKEN}/sendMessage`, {
      chat_id: process.env.TELEGRAM_CHAT_ID,
      text
   });
}

// Klika przycisk po tekście (nie zależy od klas ani typu inputa)
const clickButton = (text) =>
   page.evaluate((t) => {
      const el = [...document.querySelectorAll('button, input[type="submit"]')]
         .find((b) => (b.innerText || b.value || '').trim() === t);
      if (el) el.click();
      return !!el;
   }, text);

async function login() {
   await page.goto(LOGIN_URL, { waitUntil: 'networkidle2' });
   await clickButton('OK'); // baner, jeśli jest

   await page.type('input[type="email"], input[type="text"]', process.env.LOGIN);
   await page.type('input[type="password"]', process.env.PASSWORD);

   if (!(await clickButton('Zaloguj się'))) await page.keyboard.press('Enter');

   // czekamy, aż formularz zniknie (działa z przeładowaniem i bez)
   await page.waitForFunction(() => !document.querySelector('input[type="password"]'), { timeout: 30000 });

   await page.goto(JOBS_URL, { waitUntil: 'networkidle2' });
   console.log('✅ Zalogowano');
}

// Zwraca liczbę zleceń oraz każde zlecenie jako tekst "Kolumna: wartość" (jedna linia na pole)
async function getJobs() {
   await page.reload({ waitUntil: 'networkidle2' });

   // sesja wygasła -> zaloguj ponownie
   if (await page.$('input[type="password"]')) await login();

   // tekst paginacji, np. "1-10 z 25"
   await page.waitForFunction(() => /(z|of)\s+\d+/.test(document.body.innerText), { timeout: 15000 });

   return page.evaluate(() => {
      const count = parseInt(document.body.innerText.match(/(?:z|of)\s+(\d+)/)[1], 10);
      const heads = [...document.querySelectorAll('thead th')].map((th) => th.innerText.trim());

      const rows = [];
      for (const tr of document.querySelectorAll('tbody tr')) {
         const values = [...tr.querySelectorAll('td')].map((td) => td.innerText.replace(/\s+/g, ' ').trim());

         // 1) pomijamy wiersze pomocnicze: nagłówki dni ("pon. 21.12"), wiersze "Click" (mało wypełnionych komórek)
         if (values.filter(Boolean).length < 3) continue;

         // 2) bierzemy tylko potrzebne kolumny po nazwie nagłówka
         const date = values[heads.indexOf('Data')];
         const time = values[heads.indexOf('Czas')];
         const title = values[0];

         // linia 1: 📅 data 🕒 godziny, linia 2: tytuł
         const line1 = [date && `${date}`, time && `| ${time}`].filter(Boolean).join(' ');
         rows.push([line1, title].filter(Boolean).join('\n'));
      }

      return { count, rows };
   });
}

(async () => {
   while (true) {
      try {
         if (!browser) {
            browser = await puppeteer.launch({ headless: 'new', args: ['--no-sandbox', '--disable-setuid-sandbox'] });
            page = await browser.newPage();
            await login();
         }

         const { count, rows } = await getJobs();
         console.log('Liczba zleceń:', count);

         if (count > previousJobCount) {
            const fresh = rows.filter((r) => !seenRows.has(r)).slice(0, 10);
            const list = fresh.join('\n\n');
            await notifyTelegram(`${previousJobCount} => ${count}` +`\n\n`+ (list ? `\n\n${list}` : ''));
         }
         previousJobCount = count;
         seenRows = new Set(rows);

      } catch (err) {
         console.error('❌', err.message);
         await browser?.close().catch(() => {});
         browser = null; // następny obieg uruchomi wszystko od nowa
      }
      await sleep(10000);
   }
})();