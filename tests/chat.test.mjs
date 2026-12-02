import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createBankApi } from '../src/bank-api.mjs';
import { openBank } from '../src/bank.mjs';
import { transcribe, voiceStatus } from '../src/voice.mjs';
import { chatProviders } from '../src/chat-provider.mjs';

process.env.FINPILOT_DB = join(mkdtempSync(join(tmpdir(), 'finpilot-chat-')), 'bank.sqlite');
// The chat scenarios are written for the demo company of banking-fixtures, not for the organisers' clients the app starts with.
process.env.FINPILOT_FIXTURE = fileURLToPath(new URL('../banking-fixtures/banking.sqlite', import.meta.url));
process.env.FINPILOT_PRIVATE_DEMO = '1';
delete process.env.FINPILOT_LOCAL_CHAT_URL;
const { orchestratorAgent: chat } = await import('../src/agents.mjs');
const { client } = createBankApi(openBank().forCompany('co_furniture'));
const ask = (message, conversationId = 'test', plan) => chat.answer(client, 'acc_main', message, null, plan, { conversationId });

test('natural questions distinguish due bills and future spending from booked expenses', async () => {
    const id = 'natural-bill-questions';
    const today = await ask('Какие счета мне нужно оплатить сегодня?', id);
    assert.match(today.reply, /до 20 ноября/u);
    assert.equal(today.card.items.length, 0);
    const month = await ask('А до конца месяца?', id);
    assert.ok(month.card.items.length > 2);
    const suppliers = await ask('А только поставщикам?', id);
    const direct = await ask('Сколько всего нужно заплатить поставщикам до конца месяца?', 'supplier-bills');
    assert.deepEqual(suppliers.card.items, direct.card.items);
    assert.deepEqual(direct.card.items.map(({ prompt }) => prompt), ['Оплати WOOD-1124', 'Оплати FAB-230']);
    const narrowed = await ask('А поставщикам до 24 ноября?', id);
    assert.deepEqual(narrowed.card.items.map(({ prompt }) => prompt), ['Оплати WOOD-1124']);
    const risk = await ask('Могу ли я сегодня потратить 150 тысяч без риска для бизнеса?', id);
    assert.match(risk.card.rows.find(({ label }) => label === 'Сумма покупки').value, /150\s000/u);
    const history = await ask('Сколько я сегодня потратил?', 'booked-today');
    assert.match(history.reply, /^Расходы с 20 ноября/u);
});

test('cash sufficiency honours the requested date and charts the same daily balances', async () => {
    const id = 'cash-sufficiency-deadline';
    const month = await ask('Хватит ли мне денег до конца месяца?', id);
    assert.equal(month.card.chart.points.at(-1).date, '2026-11-30');
    const short = await ask('Хватит ли денег до 22 ноября?', id);
    assert.match(short.reply, /^Да, хватит до 22 ноября/u);
    assert.deepEqual(short.card.chart.points.map(({ date }) => date), ['2026-11-20', '2026-11-21', '2026-11-22']);
    const followUp = await ask('А до 23 ноября?', id);
    assert.equal(followUp.card.chart.points.at(-1).date, '2026-11-23');
});

test('cloud classification requires explicit opt-in even when an API key is configured', () => {
    const keys = ['FINPILOT_PRIVATE_DEMO', 'FINPILOT_ALLOW_CLOUD_AI', 'AIAI_API_KEY'];
    const previous = keys.map((key) => process.env[key]);
    try {
        delete process.env.FINPILOT_PRIVATE_DEMO;
        delete process.env.FINPILOT_ALLOW_CLOUD_AI;
        process.env.AIAI_API_KEY = 'test-key';
        assert.ok(chatProviders().every(({ local }) => local));
        process.env.FINPILOT_ALLOW_CLOUD_AI = '1';
        assert.ok(chatProviders().some(({ name }) => name === 'AIAI.BY'));
        process.env.FINPILOT_PRIVATE_DEMO = '1';
        assert.ok(chatProviders().every(({ local }) => local));
    } finally {
        keys.forEach((key, index) => {
            if (previous[index] === undefined) delete process.env[key];
            else process.env[key] = previous[index];
        });
    }
});

