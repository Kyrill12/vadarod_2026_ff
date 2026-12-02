// The server end to end on the organisers' clients: the client list, payment confirmation by SMS code, masking and /api/v1.
// The bank is a fresh copy of data/organizers.sqlite in a temp folder, made by the server itself; nothing touches .local.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { maskText, personalWords } from '../src/mask.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(check, what) {
    for (let tries = 0; tries < 60; tries += 1) {
        const found = await check();
        if (found) return found;
        await sleep(250);
    }
    throw new Error(`Не дождался: ${what}`);
}

let server;
let base;
async function call(method, path, body, headers = {}) {
    const response = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json().catch(() => null) };
}
// ОАО НЕФТЕХИМ, ИП Петров and ИП Васин: their first accounts.
const neftekhim = 'acc_2000000030_1';
const petrov = 'acc_2000000021_1';
const vasin = 'acc_2000000020_1';
const draft = async (message, accountId) => (await call('POST', '/api/chat', { message, accountId })).body.order;
const status = async (id, accountId) => (await call('GET', `/api/dashboard?account=${accountId}`)).body.orders.find((order) => order.id === id)?.status;

before(async () => {
    const folder = mkdtempSync(join(tmpdir(), 'finpilot-server-'));
    const port = 4300 + Math.floor(Math.random() * 500);
    base = `http://127.0.0.1:${port}`;
    const env = { ...process.env, PORT: String(port), FINPILOT_DB: join(folder, 'banking.sqlite'), FINPILOT_PLAN: join(folder, 'plan.json'),
        FINPILOT_LLM_URL: 'http://127.0.0.1:1', FINPILOT_STT_URL: 'http://127.0.0.1:1' };
    for (const name of ['FINPILOT_FIXTURE', 'AIAI_API_KEY', 'OPENAI_API_KEY', 'FINPILOT_LAN', 'FINPILOT_PUBLIC_ORIGIN', 'FINPILOT_API_TOKEN', 'FINPILOT_ACCESS_TOKEN', 'FINPILOT_SMS_PREVIEW']) delete env[name];
    server = spawn(process.execPath, [join(root, 'src', 'server.mjs')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = '';
    server.stdout.on('data', (chunk) => { log += chunk; });
    await waitFor(() => /ФинПилот · Local/.test(log), 'запуск сервера');
});
after(() => server?.kill());

test('masking hides names, requisites and amounts in free text', () => {
    const { text } = maskText('Оплати Демо Трансу 18 600 BYN по TR-140 на BY13FINP30121054983909034915', ['Демо Транс']);
    assert.doesNotMatch(text, /Демо|18 600|TR-140|BY13/u);
    assert.equal(maskText('Оплати Демо-Трансу', ['Демо Транс']).text, 'Оплати [КОНТРАГЕНТ]');
});

test('masking hides personal data before any model, the local one included', () => {
    const cases = [
        ['Переведи Иванову Петру Сергеевичу 500 BYN', 'Переведи [ФИО] [СУММА]'],
        ['Оплати Сидорову А. В. за аренду', 'Оплати [ФИО] за аренду'],
        ['Директор Васин Анатолий Константинович просил отчёт', 'Директор [ФИО] просил отчёт'],
        ['Переведи Анне Смирновой 300 BYN', 'Переведи [ФИО] [СУММА]'],
        ['переведи кате 100 руб', 'переведи [ФИО] [СУММА]'],
        ['скинь иванову ивану 500 рублей', 'скинь [ФИО] [СУММА]'],
        ['Переведи Козлову 200 руб', 'Переведи [ФИО] [СУММА]'],
        ['Переведи Лукашевичу Сергею 10 BYN', 'Переведи [ФИО] [СУММА]'],
        ['покажи максимум за месяц', 'покажи максимум за месяц'],
        ['Доставка на Минская ул. 3, кв. 12', 'Доставка на [АДРЕС]'],
        ['адрес: ул. Лесная 41, офис 5', 'адрес: [АДРЕС]'],
        ['карта 4255 1900 1234 5678', 'карта [КАРТА]'],
        ['паспорт MP1234567, личный номер 3010190A001PB1', 'паспорт [ПАСПОРТ], личный номер [ЛИЧНЫЙ НОМЕР]'],
        ['позвони +375 29 123-45-67 или a.petrov@mail.by', 'позвони [ТЕЛЕФОН] или [EMAIL]'],
    ];
    for (const [text, masked] of cases) assert.equal(maskText(text, ['ООО Альфа']).text, masked);
    // A message split into commands at the dot of "ул." and lower-cased: the street is still masked.
    const words = personalWords('кому платили на ул. Лесная 41 на прошлой неделе');
    assert.equal(maskText('лесная 41 на прошлой неделе', [], words).text, '[АДРЕС] на прошлой неделе');
    // Ordinary questions keep their words: the model still has to understand them.
    for (const text of ['Хватит ли денег до конца месяца?', 'Платёж перевели?', 'Покажи баланс']) assert.equal(maskText(text, ['ООО Альфа']).text, text);
});

test('the server root points to the mobile app and plan prices are available through the API', async () => {
    const response = await fetch(base + '/');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/u);
    assert.match(await response.text(), /Expo Go/u);
    const { status, body } = await call('GET', '/api/plan');
    assert.equal(status, 200);
    assert.deepEqual(body.plans.map(({ price_minor }) => price_minor), [null, 2400, 4200, 6500]);
});

test("the organisers' clients with accounts, their balances and the fixed account numbers", async () => {
    const { clients } = (await call('GET', '/api/clients')).body;
    assert.equal(clients.length, 8);
    assert.equal(clients[0].name, 'ИП Васин Александр Сергеевич');
    const dashboard = (await call('GET', `/api/dashboard?account=${neftekhim}`)).body;
    assert.equal(dashboard.company.name, 'ОАО НЕФТЕХИМ');
    assert.deepEqual(dashboard.accounts.map((account) => account.available_balance_minor), [11845000, 8520700, 4980000, 17850000]);
    // BY02…130010 had wrong check digits in the files.
    assert.ok(dashboard.accounts.some((account) => account.number === 'BY67BPSB30121862741144130010'));
    assert.ok(dashboard.transactions.some((entry) => entry.id === 'txn_doc_20095204' && entry.amount_minor === -1450000));
});

test('a draft is paid only with the SMS code, and a wrong code is refused', async () => {
    const order = await draft('Оплати INV-30-301', neftekhim);
    assert.equal(order.counterparty_name, 'ООО АСТРА');
    const sms = await call('POST', `/api/orders/${order.id}/sms`, { accountId: neftekhim });
    const code = sms.body.sms.text.match(/код (\d{6})/u)?.[1];
    assert.ok(code, 'код пришёл в SMS');
    assert.equal(await status(order.id, neftekhim), 'draft', 'запрос кода не проводит платёж');
    assert.equal((await call('POST', `/api/orders/${order.id}/confirm`, { accountId: neftekhim, method: 'sms', code: '000000' })).status, 403);
    const paid = await call('POST', `/api/orders/${order.id}/confirm`, { accountId: neftekhim, method: 'sms', code });
    assert.equal(paid.status, 200);
    assert.equal(paid.body.status, 'booked');
});

test('a cancelled draft is not sent', async () => {
    const order = await draft('Повтори последний платёж ООО Эпсилон', petrov);
    assert.equal(order.amount_minor, 312075);
    assert.equal((await call('POST', `/api/orders/${order.id}/cancel`, { accountId: petrov })).status, 200);
    assert.equal(await status(order.id, petrov), 'cancelled');
});

test('/api/v1 needs its own token and the headers of the specification', async () => {
    const headers = (token) => ({ Authorization: token, 'X-Request-ID': '1' });
    assert.equal((await call('GET', '/api/v1/clients/2000000030', undefined, headers('Bearer other'))).status, 401);
    assert.equal((await call('GET', '/api/v1/clients/2000000030', undefined, { Authorization: 'Bearer demo' })).status, 400);
});

test("/api/v1 serves the organisers' clients, documents and the fixed counterparty directory", async () => {
    const headers = { Authorization: 'Bearer demo', 'X-Request-ID': '1' };
    const client = (await call('GET', '/api/v1/clients/2000000030', undefined, headers)).body;
    assert.equal(client.name, 'ОАО НЕФТЕХИМ');
    assert.equal(client.unp, '776504749');
    // A client without accounts is still a client of the API.
    assert.deepEqual((await call('GET', '/api/v1/clients/2000000024', undefined, headers)).body.accounts, []);
    const documents = (await call('GET', '/api/v1/clients/2000000021/documents', undefined, headers)).body;
    assert.deepEqual(documents.map((document) => document.id).filter((id) => id < 20095300).sort(), [20095198, 20095199, 20095200, 20095201]);
    const directory = (await call('GET', '/api/v1/clients/2000000030/counterparties', undefined, headers)).body;
    assert.equal(new Set(directory.map((entry) => entry.counterparty_id)).size, directory.length);
    assert.equal(directory.find((entry) => entry.counterparty_id === 'CP-008').name, 'ООО Тета');
    const balance = (await call('GET', `/api/v1/accounts/${client.accounts[0]}/balance`, undefined, headers)).body;
    assert.equal(balance.clientId, 2000000030);
});

test('a payment cannot skip the confirmation', async () => {
    const order = await draft('Оплати INV-20-301', vasin);
    const direct = await call('POST', `/bank/v1/payments/${order.id}/execute?client=2000000020`, {});
    assert.equal(direct.status, 403);
    assert.equal(await status(order.id, vasin), 'draft');
});