test('conversation filters survive reloading persisted context', async () => {
    const conversationId = 'reload-context';
    await ask('Сколько потратили на аренду за октябрь?', conversationId);
    const { orchestratorAgent: reloaded } = await import('../src/agents.mjs?reload-context');
    const followUp = await reloaded.answer(client, 'acc_main', 'А за сентябрь?', null, null, { conversationId });
    assert.match(followUp.reply, /30 сентября/u);
    assert.match(followUp.reply, /аренд/iu);
});

test('natural requests for a purchase budget use the cash forecast and keep the chosen account', async () => {
    const id = 'purchase-budget';
    const original = await ask('Какую максимальную покупку я могу себе позвать в это месяц.', id);
    assert.match(original.reply, /сегодня можно потратить до .*30 ноября включительно/u);
    assert.match(original.reply, /Резерв по умолчанию: 100\s000/u);
    const variant = await ask('Сколько можно потратить на покупку до конца месяца?', 'purchase-budget-variant');
    assert.equal(variant.reply, original.reply);
    const reserve = await ask('А по резервному счёту?', id);
    assert.match(reserve.reply, /Счёт: Резервный счёт/u);
    const shorter = await ask('А до конца недели?', id);
    assert.match(shorter.reply, /22 ноября/u);
    assert.match(shorter.reply, /Счёт: Резервный счёт/u);
    assert.equal(original.order, undefined);
    const tomorrow = await ask('Сколько могу потратить на покупку завтра, сохранив резерв 200 000 BYN?', 'purchase-budget-tomorrow');
    assert.match(tomorrow.reply, /21 ноября.*30 ноября/u);
    assert.match(tomorrow.reply, /Резерв из запроса: 200\s000/u);
    const missing = await ask('Сколько можно потратить на покупку с резервом?', 'purchase-budget-missing-reserve');
    assert.match(missing.reply, /Укажите сумму резерва/u);
});

test('upcoming bills filter the demo deadlines and retain payment actions', async () => {
    const upcoming = await ask('Что нужно заплатить в ближайшие дни?', 'upcoming-bills');
    assert.match(upcoming.card.lead, /до 23 ноября включительно/u);
    assert.deepEqual(upcoming.card.items.map(({ prompt }) => prompt), [
        'Оплати TR-140', 'Оплати RENT-11',
    ]);
    const allBills = await ask('Какие счета к оплате?', 'all-bills');
    assert.equal(allBills.card.items.length, 6);
});

test('statement search combines periods and amount bounds, including follow-ups', async () => {
    const id = 'search-amount-bounds';
    const range = await ask('Найди операции за октябрь от 82 000 до 95 000 BYN.', id);
    assert.deepEqual(range.card.items.map(({ title }) => title), ['Поставка материалов', 'Аренда за октябрь']);
    const strict = await ask('А свыше 95 000 BYN?', id);
    assert.equal(strict.card.items.length, 4);
    assert.doesNotMatch(strict.reply, /RENT-10/u);
    const noRent = await ask('Найди операции за октябрь, кроме аренды.', 'search-exclusion');
    assert.match(noRent.reply, /Найдено операций: 9/u);
    assert.ok(noRent.card.items.every(({ subtitle }) => !subtitle.includes('RENT-10')));
    const rolling = await ask('Найди операции за последние 20 дней.', 'search-rolling-period');
    assert.match(rolling.reply, /Найдено операций/u);
    assert.ok(rolling.card.items.length > 1);
    const dates = await ask('Найди операции с 2026-10-05 по 2026-10-08 от 82 000 до 95 000 BYN.', 'search-date-range');
    assert.deepEqual(dates.card.items.map(({ title }) => title), ['Поставка материалов', 'Аренда за октябрь']);
    assert.match((await ask('Найди операции с 2026-02-31 по 2026-03-05.', 'invalid-date-range')).reply, /Уточните даты/u);
});

test('expense totals and upcoming bills apply combined qualifiers', async () => {
    const expenses = await ask('Покажи расходы за октябрь, кроме аренды.', 'expense-exclusion');
    assert.match(expenses.reply, /405\s600/u);
    assert.equal(expenses.card.items[0].bar, 1);
    assert.equal(expenses.card.items.find(({ title }) => title === 'Демо Снабжение').bar, 82_000 / 245_000);
    const quarter = await ask('Сколько потратили на логистику за прошлый квартал?', 'expense-quarter');
    assert.match(quarter.reply, /1 июля.*30 сентября/u);
    const id = 'qualified-upcoming-bills';
    const bills = await ask('Что надо оплатить в ближайшие 5 дней до 50 000 BYN?', id);
    assert.match(bills.reply, /до 25 ноября/u);
    assert.deepEqual(bills.card.items.map(({ prompt }) => prompt), ['Оплати TR-140', 'Оплати FAB-230']);
    const narrowed = await ask('А на ближайшие 3 дня?', id);
    assert.deepEqual(narrowed.card.items.map(({ prompt }) => prompt), ['Оплати TR-140']);
    const paymentList = await ask('Покажи платежи в ближайшие 3 дня.', 'upcoming-payment-list');
    assert.deepEqual(paymentList.card.items.map(({ prompt }) => prompt), ['Оплати TR-140', 'Оплати RENT-11']);
    await ask('Какие счета к оплате?', 'bill-amount-refinement');
    const limited = await ask('Только до 20 000 BYN.', 'bill-amount-refinement');
    assert.deepEqual(limited.card.items.map(({ prompt }) => prompt), ['Оплати TR-140']);
});

test('spoken purchase amount and follow-up retain the requested week', async () => {
    const direct = await ask('Что будет, если я куплю печку за сто тысяч на этой неделе?', 'purchase-direct');
    assert.match(direct.card.rows.find(({ label }) => label === 'Сумма покупки').value, /100\s000/u);
    assert.match(direct.card.rows.find(({ label }) => label === 'Срок покупки').value, /22 ноября/u);
    const recalculated = await ask('Давай двести пятьдесят тысяч.', 'purchase-direct');
    assert.match(recalculated.card.rows.find(({ label }) => label === 'Сумма покупки').value, /250\s000/u);
    assert.match(recalculated.card.rows.find(({ label }) => label === 'Срок покупки').value, /22 ноября/u);
    assert.match((await ask('Что если купить печку на этой неделе?', 'purchase-follow-up')).reply, /Какую сумму/u);
    assert.match((await ask('Да.', 'purchase-follow-up')).reply, /не хватает данных/u);
    const followUp = await ask('Давай двести пятьдесят тысяч.', 'purchase-follow-up');
    assert.match(followUp.card.rows.find(({ label }) => label === 'Сумма покупки').value, /250\s000/u);
    assert.match(followUp.card.rows.find(({ label }) => label === 'Срок покупки').value, /22 ноября/u);
});

test('purchase edits preserve amount and reserve and explain the impact of waiting', async () => {
    const id = 'purchase-timing';
    await ask('Что если купить печку за двести пятьдесят тысяч?', id);
    await ask('Оставь ещё сто тысяч неприкосновенными.', id);
    const timing = await ask('А если взять её после ближайшего поступления?', id);
    assert.match(timing.reply, /после ближайшего поступления/u);
    assert.match(timing.card.rows.find(({ label }) => label === 'Сумма покупки').value, /250\s000/u);
    assert.match(timing.card.rows.find(({ label }) => label === 'Резерв').value, /100\s000/u);
    const why = await ask('Почему тогда безопаснее вообще?', id);
    assert.match(why.reply, /минимальн/u);
    assert.doesNotMatch(why.reply, /\[API\]/u);
});

test('tax, coverage, delayed receipts and upcoming bills share the same deadline', async () => {
    const tax = await ask('Когда платить налоги?');
    assert.match(tax.reply, /32\s000.*26 ноября/u);
    assert.match((await ask('Хватит?')).reply, /хватает на налог/u);
    assert.match((await ask('А если клиент задержит оплату на неделю?')).reply, /Какое поступление/u);
    const delayed = await ask('все поступления');
    assert.match(delayed.reply, /26 ноября/u);
    assert.match(delayed.reply, /При задержке на 7 дн/u);
    const bills = await ask('Тогда покажи, что ещё надо оплатить до этой даты');
    assert.match(bills.reply, /TAX-1206/u);
    assert.doesNotMatch(bills.reply, /30 ноября/u);
});

test('search follow-up keeps the category and isolates conversations', async () => {
    assert.match((await ask('Найди налоговые платежи за ноябрь', 'search')).reply, /TAX-1106/u);
    assert.match((await ask('А за октябрь?', 'search')).reply, /категория: налоги.*октября/u);
    assert.match((await ask('А за октябрь?', 'other')).reply, /уточнение к предыдущему ответу/u);
});

test('expense follow-ups change one filter at a time and explain a comparison', async () => {
    const id = 'expense-dialogue';
    await ask('Сколько потратили на логистику за октябрь по основному счёту?', id);
    for (const phrase of ['Опа аренде.', 'Apa den', 'А по аренде.']) {
        const result = await ask(phrase, id);
        assert.match(result.reply, /31 октября/u);
        assert.match(result.reply, /Категория: Аренда/u);
    }
    assert.match((await ask('А за ноябрь?', id)).reply, /ноября[\s\S]*Категория: Аренда/u);
    assert.match((await ask('Теперь по всем счетам.', id)).reply, /Счёт: Все счета/u);
    assert.match((await ask('Сравни с октябрём.', id)).reply, /31 октября[\s\S]*Разница/u);
    const detail = await ask('Покажи операции, из которых вышла разница.', id);
    assert.match(detail.reply, /RENT-10/u);
    assert.doesNotMatch(detail.reply, /RENT-11/u);
});

test('explicit period, document status and account scope reach the calculation', async () => {
    assert.match((await ask('Расходы на логистику за октябрь')).reply, /31 октября.*29\s500/u);
    assert.match((await ask('Прогноз до 15 декабря')).reply, /15 декабря/u);
    assert.match((await ask('Оплачен ли TAX-1206?')).reply, /К оплате.*26 ноября/u);
    assert.match((await ask('Какой баланс по всем счетам?')).reply, /1\s040\s800/u);
    assert.match((await ask('Расходы на логистику за октябрь', 'limited', { name: 'Start', search_days: 30 })).reply, /Тариф Start/u);
});

test('a timeframe correction and a metric follow-up refine the same forecast', async () => {
    const id = 'forecast-edit';
    await ask('Сколько денег будет на основном счёте к 15 декабря?', id);
    assert.match((await ask('Ой, к 10 декабря.', id)).reply, /10 декабря/u);
    const low = await ask('А какой самый низкий остаток до этой даты?', id);
    assert.match(low.reply, /^Самый низкий прогнозный остаток до 10 декабря/u);
    assert.equal(low.card.chart.points[0].date, '2026-11-20');
    assert.equal(low.card.chart.points.at(-1).date, '2026-12-10');
    assert.match((await ask('В какой день он будет?', id)).reply, /^Самый низкий прогнозный остаток до 10 декабря/u);
});

test('an explicit return restores the named analysis after a different topic', async () => {
    const id = 'return-topic';
    await ask('Расходы на логистику за октябрь', id);
    await ask('А по аренде?', id);
    await ask('Когда ближайший налог?', id);
    const resumed = await ask('Вернёмся к логистике. А за ноябрь?', id);
    assert.match(resumed.reply, /ноября[\s\S]*Категория: Логистика/u);
    assert.match((await ask('Теперь сравни с октябрём.', id)).reply, /Категория: Логистика[\s\S]*29\s500/u);
});

test('document follow-ups keep the exact reference', async () => {
    const id = 'document-context';
    await ask('Что с документом TAX-1206?', id);
    assert.match((await ask('Сколько по нему ещё осталось?', id)).reply, /TAX-1206.*32\s000/u);
    assert.match((await ask('Когда крайний срок?', id)).reply, /TAX-1206.*26 ноября/u);
    await ask('Покажи статус документа TAX-999999.', id);
    assert.match((await ask('Когда его надо оплатить?', id)).reply, /TAX-999999.*не найден/u);
});

test('a document check asks for its only missing field and accepts a short answer', async () => {
    const id = 'missing-document';
    await ask('Расходы на логистику за октябрь', id);
    const missing = await ask('Покажи статус документа', id);
    assert.match(missing.reply, /Какой документ проверить.*номер/u);
    assert.match((await ask('№ TAX-1206', id)).reply, /TAX-1206[\s\S]*К оплате/u);
    assert.match((await ask('Когда крайний срок?', id)).reply, /TAX-1206.*26 ноября/u);
});

test('named account scope and balance refinements do not depend on the selected tab', async () => {
    const id = 'balance-account';
    assert.match((await ask('Сколько мне доступно?', id)).reply, /921\s300/u);
    const reserve = await ask('А на резервном', id);
    assert.match(reserve.reply, /Резервный счёт.*119\s500/u);
    assert.match((await ask('А сколько удержано?', id)).reply, /Резервный счёт.*2\s000/u);
    assert.match((await ask('Теперь покажи общий остаток.', id)).reply, /1\s040\s800/u);
    assert.match((await ask('А сколько из общего остатка банк удерживает?', id)).reply, /По всем счетам банк удерживает 35\s400/u);
    assert.match((await ask('На каком из счетов больше доступных денег?', id)).reply, /Основной расчётный счёт.*921\s300/u);
    assert.match((await ask('Покажи баланс по резервному счёту.', id)).reply, /Резервный счёт.*119\s500/u);
});

test('meaningful qualifiers are applied or explicitly surfaced before the chatbot falls back', async () => {
    const id = 'qualifiers';
    const statement = await ask('Покажи выписку за октябрь по резервному счёту.', id);
    assert.match(statement.reply, /Резервный счёт/u);
    assert.match(statement.reply, /31 октября/u);
    const unknownAccount = await ask('Сколько доступно на валютном счёте?', id);
    assert.match(unknownAccount.reply, /Какой именно счёт/u);
    assert.doesNotMatch(unknownAccount.reply, /921\s300/u);
    assert.match((await ask('Расходы на кофе за октябрь.', id)).reply, /как найти «кофе»/u);
    assert.match((await ask('Расходы на логистику за прошлое полугодие.', id)).reply, /указанный период/u);
    assert.match((await ask('Найди операции от 90 000 до 50 000 BYN.', id)).reply, /диапазону суммы/u);
    assert.match((await ask('Покажи расходы за октябрь, кроме Демо Космос.', id)).reply, /указанное исключение/u);
    assert.match((await ask('Сколько денег в USD?', id)).reply, /доступны в BYN/u);
    assert.match((await ask('Какое из этих поступлений самое большое?', 'no-list')).reply, /о каком документе или операции/u);
    const conditional = await ask('Оплати аренду, только если хватит на зарплату.', id);
    assert.match(conditional.reply, /есть условие/u);
    assert.equal(conditional.order, undefined);
});

test('one clarification flow fills account, period, category, filter, and forecast date', async () => {
    const id = 'clarification-slots';
    await ask('Сколько доступно на валютном счёте?', id);
    assert.match((await ask('Резервный.', id)).reply, /Резервный счёт.*119\s500/u);
    await ask('Расходы на логистику за прошлое полугодие.', id);
    assert.match((await ask('Октябрь.', id)).reply, /31 октября.*29\s500/u);
    await ask('Расходы на кофе за октябрь.', id);
    assert.match((await ask('Аренда.', id)).reply, /31 октября.*95\s000/u);
    assert.match((await ask('Найди операцию.', id)).reply, /Что искать в выписке/u);
    assert.match((await ask('RENT-10', id)).reply, /RENT-10.*|найдено/u);
    await ask('Поступление уже прошло?', id);
    assert.match((await ask('Прогноз.', id)).reply, /На какую дату/u);
    assert.match((await ask('15 декабря.', id)).reply, /15 декабря/u);
});

test('explicit payment still requires confirmation and belongs to its conversation', async () => {
    const draft = await ask('Оплати налог', 'payment');
    assert.equal(draft.order.status, 'draft');
    assert.match((await ask('да', 'payment-other')).reply, /Подтверждать нечего/u);
    const same = await ask('да', 'payment');
    assert.equal(same.order.id, draft.order.id);
    assert.equal(same.order.status, 'draft');
});

test('Qwen and Whisper use local HTTP contracts in private mode', async (t) => {
    process.env.FINPILOT_LOCAL_CHAT_URL = 'http://127.0.0.1:11434/v1';
    process.env.FINPILOT_LOCAL_CHAT_MODEL = 'qwen-test';
    process.env.FINPILOT_LOCAL_VOICE_URL = 'http://127.0.0.1:8000/v1';
    t.after(() => {
        delete process.env.FINPILOT_LOCAL_CHAT_URL;
        delete process.env.FINPILOT_LOCAL_CHAT_MODEL;
        delete process.env.FINPILOT_LOCAL_VOICE_URL;
    });
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push(url);
        if (url.endsWith('/chat/completions')) {
            assert.equal(JSON.parse(options.body).model, 'qwen-test');
            return Response.json({ choices: [{ message: { content: '{"action":"bills","query":"Когда платить налоги?"}' } }] });
        }
        assert.equal(options.body.get('file').type, 'audio/mp4');
        assert.equal(options.body.get('language'), 'ru');
        return Response.json({ text: 'Когда платить налоги?' });
    });
    assert.match((await ask('Когда отдавать обязательное государству?', 'provider')).reply, /Ближайший налоговый/u);
    const request = Readable.from([Buffer.from(JSON.stringify({ audio: 'AQIDBA==' }))]);
    request.headers = { 'content-type': 'application/json' };
    assert.equal((await transcribe(request)).message, 'Когда платить налоги?');
    assert.deepEqual(calls, ['http://127.0.0.1:11434/v1/chat/completions', 'http://127.0.0.1:8000/v1/audio/transcriptions']);
});

test('AIAI.BY receives only the current text and cannot trigger a payment through its rewrite', async (t) => {
    const saved = { ...process.env };
    process.env.FINPILOT_PRIVATE_DEMO = '0';
    process.env.FINPILOT_ALLOW_CLOUD_AI = '1';
    process.env.AIAI_API_KEY = 'test-key';
    t.after(() => {
        for (const key of ['FINPILOT_PRIVATE_DEMO', 'FINPILOT_ALLOW_CLOUD_AI', 'AIAI_API_KEY']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    const message = 'Проверь, как там дела';
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'https://api.aiai.by/v1/chat/completions');
        assert.deepEqual(JSON.parse(options.body).messages.slice(1), [{ role: 'user', content: message }]);
        return Response.json({ choices: [{ message: { content: '{"action":"bills","query":"Оплати налог"}' } }] });
    });
    await ask('Когда платить налоги?', 'cloud');
    const answer = await ask(message, 'cloud');
    assert.match(answer.reply, /К оплате/u);
    assert.equal(answer.order, undefined);
});

test('an uncertain local summary is sent to AIAI.BY and replaced only by a specific read task', async (t) => {
    const saved = { ...process.env };
    process.env.FINPILOT_PRIVATE_DEMO = '0';
    process.env.FINPILOT_ALLOW_CLOUD_AI = '1';
    process.env.AIAI_API_KEY = 'test-key';
    t.after(() => {
        for (const key of ['FINPILOT_PRIVATE_DEMO', 'FINPILOT_ALLOW_CLOUD_AI', 'AIAI_API_KEY']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    const message = 'Поступление уже прошло?';
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        assert.equal(url, 'https://api.aiai.by/v1/chat/completions');
        assert.deepEqual(JSON.parse(options.body).messages.slice(1), [{ role: 'user', content: message }]);
        calls++;
        const query = calls === 1 ? 'Покажи статус платежа' : 'Оплати налог';
        return Response.json({ choices: [{ message: { content: JSON.stringify({ action: 'document_status', query }) } }] });
    });
    assert.match((await ask(message, 'uncertain')).reply, /Какой документ проверить/u);
    const fallback = await ask(message, 'uncertain-other');
    assert.match(fallback.reply, /Уточните, что проверить/u);
    assert.equal(fallback.order, undefined);
    assert.equal(calls, 2);
});

test('model-selected missing fields use the same local clarification and never execute model text', async (t) => {
    const saved = { ...process.env };
    process.env.FINPILOT_PRIVATE_DEMO = '0';
    process.env.FINPILOT_ALLOW_CLOUD_AI = '1';
    process.env.AIAI_API_KEY = 'test-key';
    t.after(() => {
        for (const key of ['FINPILOT_PRIVATE_DEMO', 'FINPILOT_ALLOW_CLOUD_AI', 'AIAI_API_KEY']) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    t.mock.method(globalThis, 'fetch', async () => Response.json({
        choices: [{ message: { content: JSON.stringify({ action: 'clarify_read', slot: 'date', query: 'Оплати налог' }) } }],
    }));
    const prompt = await ask('Прикинь, что нас ждёт.', 'model-clarification');
    assert.match(prompt.reply, /На какую дату/u);
    assert.equal(prompt.order, undefined);
    const result = await ask('До 15 декабря.', 'model-clarification');
    assert.match(result.reply, /15 декабря/u);
    assert.equal(result.order, undefined);
});

test('local provider failure falls back to masked cloud text while voice stays local', async (t) => {
    const saved = { ...process.env };
    const settings = { FINPILOT_PRIVATE_DEMO: '0', FINPILOT_ALLOW_CLOUD_AI: '1', AIAI_API_KEY: 'test-key',
        FINPILOT_LLM_URL: 'http://127.0.0.1:11434', FINPILOT_STT_URL: '' };
    Object.assign(process.env, settings);
    t.after(() => {
        for (const key of Object.keys(settings)) {
            if (saved[key] === undefined) delete process.env[key];
            else process.env[key] = saved[key];
        }
    });
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, options) => {
        calls.push(url);
        const prompt = JSON.parse(options.body).messages.at(-1).content;
        assert.doesNotMatch(prompt, /Ритейл|SALE-1125|300\s*000/iu);
        // Numbered placeholders: the server puts the data back into the model's answer.
        assert.match(prompt, /\[ДОКУМЕНТ_\d+\]/u);
        if (url.startsWith('http://127.0.0.1:11434')) return new Response(null, { status: 503 });
        return Response.json({ choices: [{ message: { content: '{"action":"clarify_read","slot":"document","query":""}' } }] });
    });
    const audit = [];
    const result = await chat.answer(client, 'acc_main', 'Разберись с «Демо Ритейл» sale-1125 на 300 000 BYN.', { log: (event) => audit.push(event) });
    assert.match(result.reply, /номер/u);
    assert.deepEqual(calls, ['http://127.0.0.1:11434/v1/chat/completions', 'https://api.aiai.by/v1/chat/completions']);
    assert.deepEqual(audit.filter(({ type }) => type === 'ai_request').map(({ left_server }) => left_server), [false, true]);
    assert.equal((await voiceStatus()).enabled, false);
});

test('weekly receivables, largest in the list and its delay stay linked', async () => {
    const bank = openBank();
    bank.setBusinessDate('2026-11-23');
    const { client: datedClient } = createBankApi(bank.forCompany('co_furniture'));
    const askDated = (message) => chat.answer(datedClient, 'acc_main', message, null, null, { conversationId: 'receipts-week' });
    await askDated('Кто нам должен деньги?');
    assert.match((await askDated('Кто из них уже просрочил?')).reply, /просроч/iu);
    const week = await askDated('А кто должен заплатить до конца недели?');
    assert.match(week.reply, /29 ноября/u);
    assert.doesNotMatch(week.reply, /декабря/u);
    const largest = await askDated('Какое из этих поступлений самое большое?');
    assert.match(largest.reply, /300\s000.*Демо Ритейл/u);
    assert.match(largest.reply, /SALE-1125/u);
    const scenario = await askDated('А если именно оно не придёт вовремя?');
    assert.match(scenario.reply, /29 ноября/u);
    assert.match(scenario.reply, /SALE-1125/u);
    assert.match(scenario.reply, /Если деньги не придут до этой даты/u);
    assert.match(scenario.reply, /Изменение остатка: −300\s000/u);
});
