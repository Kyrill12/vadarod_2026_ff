import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BankError } from './bank.mjs';
import { formatMoney } from '../public/money.js';
import { dateText, financeAgent, financeCards, signedMoney } from './finance-agent.mjs';
import { describeQuery, hasClues, searchAgent, searchQuery } from './search-agent.mjs';
import { faults } from './faults.mjs';
import { analyticsAgent } from './analytics-agent.mjs';
import { chatProviders } from './chat-provider.mjs';
import { accountScopedActions, askReadClarification, continueFinance, endDate, fillReadClarification, financeAnswer, financeTopic, periodBounds,
    readAccountScope, readClarification, readFinanceIntent, readPurchaseBudget, readSlots, resumeFinance, unresolvedQualifier } from './chat-finance.mjs';
import { paymentAgent } from './payment-agent.mjs';
import { forecastCommand, paymentCommand, splitCommands } from './chat-commands.mjs';
import { normalizePurchaseAmounts, purchaseExample, purchaseFollowUp, purchaseScenario, updatePurchaseReserve } from './purchase-scenario.mjs';
import { findRecurring, recurringCard, recurringText } from './recurring.mjs';
import { upgradeFor, whatIfLevels } from './plans.mjs';
import { maskText, personalWords, restore } from './mask.mjs';

export { analyticsAgent, financeAgent, paymentAgent };

const normalize = (text) => text.toLowerCase().replaceAll('ё', 'е').trim();
const daysBefore = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

const actionsText = (count) => `${count} ${[2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'действия' : 'действий'}`;
const toPlans = (next) => ({ label: next ? `Тариф ${next.name}` : 'Тарифы', open: 'plans' });
const documentNumbers = (text) => text.match(/[a-z0-9]+(?:-[a-z0-9]+)+/g) ?? [];

const amountPattern = /(?:^|\s)(\d{1,3}(?:[   ]\d{3})+|\d+)(?:[,.](\d{1,2}))?\s*(тысяч[а-я]*|тыс\.?|byn|br|(?:белорусск[а-я]*\s+|бел\.\s*)?руб(?:л[а-я]*)?)(?=$|[\s.,!?])/u;
const amountIn = (text) => {
    const amount = text.match(amountPattern);
    if (!amount) return null;
    return { text: amount[0], minor: Math.round(Number(`${amount[1].replace(/\s/g, '')}.${amount[2] ?? '0'}`) * (amount[3].startsWith('тыс') ? 100_000 : 100)) };
};
// Words that say "money" but name neither a payee nor a document.
const filler = /(?:^|\s)(?:денег|деньги|деньжат|средства|сумму|немного|пожалуйста|кому-нибудь|кому-то|оплату|платеж|перевод)(?=$|[\s.,!?])/gu;

// The most common colloquial questions, answered by the rules directly: instantly and the same way every time,
// with or without the model. Each becomes the plain question the rules already know, before any rule reads it.
const money = '(?:бабл\\p{L}*|бабк\\p{L}*|бабок|бабос\\p{L}*|лаве|денег|денюж\\p{L}*|деньжат)';
const colloquial = [
    [new RegExp(`^(?:а\\s+)?(?:сколько|скока|скоко)\\s+(?:у\\s+нас\\s+)?(?:щас\\s+|сейчас\\s+)?${money}(?:\\s+(?:на\\s+счету|на\\s+счете|осталось|есть|у\\s+нас))*\\s*\\??$`, 'u'), 'Покажи баланс'],
    [new RegExp(`^(?:а\\s+)?(?:че|чо|что|как)\\s+(?:там\\s+)?(?:у\\s+нас\\s+)?(?:по|с)\\s+(?:деньгам|деньгами|баблу|баблом|бабкам|бабками)\\s*\\??$`, 'u'), 'Покажи баланс'],
    [/^(?:а\s+)?сколько\s+(?:у\s+нас\s+|у\s+меня\s+)?(?:щас\s+|сейчас\s+)?(?:денег\s+)?(?:на\s+кармане|в\s+кармане|в\s+кассе)\s*\??$/u, 'Покажи баланс'],
    [/^(?:а\s+)?(?:глянь|посмотри|проверь)?\s*(?:че|чо|что|как)\s+(?:там\s+)?(?:у\s+нас\s+)?(?:по|с)\s+(?:деньгам|деньгами|баблу|бабкам)\s+до\s+конца\s+месяца\s*\??$/u,
        'Хватит ли денег до конца месяца?'],
    // Whole questions only: "кто должен заплатить до конца недели" keeps its period and goes to the rules as it is.
    [/^(?:а\s+)?(?:кто\s+(?:нам\s+)?(?:еще\s+)?должен(?:\s+(?:нам\s+)?(?:еще\s+)?заплатить)?|когда\s+(?:нам\s+)?(?:клиенты\s+)?(?:занес[уе]т|закинут|заплатят)(?:\s+(?:нам\s+)?(?:деньги|бабки|бабло))?)\s*\??$/u,
        'Какие поступления ожидаются?'],
    [/^(?:а\s+)?куда\s+(?:ушли|делись|уходят|утекли)\s+(?:все\s+)?(?:деньги|бабки|бабло)(?:\s+(?:в|за)\s+этом\s+месяце|\s+за\s+этот\s+месяц)?\s*\??$/u, 'Сколько потратили за этот месяц?'],
    [/^(?:а\s+)?(?:какие|что)\s+(?:у\s+нас\s+)?(?:платежи\s+)?(?:уже\s+)?запланирован\p{L}*(?:\s+платеж\p{L}*)?\s*\??$/u, 'Покажи запланированные платежи'],
    [/^(?:а\s+)?на\s+что\s+(?:больше\s+всего\s+|в\s+основном\s+)?(?:тратим|тратимся|уходят\s+деньги|уходит\s+больше|ушли\s+деньги)/u, 'Сколько потратили за этот месяц?'],
    [/^(?:а\s+)?сколько\s+(?:всего\s+)?(?:денег|бабла|бабок)\s+(?:всего\s+)?на\s+всех\s+(?:наших\s+|моих\s+)?счетах\s*\??$/u, 'Сколько денег на всех счетах?'],
    // "что мы платили ООО Каппа" is a search by payee: the rules take the name from the question as it is.
    [/^(?:а\s+)?(?:покажи|скажи|глянь)?\s*(?:что|че|чо|сколько|когда)\s+(?:мы\s+)?(?:платили|переводили|отправляли)\s+(?<payee>\p{L}.*?)\s*\??$/u, ({ payee }) => `Найди платежи ${payee}`],
    // "можешь оплатить аренду" asks to pay, not whether the money is enough.
    [/^(?:а\s+)?(?:ты\s+)?(?:можешь|можете|сможешь|сможете|не\s+мог(?:ли)?\s+бы(?:\s+ты|\s+вы)?)\s+(?:мне\s+|нам\s+)?(?<verb>оплатить|заплатить|перевести|отправить)\s+(?<rest>.+?)\s*\??$/u,
        ({ verb, rest }) => `${{ оплатить: 'Оплати', заплатить: 'Заплати', перевести: 'Переведи', отправить: 'Отправь' }[verb]} ${rest}`],
    // A cash gap in a month: the lowest balance until its end.
    [/^(?:а\s+)?(?:будет|случится|ждет\s+нас)\s+ли\s+(?:у\s+нас\s+)?кассов\p{L}*\s+разрыв(?:\s+в\s+(?<month>январе|феврале|марте|апреле|мае|июне|июле|августе|сентябре|октябре|ноябре|декабре))?\s*\??$/u,
        ({ month }) => month ? `Какой самый низкий остаток до ${monthEnds[month]}?` : 'Хватит ли денег до конца месяца?'],
];
// The last day of the month, as the rules read a date: «до конца декабря» they do not, «до 31 декабря» they do.
const monthEnds = { январе: '31 января', феврале: '28 февраля', марте: '31 марта', апреле: '30 апреля', мае: '31 мая', июне: '30 июня',
    июле: '31 июля', августе: '31 августа', сентябре: '30 сентября', октябре: '31 октября', ноябре: '30 ноября', декабре: '31 декабря' };

function plainQuestion(message) {
    const plain = normalize(message).replace(/[«»"“”]/gu, '');
    for (const [pattern, question] of colloquial) {
        const match = plain.match(pattern);
        if (match) return typeof question === 'function' ? question(match.groups ?? {}) : question;
    }
    return message;
}

function localIntent(message) {
    const text = normalize(message).replace(/[«»"“”]/gu, '');
    if (/^(?:а\s+)?(?:почему|обоснуй|объясни|откуда\s+(?:это|такие|цифр)|как\s+ты\s+(?:это\s+)?(?:посчитал|решил|понял))/u.test(text)) return { action: 'why' };
    const fault = text.match(/(?:включи|имитируй|смоделируй)\s+сбой(?:\s+(отправк|платеж))?/u);
    if (fault) return { action: 'fault_on', target: fault[1] ? 'send' : 'read' };
    if (/(?:выключи|отключи|убери)\s+сбой/u.test(text)) return { action: 'fault_off' };
    if (/^(?:да|ага|подтверждаю|подтвердить|отправляй|отправь его|давай|ок|окей)[.!\s]*$/u.test(text)) return { action: 'yes' };
    if (/^(?:нет|не надо|не нужно|отмена|отмени(?:те)?|стоп|не отправляй|передумал[а]?)[.!\s]*$/u.test(text)) return { action: 'no' };
    if (/журнал|аудит|\bлог/u.test(text)) return { action: 'audit' };
    if (/^(?:пожалуйста[, ]+)?повтори(?:те)?\s/u.test(text)) return { action: 'repeat' };
    if (paymentCommand.test(text) && /(?:^|[\s,])(?:если|при условии|после того как|только после)\s/u.test(text)) {
        return { action: 'conditional_payment' };
    }
    if (!paymentCommand.test(text)) {
        const budget = readPurchaseBudget(text);
        if (budget) return budget;
    }
    const whatIf = /что\s*,?\s*если|(?:можно|могу|стоит)\s+ли\s+(?:(?:я|мы|нам|мне|сегодня|завтра|послезавтра)\s+)*(?:купить|потратить|оплатить)|если\s+(?:куп|потрат|оплат)/u.test(text) ||
        (forecastCommand.test(text) && /куп|покупк|потрат|резерв/u.test(text));
    if (whatIf) {
        const purchase = normalizePurchaseAmounts(text);
        return /\d/u.test(purchase) ? { action: 'what_if', text: purchase } : { action: 'what_if_no_amount', text: purchase };
    }
    if (!paymentCommand.test(text)) {
        const finance = readFinanceIntent(text);
        if (finance) return finance;
    }
    if (!paymentCommand.test(text) && /хватит|хватает|прогноз|кассов[а-я]*\s+разрыв/u.test(text)) {
        return { action: 'forecast' };
    }
    if (!paymentCommand.test(text) && /найди|найти|поиск|когда\s.*(?:плат|перевод|получ|поступ|оплач)|последн[а-я]*\s+(?:платеж|перевод|оплат|поступлен|операци|списани)|(?:операци|платеж|списани|поступлени|перевод)[а-я]*\s+(?:за|в|по|от)\s/u.test(text)) {
        return { action: 'search' };
    }
    if (/^(?:пожалуйста[, ]+)?(?:переведи|оплати|заплати|отправь)(?:те)?\s*(?:денег|деньги)?\s*[.!?]*$/u.test(text)) return { action: 'clarify_payment', amountMinor: null };
    const payment = text.match(paymentCommand);
    if (payment) {
        const target = payment[1];
        if (documentNumbers(target).length > 1 || /\s(?:и|или)\s/u.test(message.replace(/«[^»]*»|"[^"]*"|“[^”]*”/gu, ''))) return { action: 'single_payment' };
        if (/[₽€$£¥]|\b(?:rub|rur|usd|eur|gbp|pln|kzt)\b|российск[а-я]*\s+руб|доллар|евро|тенге|злот/u.test(target)) {
            return { action: 'unsupported_currency' };
        }
        // A wrong amount is dropped from the target, so the reply with the right amount completes the same payment.
        const negative = target.match(/(?:^|\s)(?:[-−–]|минус)\s*\d[\d   ]*(?:[,.]\d+)?\s*(?:тысяч[а-я]*|тыс\.?|byn|br|руб[а-я]*)?/u);
        if (negative) return { action: 'invalid_negative', target: target.replace(negative[0], ' ').trim() };
        const amount = amountIn(target);
        const remaining = amount ? target.replace(amount.text, ' ') : target;
        if (/\d/u.test(remaining.replace(/[a-z][a-z\d]*(?:-[a-z\d]+)+/gu, ''))) {
            return { action: 'invalid_amount', target: remaining.replace(/(?:^|\s)\d[\d\s.,]*/gu, ' ').trim() };
        }
        if (amount && amount.minor <= 0) return { action: 'invalid_zero', target: target.replace(amount.text, ' ').trim() };
        const rest = remaining.replace(filler, ' ').replace(/[.,!?]/g, ' ').trim();
        if (!rest) return { action: 'clarify_payment', amountMinor: amount?.minor ?? null };
        return { action: 'payment', target, amountMinor: amount?.minor ?? null };
    }
    if (/регулярн|ежемесячн|повторяющ|подписк|каждый\s+месяц|платежный\s+календар/u.test(text)) return { action: 'recurring' };
    if (/свободн|(?:могу|можно|сможем)\s+(?:по)?тратить/u.test(text)) return { action: 'free' };
    if (/баланс|остаток|сколько денег/u.test(text)) return { action: 'balance' };
    if (/выписк|истори|операци|транзакци|движени[ея]\s+средств/u.test(text)) return { action: 'history' };
    if (/кто\s+(?:нам\s+)?должен|дебитор|ожида[а-я]*\s+поступ|поступлени[а-я]*\s+ожида|ждем\s+(?:денег|оплат)/u.test(text)) {
        return { action: 'receivables' };
    }
    if (/расход|поступ|итог|оборот|сводк|отчет\s+за\s+месяц/u.test(text)) {
        return { action: 'summary', weak: !/итог|оборот|сводк|отчет|^(?:покажи\s+)?(?:расходы|поступления)[?.!\s]*$/u.test(text) };
    }
    if (/обязательств|счета|к оплате|что оплатить/u.test(text)) return { action: 'bills' };
    return null;
}

const paymentActions = new Set(['payment', 'clarify_payment', 'conditional_payment', 'single_payment', 'unsupported_currency',
    'invalid_negative', 'invalid_zero', 'invalid_amount']);
const modelReadActions = new Set(['balance', 'free', 'history', 'receivables', 'summary', 'bills', 'recurring',
    'tax', 'aggregate', 'projection', 'purchase_budget', 'search', 'document_status', 'all_balances', 'due_list', 'scheduled', 'forecast', 'what_if']);

// Colloquial questions and how to classify them, with the rewritten question in the words the rules understand.
// Placeholders like [СУММА_1] stand for masked data: the model keeps them, the server puts the data back.
const intentExamples = [
    ['сколько бабла на счету', 'balance', 'Покажи баланс'],
    ['скока у нас щас лаве', 'balance', 'Покажи баланс'],
    ['чё по деньгам', 'balance', 'Покажи баланс'],
    ['сколько бабок осталось', 'balance', 'Покажи баланс'],
    ['сколько можно потратить без проблем', 'purchase_budget', 'Сколько я могу потратить?'],
    ['кто нам ещё должен заплатить', 'receivables', 'Какие поступления ожидаются?'],
    ['когда клиенты занесут деньги', 'receivables', 'Какие поступления ожидаются?'],
    ['какие поступления ждём', 'receivables', 'Какие поступления ожидаются?'],
    ['что надо оплатить на этой неделе', 'bills', 'Какие счета к оплате?'],
    ['какие счета горят', 'bills', 'Какие счета к оплате?'],
    ['куда ушли деньги в этом месяце', 'summary', 'Покажи итоги месяца'],
    ['сколько заработали за месяц', 'aggregate', 'Сколько поступило за этот месяц?'],
    ['сколько спустили в ноябре', 'aggregate', 'Сколько потратили за ноябрь?'],
    ['кому платили на прошлой неделе', 'search', 'Покажи операции за прошлую неделю'],
    ['чё мы платили [КОНТРАГЕНТ_1]', 'search', 'Найди платежи [КОНТРАГЕНТ_1]'],
    ['найди перевод на [СУММА_1]', 'search', 'Найди платёж на [СУММА_1]'],
    ['что там с [ДОКУМЕНТ_1]', 'document_status', 'Что с [ДОКУМЕНТ_1]?'],
    ['когда налоги платить', 'tax', 'Когда платить налог?'],
    ['а если взять оборудование за [ЧИСЛО_1]к', 'what_if', 'А что если сегодня купить оборудование за [ЧИСЛО_1] тысяч BYN?'],
    ['глянь чё по деньгам до конца месяца', 'forecast', 'Хватит ли денег до конца месяца?'],
    ['не уйдём в минус в декабре?', 'projection', 'Какой самый низкий остаток до конца декабря?'],
    ['что у нас запланировано', 'scheduled', 'Покажи запланированные платежи'],
    ['сколько денег на всех счетах вместе', 'all_balances', 'Сколько денег на всех счетах?'],
    ['какие платежи повторяются каждый месяц', 'recurring', 'Какие регулярные расходы запланировать на следующий месяц?'],
    ['хочу перевести [СУММА_1] партнёру', 'payment', 'Переведи [СУММА_1] партнёру'],
    ['кинь бабки контрагенту', 'payment', 'Переведи контрагенту'],
    ['можешь оплатить аренду', 'payment', 'Оплати аренду'],
    ['надо закинуть [КОНТРАГЕНТ_1] [СУММА_1]', 'payment', 'Переведи [СУММА_1] [КОНТРАГЕНТ_1]'],
    ['отправить деньги другой компании', 'payment', 'Переведи другой компании'],
    ['скинь [ФИО_1] [СУММА_1]', 'payment', 'Переведи [СУММА_1] [ФИО_1]'],
    ['закажи пиццу', 'unknown', ''],
    ['поменяй пароль', 'unknown', ''],
];

async function askModel({ name: provider, endpoint, model, key, responses, local }, message, previous, requireSpecific, values = new Map()) {
    const instructions = `Classify a Russian banking question. Handle colloquial wording, typos and speech recognition errors. For a read-only request optionally rewrite it as a clear Russian banking question in query, retaining dates, amounts, categories, exclusions, document and account scope. Use purchase_budget for questions asking how much the user can afford to spend. Use what_if for checking the effect of a purchase with a specified price. If a previous question is supplied, use it only to resolve references in the current text. If one required detail is missing, use action clarify_read and set slot to ${Object.keys(readSlots).join(', ')}. In query give the intended read-only request with the details already supplied. For other actions set slot to null. Use payment when the user asks to send, transfer or pay money now, and write query as «Переведи <amount> <recipient>» or «Оплати <what>» with only the details the user gave. Use unknown with an empty query for changes, mixed or unrelated prompts. Never turn a question into an instruction to pay: a question whether money is enough or can be spent is not a payment. Keep placeholders like [СУММА_1] or [КОНТРАГЕНТ_1] in query exactly as written.`;
    const examples = intentExamples.map(([question, action, query]) => `${question} → ${JSON.stringify({ action, query, slot: null })}`).join('\n');
    const actions = [...modelReadActions, 'payment', 'clarify_read', 'unknown'];
    const body = !responses ? {
        model, stream: false,
        messages: [
            { role: 'system', content: `${instructions} Return only JSON with fields action (one of ${actions.join(', ')}), query (string), and slot (string or null).\nExamples:\n${examples}` },
            ...(local && previous ? [{ role: 'user', content: `Предыдущий вопрос: ${previous}` }] : []),
            { role: 'user', content: message },
        ], temperature: 0, max_tokens: 120, ...(local ? { response_format: { type: 'json_object' } } : {}),
    } : {
        model, store: false,
        instructions: `${instructions} Respond using the supplied schema.\nExamples:\n${examples}`,
        input: message,
        text: { format: { type: 'json_schema', name: 'chat_intent', strict: true, schema: {
            type: 'object', additionalProperties: false, required: ['action', 'query', 'slot'],
            properties: { action: { type: 'string', enum: actions }, query: { type: 'string' },
                slot: { type: ['string', 'null'], enum: [null, ...Object.keys(readSlots)] } },
        } } },
    };

    try {
        const response = await fetch(endpoint, {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(local ? 30_000 : 8000),
            headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (!response.ok) {
            console.warn(`[${provider}] Ошибка классификации: HTTP ${response.status}.`);
            return null;
        }
        const result = await response.json();
        const output = !responses ? result.choices?.[0]?.message?.content :
            result.output?.flatMap((item) => item.content ?? []).find((item) => item.type === 'output_text')?.text;
        if (typeof output !== 'string') return null;
        const json = output.replace(/<think>[\s\S]*?<\/think>/giu, '').trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, '$1');
        const { action, query, slot } = JSON.parse(json) ?? {};
        if (!actions.includes(action) || action === 'unknown') return null;
        const rewritten = typeof query === 'string' && query.length <= 800 ? restore(query, values) : null;
        // A payment the model recognised goes through the same rules as a typed command: a draft at most, sent only with a code or a signature.
        if (action === 'payment') {
            if (requireSpecific) return null;
            const parsed = rewritten ? localIntent(rewritten) : null;
            return paymentActions.has(parsed?.action) ? { ...parsed, understoodAs: rewritten } : { action: 'clarify_payment', amountMinor: null };
        }
        if (action === 'clarify_read') {
            if (typeof slot !== 'string' || !Object.hasOwn(readSlots, slot)) return null;
            const parsed = rewritten ? localIntent(rewritten) : null;
            const base = modelReadActions.has(parsed?.action) ? { ...parsed, accountScope: readAccountScope(normalize(restore(message, values))),
                ...(parsed.action === 'search' ? { baseMessage: rewritten } : {}) } : null;
            return readClarification(slot === 'account' && !base ? 'goal' : slot, base);
        }
        if (rewritten) {
            const parsed = localIntent(rewritten);
            if (modelReadActions.has(parsed?.action) && (!requireSpecific || !parsed.weak && parsed.action !== 'summary')) {
                return parsed.action === 'search' ? { ...parsed, baseMessage: rewritten } : parsed;
            }
        }
        // A question with masked data the rewrite did not settle: the generic answer would ignore the data, so ask instead.
        if (values.size) {
            if (action === 'document_status') return readClarification('document');
            if (action === 'search' || action === 'history') return readClarification('filter');
            if (!['balance', 'free', 'receivables', 'bills', 'summary', 'forecast'].includes(action)) return readClarification('goal');
        }
        if (requireSpecific) return null;
        return ['balance', 'free', 'history', 'receivables', 'summary', 'bills', 'recurring', 'search', 'forecast'].includes(action) ? { action } : null;
    } catch {
        console.warn(`[${provider}] Не удалось получить или разобрать ответ классификатора.`);
        return null;
    }
}

// The names masked even without a legal form: the client's company and everyone it pays or is paid by.
function companyNames(api, accountId) {
    try {
        return [api.get('/profile').name, ...api.get('/counterparties').items.map(({ name }) => name),
            ...api.get(`/accounts/${accountId}/transactions`).items.map(({ counterparty_name }) => counterparty_name)];
    } catch {
        return null;
    }
}

const placeholder = /\[[^\][]+?_\d+\]/gu;

// The model writes a reply of its own, masked like a question: names and figures reach it only as placeholders
// and go back in on the server. Words with a number of the model's own, an unknown placeholder or too long are dropped,
// and the reply stays as the rules wrote it.
async function modelWords(api, accountId, audit, purpose, instructions, text, sensitive) {
    if (process.env.FINPILOT_MODEL_ANSWERS === '0') return null;
    const models = chatProviders().filter(({ responses }) => !responses);
    const names = models.length ? companyNames(api, accountId) : null;
    if (!names) return null;
    const { tagged, values, masked } = maskText(text, names, sensitive);
    for (const service of models) {
        audit?.log({ type: 'ai_request', provider: service.name, purpose, left_server: !service.local, text: tagged, masked });
        try {
            const response = await fetch(service.endpoint, {
                method: 'POST', redirect: 'error', signal: AbortSignal.timeout(service.local ? 20_000 : 8000),
                headers: { ...(service.key ? { Authorization: `Bearer ${service.key}` } : {}), 'Content-Type': 'application/json' },
                body: JSON.stringify({ model: service.model, stream: false, temperature: 0, max_tokens: 160,
                    messages: [{ role: 'system', content: instructions }, { role: 'user', content: tagged }] }),
            });
            if (!response.ok) continue;
            const output = (await response.json()).choices?.[0]?.message?.content;
            const words = typeof output === 'string' ? output.replace(/<think>[\s\S]*?<\/think>/giu, '').trim().replace(/^["«]|["»]$/gu, '') : '';
            const bare = words.replace(placeholder, '');
            if (!words || words.length > 400 || /[\d[\]]/u.test(bare) || (words.match(placeholder) ?? []).some((tag) => !values.has(tag))) continue;
            return restore(words, values);
        } catch {
            console.warn(`[${service.name}] Не удалось получить текст ответа.`);
        }
    }
    return null;
}

// Answers about money are written by the rules from the bank's data: a 3B model rephrasing them changed their meaning in tests
// ("можете оплатить" over "нет свободной суммы"), so it writes only replies to messages that are not about the account.
const chatInstructions = 'Ты ФинПилот, помощник владельца компании в банковском приложении. Ты умеешь только: показать баланс, найти операцию, '
    + 'проверить, хватит ли денег, смоделировать покупку и подготовить платёж. Ответь на сообщение по-русски, на «вы», одним-двумя короткими предложениями. '
    + 'Не называй чисел, сумм и дат. Никогда не соглашайся сделать то, что не входит в этот список, и не говори, что что-то выполнил. '
    + 'Если сообщение не о деньгах компании, вежливо скажи, что с этим не помогаешь, и предложи спросить о балансе, счетах к оплате или прогнозе.\n'
    + 'Пример: «закажи пиццу» → «Пиццу заказать не могу: я помогаю только с деньгами компании. Спросите, например, о балансе или счетах к оплате.»\n'
    + 'Пример: «привет» → «Здравствуйте! Спросите о балансе, счетах к оплате или о том, хватит ли денег до конца месяца.»';
// A reply of the model's own must point to what the assistant can do; "Закажу пиццу" is dropped.
const capability = /баланс|сч[её]т|платеж|платёж|прогноз|деньг|операци|покупк/iu;

async function modelIntent(original, previous, api, accountId, audit, { requireSpecific = false, sensitive } = {}) {
    const models = chatProviders();
    if (!models.length) return null;
    const names = companyNames(api, accountId);
    if (!names) return null;
    // The model gets numbered placeholders ([ФИО_1]); what they stand for stays here and goes back into its answer.
    const { tagged, values, masked } = maskText(original, names, sensitive);
    const prior = previous && modelReadActions.has(previous.intent.action) ? maskText(previous.message, names, personalWords(previous.message)).text : null;
    for (const [index, service] of models.entries()) {
        audit?.log({ type: 'ai_request', provider: service.name, purpose: 'intent', left_server: !service.local,
            ...(index ? { fallback_from: models[0].name } : {}), text: tagged, masked });
        const intent = await askModel(service, tagged, prior, requireSpecific, values);
        if (intent) return intent;
    }
    return null;
}

const monthName = new Intl.DateTimeFormat('ru-RU', { month: 'long', timeZone: 'UTC' });

function summaryCard(data) {
    const summary = analyticsAgent.summary(data);
    return {
        lead: 'Итоги месяца по выбранному счёту.',
        title: `Итоги за ${monthName.format(new Date(`${data.company.business_date}T00:00:00Z`))}`,
        rows: [
            { label: 'Поступило', value: signedMoney(summary.incoming || 0), tone: 'positive' },
            { label: 'Списано', value: summary.outgoing ? signedMoney(-summary.outgoing) : '0 BYN' },
            { label: 'Осталось оплатить по счетам', value: formatMoney(summary.outstanding), tone: summary.outstanding ? 'warning' : null },
        ],
    };
}

// What the agent understood, in the user's words, for the explanation.
const understood = {
    tax: 'проверить ближайший налог', document_status: 'узнать статус документа', all_balances: 'показать остатки по всем счетам',
    due_list: 'отобрать платежи по сроку и статусу', projection: 'рассчитать прогноз на нужную дату',
    aggregate: 'посчитать операции за указанный период', scheduled: 'показать запланированные платежи',
    balance: 'показать баланс счёта', free: 'посчитать свободные деньги до конца месяца', recurring: 'найти регулярные платежи',
    receivables: 'показать ожидаемые поступления', history: 'показать последние операции', bills: 'показать счета к оплате',
    summary: 'подвести итоги месяца', payment: 'подготовить платёж', repeat: 'повторить прошлый платёж по выписке',
    search: 'найти операцию в выписке', forecast: 'проверить, хватит ли денег до конца месяца',
    what_if: 'смоделировать покупку и её влияние на остаток', what_if_no_amount: 'смоделировать покупку',
    purchase_budget: 'рассчитать предельную сумму покупки по прогнозу',
    clarify_payment: 'перевести деньги', invalid_amount: 'подготовить платёж', invalid_negative: 'подготовить платёж',
    invalid_zero: 'подготовить платёж', single_payment: 'оплатить несколько счетов сразу', unsupported_currency: 'платёж в иностранной валюте',
    yes: 'подтвердить подготовленный платёж', no: 'отменить подготовленный платёж или незаконченный запрос',
    confirm: 'отправить подтверждённый платёж',
};
const reserveMinor = 10_000_000;
// The last explained answer per account, so "почему?" refers to what the user just saw.
// Kept next to the bank database, so a server restart in the middle of a demo does not make the assistant forget the thread.
const conversationsFile = process.env.FINPILOT_DB
    ? join(dirname(resolve(process.env.FINPILOT_DB)), 'chat-context.json')
    : fileURLToPath(new URL('../.local/chat-context.json', import.meta.url));
// Maps are written as { $map: [...] }; functions on a stored trace are dropped, only its text is needed for "почему?".
const toJson = (key, value) => value instanceof Map ? { $map: [...value] } : value;
const fromJson = (key, value) => value && Array.isArray(value.$map) ? new Map(value.$map) : value;
function loadConversations() {
    try {
        return existsSync(conversationsFile) ? new Map(JSON.parse(readFileSync(conversationsFile, 'utf8'), fromJson)) : new Map();
    } catch {
        return new Map();
    }
}
function saveConversations() {
    try {
        mkdirSync(dirname(conversationsFile), { recursive: true });
        const temporaryFile = `${conversationsFile}.${process.pid}.tmp`;
        writeFileSync(temporaryFile, JSON.stringify([...conversations], toJson));
        renameSync(temporaryFile, conversationsFile);
    } catch (error) {
        console.warn(`Контекст чата не сохранён: ${error.message}`);
    }
}
const conversations = loadConversations();
const pendingLifetime = 10 * 60_000;
const conversationLifetime = 60 * 60_000;

function conversation(accountId, id) {
    const now = Date.now();
    for (const [key, state] of conversations) {
        if (now - state.at > conversationLifetime) conversations.delete(key);
    }
    const key = JSON.stringify([accountId, id]);
    const current = conversations.get(key) ?? { accountId, topics: new Map() };
    if (!conversations.has(key) && conversations.size >= 256) conversations.delete(conversations.keys().next().value);
    conversations.delete(key);
    conversations.set(key, current);
    current.at = now;
    return current;
}

class ApiFailure extends Error {
    constructor(api, label) {
        super(`${api} вернул HTTP 500`);
        Object.assign(this, { api, label, status: 500 });
    }
}

function createTrace(question, intent, accountId, audit, api) {
    const trace = { question, intent: intent?.action ?? 'unknown', steps: [], facts: [], assumptions: [], gaps: [], reason: null, conclusion: null };
    // Every bank API call goes through here: it is logged and becomes a step of the explanation.
    // A 5xx stops the request as a bank failure; a 4xx comes back as the bank's own message.
    trace.call = (method, path, label, summary, body) => {
        const endpoint = `${method} /bank/v1${path}`;
        let result;
        try {
            result = method === 'GET' ? api.get(path) : api.post(path, body);
        } catch (error) {
            if (!(error instanceof BankError)) throw error;
            trace.steps.push(`[API] ${endpoint} — ${label}: HTTP ${error.status} ${error.code ?? ''}`.trim());
            audit?.log({ type: 'api_call', api: endpoint.split('?')[0], account_id: accountId, status: error.status, code: error.code ?? null });
            if (error.status >= 500) throw new ApiFailure(endpoint, label);
            throw error;
        }
        const said = summary(result);
        trace.steps.push(`[API] ${endpoint} — ${label}: ${said}`);
        audit?.log({ type: 'api_call', api: endpoint.split('?')[0], account_id: accountId, status: body ? 201 : 200, result: said });
        return result;
    };
    trace.step = (text) => trace.steps.push(text);
    return trace;
}

// Collects what the agents need about one account, endpoint by endpoint.
function loadAccount(api, accountId, trace, accountScope) {
    const items = (path, label, noun) => trace.call('GET', path, label, (result) => `${noun} ${result.count}`).items;
    const company = trace.call('GET', '/profile', 'профиль клиента', (result) => `дата банка ${result.business_date}`);
    const accounts = items('/accounts', 'счета и остатки', 'счетов');
    if (!accounts.some(({ id }) => id === accountId)) throw new BankError('Счёт не найден.', 404);
    if (accountScope) {
        const matches = accounts.filter(({ name }) => normalize(name).startsWith(accountScope));
        if (matches.length !== 1) throw new BankError(matches.length
            ? `Подходит несколько счетов: ${matches.map(({ name }) => name).join(', ')}. Выберите нужный счёт в приложении.`
            : `Счёт с названием «${accountScope === 'резервн' ? 'Резервный' : 'Основной'}» не найден.`);
        accountId = matches[0].id;
    }
    const base = `/accounts/${accountId}`;
    return {
        company, accounts, accountId,
        transactions: items(`${base}/transactions`, 'выписка', 'операций'),
        bills: items(`${base}/obligations`, 'обязательства к оплате', 'обязательств'),
        receivables: items(`${base}/receivables`, 'ожидаемые поступления', 'поступлений'),
        orders: items(`${base}/payments`, 'платёжные поручения', 'поручений'),
        payees: items('/counterparties', 'справочник получателей с реквизитами', 'получателей'),
    };
}

// Statement search goes to the bank with filters instead of sifting a downloaded list.
function findTransactions(trace, data, query) {
    const params = new URLSearchParams({ status: 'booked' });
    if (query.counterparties.length) params.set('counterparty_id', query.counterparties.map(({ id }) => id).join(','));
    if (query.category) params.set('category', query.category);
    if (query.excludeCategory) params.set('exclude_category', query.excludeCategory);
    if (query.from) {
        params.set('from', query.from);
        params.set('to', query.to);
    } else if (query.day) {
        params.set('from', query.day);
        params.set('to', query.day);
    } else if (query.month) {
        params.set('from', `${query.month}-01`);
        params.set('to', `${query.month}-31`);
    }
    if (query.amountMinor) params.set('amount_minor', String(query.amountMinor));
    if (query.amountFilter?.min != null) params.set('min_amount_minor', String(query.amountFilter.min));
    if (query.amountFilter?.max != null) params.set('max_amount_minor', String(query.amountFilter.max));
    if (query.documentRef) params.set('document_ref', query.documentRef);
    if (query.direction) params.set('direction', query.direction);
    return trace.call('GET', `/accounts/${data.accountId}/transactions?${params}`, 'поиск операций по фильтрам',
        (result) => `найдено ${result.count}`).items;
}

function explain(trace) {
    if (!trace) return 'В этом разговоре я ещё ничего не считал и не делал, поэтому объяснять пока нечего. Задайте вопрос, а потом спросите «почему?».';
    const list = (items) => items.map((item) => `• ${item}`);
    return [
        `Объясняю ответ на «${trace.question}».`,
        `Что я понял: ${understood[trace.intent] ?? 'запрос не распознан'}.`,
        ...(trace.reason ? [`Почему я ответил именно так: ${trace.reason}`] : []),
        ...(trace.steps.length ? ['Что я сделал:', ...trace.steps.map((step, index) => `${index + 1}. ${step}`)] : ['Запросов к банку не делал.']),
        ...(trace.facts.length ? ['Факты из данных банка:', ...list(trace.facts)] : []),
        ...(trace.assumptions.length ? ['Допущения (это не факты, они могут не сбыться):', ...list(trace.assumptions)] : []),
        ...(trace.gaps.length ? ['Чего не хватает в данных и как это влияет на вывод:', ...list(trace.gaps)] : []),
        ...(trace.conclusion ? [`Вывод: ${trace.conclusion}`] : []),
    ].join('\n');
}

const billFacts = (entries) => entries.map((entry) => `${entry.document_ref ?? entry.id} · ${entry.counterparty_name} · ${formatMoney(entry.amount_minor)} · ${dateText(entry.date)}`);

// Runs the scheduled money of the period day by day; outflows go first on a shared day, as the cautious case.
function runBalance(start, events) {
    let balance = start;
    let low = { minor: start, date: null };
    const closing = new Map();
    for (const event of [...events].sort((a, b) => a.date.localeCompare(b.date) || a.delta - b.delta)) {
        balance += event.delta;
        closing.set(event.date, balance);
        if (balance < low.minor) low = { minor: balance, date: event.date };
    }
    return { end: balance, low, closing };
}

// With no salary bill in the bank, the last salary paid stands in for it, and the reply says it is an estimate.
function estimatePayroll(data, position, outflows, trace) {
    const billed = outflows.find(({ category }) => category === 'payroll');
    if (billed) {
        trace.facts.push(`Зарплата ${billed.document_ref}: ${formatMoney(billed.amount_minor)} к ${dateText(billed.date)} — сумма из счёта в банке, не оценка.`);
        return null;
    }
    const last = data.transactions.find((entry) => entry.category === 'payroll' && entry.amount_minor < 0 && entry.status === 'booked');
    if (!last) {
        trace.gaps.push('В выписке нет выплат зарплаты, поэтому зарплату в прогнозе не учитываю. Если она будет, остаток окажется меньше.');
        return null;
    }
    const month = position.as_of.slice(0, 7);
    if (last.booking_date.startsWith(month)) return null;
    const day = `${month}-${last.booking_date.slice(8, 10)}`;
    const date = day < position.as_of ? position.as_of : day > position.period_end ? position.period_end : day;
    const amount = -last.amount_minor;
    trace.assumptions.push(`Счёта на зарплату за этот месяц в банке нет. Для оценки взял сумму прошлой выплаты — ${formatMoney(amount)} ` +
        `(${dateText(last.booking_date)}, ${last.document_ref ?? 'без документа'}) — и дату ${dateText(date)}. Если зарплата будет другой, итог изменится на разницу.`);
    return { id: 'payroll_estimate', document_ref: 'зарплата (оценка)', counterparty_name: last.counterparty_name, amount_minor: amount, date, category: 'payroll', estimated: true };
}

function forecast(data, trace, intent) {
    const position = financeAgent.position(data);
    const today = position.as_of;
    const end = intent.until ? endDate(intent.until, position) : intent.when ? periodBounds(intent.when, today)[1] : position.period_end;
    if (!end || end < today || end > daysBefore(today, -365)) {
        return askReadClarification(trace, readClarification('date', intent, 'Укажите дату прогноза в пределах ближайших 365 дней.'));
    }
    const outflows = position.outflows.filter(({ date }) => date <= end);
    const estimate = estimatePayroll(data, position, position.outflows.filter(({ date }) => date <= position.period_end), trace);
    const payroll = estimate && estimate.date <= end ? estimate : null;
    if (payroll) outflows.push(payroll);
    const billed = outflows.filter(({ estimated }) => !estimated);
    const inflows = position.inflows.filter(({ date }) => date <= end);
    const available = position.balance.available_minor;
    trace.step(`Отобрал обязательные платежи и ожидаемые поступления до ${dateText(end)} и прогнал остаток по дням.`);
    const out = outflows.reduce((sum, entry) => sum + entry.amount_minor, 0);
    const inn = inflows.reduce((sum, entry) => sum + entry.amount_minor, 0);
    const debits = outflows.map((entry) => ({ date: entry.date, delta: -entry.amount_minor }));
    const safe = runBalance(available, debits);
    const hoped = runBalance(available, [...debits, ...inflows.map((entry) => ({ date: entry.date, delta: entry.amount_minor }))]);

    trace.facts.push(`Доступный остаток на ${dateText(position.as_of)}: ${formatMoney(available)}${position.balance.held_minor ? ` (банк удерживает ${formatMoney(position.balance.held_minor)})` : ''}.`,
        `Обязательные платежи по счетам в банке до ${dateText(end)}: ${formatMoney(out - (payroll?.amount_minor ?? 0))}${billed.length ? ` — ${billFacts(billed).join('; ')}` : ''}.`,
        `Ожидаемые поступления до ${dateText(end)}: ${formatMoney(inn)}${inflows.length ? ` — ${billFacts(inflows).join('; ')}` : ''}.`);
    if (inflows.length) trace.assumptions.push('Клиенты заплатят в ожидаемую дату и полной суммой. Если оплата задержится, остаток будет как в расчёте «без поступлений».');
    if (position.overdue_inflows.length) trace.gaps.push(`Просроченные поступления на ${formatMoney(position.overdue_inflows.reduce((sum, entry) => sum + entry.amount_minor, 0))} не учитываю: срок прошёл, дата оплаты неизвестна.`);
    trace.gaps.push('В банке не видны расходы, по которым ещё нет счёта (будущие закупки, налоги без документа). Если они будут, остаток окажется меньше прогноза.');

    const verdict = safe.low.minor >= 0 ? `Да, хватит до ${dateText(end)}, даже если ожидаемые поступления задержатся.`
        : hoped.low.minor >= 0 ? `Хватит до ${dateText(end)}, но только если клиенты заплатят вовремя.`
            : `Не хватит: ${dateText(hoped.low.date)} возникнет разрыв ${formatMoney(-hoped.low.minor)}.`;
    trace.conclusion = verdict;
    // Bills the bank holds are facts; the salary estimate is shown apart, so it never reads as a bill.
    const billedMinor = out - (payroll?.amount_minor ?? 0);
    const reply = [
        verdict, 'Почему:',
        `• сейчас доступно ${formatMoney(available)};`,
        billedMinor ? `• до ${dateText(end)} обязательных платежей по счетам в банке ${formatMoney(billedMinor)} (${billed.length} шт.);`
            : `• счетов к оплате до ${dateText(end)} в банке нет;`,
        ...(payroll ? [`• зарплата ${formatMoney(payroll.amount_minor)} — не счёт из банка, а моя оценка по прошлой выплате (${dateText(payroll.date)}); если её не будет, останется больше;`] : []),
        `• ожидается поступлений ${formatMoney(inn)}${inflows.length ? ' — это допущение, деньги ещё не пришли' : ''};`,
        `• на ${dateText(end)} останется ${formatMoney(hoped.end)}, без поступлений — ${formatMoney(safe.end)};`,
        `• самый низкий остаток: ${formatMoney(hoped.low.minor)}${hoped.low.date ? ` (${dateText(hoped.low.date)})` : ''}, без поступлений — ${formatMoney(safe.low.minor)}.`,
        `Пробел в данных: ${trace.gaps.at(-1)}`,
        'Спросите «почему?», чтобы увидеть все данные и допущения.',
    ];
    const card = { lead: verdict, title: `Прогноз до ${dateText(end)}`, rows: [
        { label: 'Доступно сейчас', value: formatMoney(available) },
        { label: 'Обязательные платежи по счетам', value: billedMinor ? `−${formatMoney(billedMinor)}` : 'нет', tone: billedMinor ? 'negative' : null },
        ...(payroll ? [{ label: 'Зарплата (оценка, счёта нет)', value: `−${formatMoney(payroll.amount_minor)}`, tone: 'warning' }] : []),
        { label: 'Ожидаемые поступления (допущение)', value: `+${formatMoney(inn)}`, tone: 'positive' },
        { label: 'Останется на конец периода', value: formatMoney(hoped.end), tone: hoped.end < 0 ? 'negative' : null },
        { label: 'Без поступлений', value: formatMoney(safe.end), tone: safe.end < 0 ? 'negative' : 'warning' },
    ] };
    if (end > today) {
        const points = [];
        let balance = available;
        for (let date = today; date <= end; date = daysBefore(date, -1)) {
            balance = hoped.closing.get(date) ?? balance;
            points.push({ date, balance });
        }
        card.chart = { title: 'Остаток на конец дня с ожидаемыми поступлениями', points };
    }
    return { reply: reply.join('\n'), card };
}

function whatIf(data, text, trace, activePlan, timing) {
    if (activePlan && !activePlan.what_if) {
        const next = upgradeFor(activePlan, (plan) => plan.what_if);
        trace.reason = `прогноз «Что если» не входит в тариф ${activePlan.name}.`;
        return { reply: `Прогноз «Что если» доступен с тарифа ${next.name}. На тарифе ${activePlan.name} могу показать баланс, `
            + 'свободные деньги и хватит ли денег до конца месяца.', card: { choices: [toPlans(next)] } };
    }
    const level = activePlan ? whatIfLevels[activePlan.what_if] : whatIfLevels.full;
    const result = purchaseScenario(data, text, trace, reserveMinor, level, timing);
    if (level < whatIfLevels.full && result.card?.items) {
        const next = upgradeFor(activePlan, (plan) => whatIfLevels[plan.what_if] > level);
        result.card.notes = [...(result.card.notes ?? []), { tone: 'info', text: level === whatIfLevels.basic
            ? `На тарифе ${next.name} — свой резерв, вариант «купить после поступления» и проверка на задержку поступлений.`
            : `На тарифе ${next.name} — проверка на задержку поступлений и полный прогноз.` }];
        result.card.choices = [...(result.card.choices ?? []), toPlans(next)];
    }
    if (!trace.conclusion) {
        trace.reason = result.reply;
        trace.pending = { kind: 'what_if' };
    }
    return result;
}

function search(data, message, trace, activePlan, intent) {
    const query = searchQuery(data, intent.baseMessage ?? message);
    if (intent.amountFilter) {
        query.amountFilter = intent.amountFilter;
        query.amountMinor = null;
    }
    if (intent.excludeCategory) query.excludeCategory = intent.excludeCategory;
    if (intent.followPeriod) {
        [query.from, query.to] = periodBounds(intent.followPeriod, data.company.business_date);
        query.day = query.month = null;
    }
    trace.step(`Разобрал запрос: ${describeQuery(query)}.`);
    if (query.unknownName) {
        trace.reason = `в запросе есть название «${query.unknownName}», но такого контрагента в выписке нет. Искать по всей выписке вместо него было бы подменой запроса.`;
        trace.gaps.push(`Контрагента «${query.unknownName}» нет среди тех, с кем были операции по счёту.`);
        trace.conclusion = 'операция не найдена, предложил варианты.';
        return { reply: [`Контрагента «${query.unknownName}» в выписке нет, поэтому операций по нему не нашёл.`, 'Что можно сделать:',
            ...searchAgent.alternatives(data, { ...query, unknownName: null }).map((tip) => `• ${tip};`),
            '• проверьте название или ищите по дате, сумме или номеру документа.'].join('\n') };
    }
    if (!hasClues(query)) {
        trace.reason = 'в запросе нет ни контрагента, ни даты, ни суммы, ни номера документа, поэтому я не знаю, что именно искать.';
        return askReadClarification(trace, readClarification('filter', { ...intent, baseMessage: intent.baseMessage ?? message }));
    }
    const everything = findTransactions(trace, data, query);
    // The plan sets how far back the assistant looks.
    const cutoff = activePlan?.search_days ? daysBefore(data.company.business_date, activePlan.search_days) : null;
    const statement = cutoff ? everything.filter(({ booking_date }) => booking_date >= cutoff) : everything;
    const older = everything.length - statement.length;
    const deeper = older ? upgradeFor(activePlan, (plan) => plan.search_days === null || plan.search_days > activePlan.search_days) : null;
    if (older) trace.step(`Тариф ${activePlan.name}: поиск за ${activePlan.search_days} дн. (с ${dateText(cutoff)}), старых операций пропущено: ${older}.`);
    if (older && !statement.length) {
        trace.reason = `подходящие операции старше ${activePlan.search_days} дней, а глубже тариф ${activePlan.name} не ищет.`;
        return { reply: `За последние ${activePlan.search_days} дней (с ${dateText(cutoff)}) таких операций нет. `
            + `Более старых подходящих операций: ${older}. Поиск глубже — на тарифе ${deeper.name}`
            + `${deeper.search_days === null ? ' (вся история)' : ` (${deeper.search_days} дней)`}.`, card: { choices: [toPlans(deeper)] } };
    }
    // "Последний платёж" with nothing else means a payment to someone, not the bank's own fee.
    const bare = query.latestOnly && !query.counterparties.length && !query.category && !query.day && !query.from && !query.month
        && !query.amountMinor && !query.amountFilter && !query.excludeCategory && !query.documentRef;
    const toSomeone = bare ? statement.filter(({ counterparty_id }) => counterparty_id) : statement;
    if (toSomeone.length < statement.length && toSomeone.length) trace.step('Комиссии банка пропустил: в запросе платёж контрагенту.');
    const found = toSomeone.length ? toSomeone : statement;
    if (!found.length) {
        trace.reason = 'поиск вернул пустой результат, поэтому я предложил изменить условия, а не ответил «ничего нет».';
        trace.gaps.push(`По условиям «${describeQuery(query)}» в выписке нет проведённых операций.`);
        trace.conclusion = 'операция не найдена.';
        return { reply: [`По условиям «${describeQuery(query)}» операций в выписке нет.`, 'Что можно сделать:',
            ...searchAgent.alternatives(data, query).map((tip) => `• ${tip};`), '• измените период или контрагента и спросите ещё раз.'].join('\n') };
    }
    const shown = query.latestOnly ? found.slice(0, 1) : found.slice(0, 5);
    trace.facts.push(...shown.map((entry) => `${searchAgent.line(entry)} (id ${entry.id}, ссылка банка ${entry.bank_reference ?? '—'}).`));
    const head = query.latestOnly ? `Последняя операция: ${searchAgent.line(found[0])}.` : `Найдено операций: ${found.length}${found.length > 5 ? ', показываю 5 последних' : ''}.`;
    trace.conclusion = head;
    const account = data.accounts.find(({ id }) => id === data.accountId);
    // Ready-made follow-ups built from what was found: the same operation by its date, amount or document.
    const [first] = shown;
    const noun = first.amount_minor > 0 ? 'поступление' : 'платёж';
    const card = searchAgent.card(shown, query.latestOnly ? 'Последняя операция' : 'Операции');
    card.choices = [
        !query.day && { label: 'По дате', prompt: `Найди ${noun} от ${dateText(first.booking_date)}` },
        !query.amountMinor && { label: 'По сумме', prompt: `Найди ${noun} на ${formatMoney(Math.abs(first.amount_minor))}` },
        !query.documentRef && first.document_ref && { label: 'По номеру документа', prompt: `Найди ${noun} ${first.document_ref}` },
    ].filter(Boolean);
    if (older) {
        card.notes.push({ tone: 'info', text: `Поиск за ${activePlan.search_days} дней. Ещё ${older} операц. старше ${dateText(cutoff)} — на тарифе ${deeper.name}.` });
        card.choices.push(toPlans(deeper));
    }
    return {
        reply: [head, ...(query.latestOnly ? [] : shown.map((entry) => `• ${searchAgent.line(entry)}`)),
            `Источник: выписка по счёту «${account.name}», проведённые операции; условия: ${describeQuery(query)}`].join('\n'),
        card,
    };
}

function preparePayment(api, data, draft, purpose, trace, audit) {
    const risk = trace.call('POST', '/payments/check', 'проверка рисков платежа',
        (result) => result.blocked ? 'заблокирован' : `предупреждений ${result.warnings.length}`, draft);
    trace.step(`Проверил риски: ${risk.blocked ? `платёж заблокирован — ${risk.warnings[0]}` : risk.warnings.length ? risk.warnings.join(' ').replace(/\.$/, '') : 'замечаний нет'}.`);
    if (risk.blocked) {
        trace.reason = risk.warnings[0];
        trace.conclusion = 'черновик не создан.';
        return { reply: risk.warnings[0] };
    }
    const { reply, card, warnings } = paymentAgent.review(data, draft, purpose);
    const finish = (order, result = { reply, card }) => {
        audit?.log({ type: 'draft_created', order_id: order.id, account_id: order.account_id, counterparty: order.counterparty_name,
            document_ref: order.document_ref, amount_minor: order.amount_minor, purpose, status: 'awaiting_confirmation' });
        trace.facts.push(`Получатель: ${order.counterparty_name}; сумма: ${formatMoney(order.amount_minor)}; назначение: ${purpose}.`);
        trace.step('Черновик ждёт подтверждения с помощью SMS-кода или подписи.');
        trace.conclusion = 'черновик платежа подготовлен и ждёт подтверждения.';
        return { ...result, order: { ...order, warnings: [...warnings, ...(order.warnings ?? [])] } };
    };
    if (trace.deferPayments) {
        trace.deferred = { draft: { ...draft, purpose }, finish };
        return { reply, card };
    }
    return finish(trace.call('POST', '/payments', 'создание черновика платёжного поручения',
        (created) => `черновик ${created.id}, статус ${created.status}`, { ...draft, purpose }));
}

function repeat(api, data, message, trace, audit) {
    const query = { ...searchQuery(data, message), direction: 'out', latestOnly: true };
    trace.step(`Ищу в выписке последнее списание: ${describeQuery(query)}.`);
    // An unknown payee name finds nothing rather than repeating some other payment.
    const [last] = query.unknownName ? [] : findTransactions(trace, data, query);
    if (!last) {
        trace.reason = 'в выписке не нашлось списания, которое можно повторить, поэтому я предложил уточнить контрагента или период.';
        trace.conclusion = 'черновик не создан.';
        return { reply: [`Не нашёл в выписке списаний по условиям «${describeQuery(query)}».`,
            ...searchAgent.alternatives(data, query).map((tip) => `• ${tip};`), '• уточните, какой платёж повторить, например «Повтори последний платёж ООО Альфа».'].join('\n') };
    }
    trace.step(`Нашёл: ${searchAgent.line(last)}.`);
    trace.facts.push(`Исходная операция: ${searchAgent.line(last)} (id ${last.id}).`);
    const payee = data.payees.find(({ id }) => id === last.counterparty_id);
    if (!payee) {
        trace.gaps.push(`У контрагента «${last.counterparty_name ?? 'банк'}» нет платёжных реквизитов в справочнике.`);
        trace.conclusion = 'черновик не создан.';
        return { reply: `Нашёл операцию: ${searchAgent.line(last)}. Повторить её не могу: у этого контрагента нет реквизитов для платежа в справочнике.` };
    }
    trace.step(`Взял из найденной операции получателя «${payee.name}», сумму ${formatMoney(-last.amount_minor)} и назначение «${last.description}»; реквизиты получателя — из справочника контрагентов.`);
    const draft = { account_id: data.accountId, counterparty_id: payee.id, obligation_id: null, document_ref: null, amount_minor: -last.amount_minor };
    const result = preparePayment(api, data, draft, last.description, trace, audit);
    if (result.order || trace.deferred) result.reply = `Основа — платёж ${dateText(last.booking_date)}${last.document_ref ? ` по документу ${last.document_ref}` : ''}.\n${result.reply}`;
    return result;
}

const clarifications = {
    conditional_payment: () => ({
        reply: 'В запросе есть условие для оплаты. Могу сначала проверить его по данным банка. Скажите, что проверить.',
        reason: 'условие из запроса нельзя применять к обычному черновику платежа.',
    }),
    clarify_payment: (intent) => ({
        reply: intent.amountMinor
            ? `Кому перевести ${formatMoney(intent.amountMinor)}? Укажите получателя из справочника, например «Переведи ${formatMoney(intent.amountMinor)} ООО Альфа», или номер счёта к оплате.`
            : 'Укажите сумму и получателя — без этого я не смогу подготовить платёж. Например: «Переведи 2 500 BYN ООО Альфа» или «Оплати» и номер счёта к оплате.',
        reason: intent.amountMinor ? 'в запросе есть сумма, но нет получателя — обязательного реквизита платежа. Когда речь о деньгах, я не угадываю.'
            : 'в запросе нет суммы и получателя — это обязательные реквизиты платежа. Когда речь о деньгах, я не угадываю, а спрашиваю.',
    }),
    invalid_negative: () => ({ reply: 'Сумма платежа не может быть отрицательной. Укажите положительную сумму, например «Переведи 5000 BYN ООО Альфа».',
        reason: 'сумма в запросе отрицательная. Такой платёж невозможен, поэтому я попросил исправить сумму, а не стал менять знак сам.' }),
    invalid_zero: () => ({ reply: 'Сумма платежа должна быть больше нуля. Укажите сумму, например «Переведи 5000 BYN ООО Альфа».',
        reason: 'сумма в запросе равна нулю, такой платёж не имеет смысла.' }),
    invalid_amount: () => ({ reply: 'Укажите сумму в белорусских рублях, например «5000 BYN».',
        reason: 'в запросе есть число без валюты: я не могу быть уверен, что это сумма в BYN.' }),
    unsupported_currency: () => ({ reply: 'Платежи доступны только в белорусских рублях (BYN).', reason: 'счета компании открыты только в BYN.' }),
    single_payment: () => ({ reply: 'Уточните каждый платёж: «Оплати» и номер счёта к оплате, для каждого платежа отдельно.',
        reason: 'в запросе не удалось однозначно определить, что оплатить.' }),
    what_if_no_amount: () => ({ reply: 'Какую сумму покупки смоделировать? Например: «Что если купить оборудование за 250 тысяч BYN?»',
        reason: 'без суммы покупки нельзя посчитать, как изменится остаток.' }),
};

const menu = {
    lead: 'Вот что я умею. Нажмите, чтобы спросить:', choices: [
        { label: 'Баланс', prompt: 'Покажи баланс' }, { label: 'Хватит ли денег', prompt: 'Хватит ли денег до конца месяца?' },
        { label: 'Найти платёж', prompt: 'Найди последний платёж' }, { label: 'Счета к оплате', prompt: 'Какие счета к оплате?' },
        { label: 'А что если?', prompt: purchaseExample },
        { label: 'Повторить платёж', prompt: 'Повтори последний платёж' },
    ],
};

// "да" never moves money: only an SMS code or a device signature does. "нет" cancels what is waiting.
function answerYesNo(api, accountId, action, trace, audit, state) {
    const { pending } = state;
    if (action === 'no' && pending) {
        trace.step(`Отменил незаконченный запрос «${pending.question}».`);
        trace.conclusion = 'незаконченный запрос отменён, ничего не выполнялось.';
        return { reply: 'Хорошо, отменил. Ничего не выполнял.' };
    }
    if (action === 'yes' && pending) return { reply: `Мне всё ещё не хватает данных. ${pending.ask}` };
    const orderId = state.draft;
    if (Array.isArray(orderId)) return { reply: 'В запросе несколько черновиков. Выберите карточку нужного платежа для подтверждения или отмены.' };
    const data = orderId ? loadAccount(api, accountId, trace) : null;
    const order = data?.orders.find(({ id }) => id === orderId);
    if (!order || order.status !== 'draft') {
        trace.reason = 'нет черновика, который ждёт подтверждения, поэтому подтверждать или отменять нечего.';
        return { reply: action === 'yes' ? 'Подтверждать нечего: нет подготовленного черновика. Например, спросите «Какие счета к оплате?» и выберите счёт.'
            : 'Отменять нечего: нет подготовленного черновика.' };
    }
    const what = `${formatMoney(order.amount_minor)} получателю «${order.counterparty_name}»`;
    trace.facts.push(`Черновик ${order.id}: ${what}, статус «черновик».`);
    if (action === 'no') {
        const cancelled = trace.call('POST', `/payments/${order.id}/cancel`, 'отмена черновика', (result) => `статус ${result.status}`);
        audit?.log({ type: 'payment_cancelled', actor: 'user', channel: 'chat', order_id: order.id, account_id: accountId,
            counterparty: order.counterparty_name, document_ref: order.document_ref, amount_minor: order.amount_minor, result: 'not_sent' });
        delete state.draft;
        trace.reason = 'вы ответили «нет», поэтому платёж не отправлен, а черновик отменён.';
        trace.conclusion = 'платёж не отправлен, деньги не списаны.';
        return { reply: `Черновик отменён: ${what}. Платёж не отправлен, деньги не списаны.`, order: cancelled };
    }
    audit?.log({ type: 'confirmation_hint', channel: 'chat', order_id: order.id, account_id: accountId,
        counterparty: order.counterparty_name, amount_minor: order.amount_minor, result: 'not_sent' });
    trace.reason = 'слово «да» в чате не считается подтверждением: его легко написать случайно. Платёж уходит только с кодом из SMS или цифровой подписью, и этот факт попадает в журнал.';
    trace.conclusion = 'платёж ещё не отправлен, ждёт кода или подписи.';
    return { reply: `Чтобы отправить ${what}, нажмите «Подтвердить» на карточке ниже и введите код из SMS или подпишите на привязанном телефоне. ` +
        'Без кода платёж не уйдёт. Чтобы отменить, напишите «нет».', order };
}

// Joins a short answer to the question the agent asked before, e.g. "5000 BYN" after "Укажите сумму".
function continuation(pending, message) {
    if (pending.kind === 'read') return fillReadClarification(pending, normalize(message));
    if (pending.kind === 'what_if') {
        const full = purchaseFollowUp(pending.purchase, normalize(message));
        return full ? localIntent(full) : null;
    }
    const intent = localIntent(`переведи ${pending.target ?? ''} ${message}`.replace(/\s+/g, ' '));
    if (intent && ['payment', 'clarify_payment'].includes(intent.action) && intent.amountMinor == null && pending.amountMinor) {
        return { ...intent, amountMinor: pending.amountMinor };
    }
    return intent;
}

async function respond(api, accountId, message, intent, trace, audit, options) {
    const action = intent?.action;
    if (action === 'clarify_read') return askReadClarification(trace, intent);
    if (action === 'document_status' && !intent.ref) {
        return askReadClarification(trace, readClarification('document', intent));
    }
    if (clarifications[action]) {
        const { reply, reason } = clarifications[action](intent);
        trace.reason = reason;
        trace.conclusion = 'задал уточняющий вопрос, ничего не выполнял.';
        if (action === 'what_if_no_amount') trace.pending = { kind: 'what_if', purchase: intent.text };
        else if (action === 'clarify_payment' || action.startsWith('invalid_')) {
            trace.pending = { kind: 'payment', amountMinor: intent.amountMinor ?? null, target: intent.target ?? '' };
        }
        return { reply };
    }
    if (action === 'yes' || action === 'no') return answerYesNo(api, accountId, action, trace, audit, options.state);
    if (!action || action === 'unknown') {
        trace.reason = 'запрос не похож ни на одну операцию, которую я умею выполнять, поэтому я показал список возможностей.';
        const words = await modelWords(api, accountId, audit, 'reply', chatInstructions, message, options.sensitive);
        if (words && capability.test(words)) return { reply: words, card: { ...menu, lead: words } };
        return { reply: 'Могу показать баланс, найти операцию в выписке, проверить, хватит ли денег, смоделировать покупку и подготовить платёж. Например: «Какие счета к оплате?».', card: menu };
    }
    const data = loadAccount(api, accountId, trace, accountScopedActions.has(action) && !intent.all && action !== 'all_balances' ? intent.accountScope : null);
    const { plan, decorate } = options;
    if (['tax', 'document_status', 'all_balances', 'due_list', 'projection', 'purchase_budget', 'aggregate', 'scheduled', 'receipt_reference'].includes(action)) {
        const planned = ['projection', 'purchase_budget', 'scheduled'].includes(action) ? decorate?.(data) : undefined;
        const result = financeAnswer(data, intent, trace, { plan, planned, reserveMinor,
            accounts: () => data.accounts.map(({ id }) => id === data.accountId ? data : loadAccount(api, id, trace)) });
        trace.conclusion = result.reply.split('\n')[0];
        return result;
    }
    const simple = (reply, card) => {
        trace.conclusion = reply.split('\n')[0];
        return { reply, card };
    };
    switch (action) {
        case 'balance': {
            const account = data.accounts.find(({ id }) => id === data.accountId);
            trace.facts.push(`Учтённый остаток ${formatMoney(account.booked_balance_minor)}, удержано ${formatMoney(account.held_minor)}, доступно ${formatMoney(account.available_balance_minor)}.`);
            if (intent.focus === 'held') {
                const reply = `По счёту «${account.name}» банк удерживает ${formatMoney(account.held_minor)}.`;
                return simple(reply, { ...financeCards.balance(data), lead: reply });
            }
            return simple(financeAgent.balance(data), financeCards.balance(data));
        }
        case 'free': {
            const position = financeAgent.position(data);
            const funds = financeAgent.freeFunds(position);
            trace.step('Вычел из доступного остатка все обязательные платежи до конца месяца.');
            trace.facts.push(`Доступно ${formatMoney(funds.available_minor)}.`, `Обязательные платежи до ${dateText(funds.period_end)}: ${formatMoney(funds.due_minor)} — ` +
                `${billFacts(position.outflows.filter(({ date }) => date <= funds.period_end)).join('; ') || 'нет'}.`);
            if (funds.expected_minor) trace.assumptions.push(`Ожидаемые поступления ${formatMoney(funds.expected_minor)} сознательно не учитываю: пока деньги не зачислены, на них нельзя рассчитывать.`);
            return simple(financeAgent.free(data), financeCards.free(data));
        }
        case 'forecast': return forecast(data, trace, intent);
        case 'what_if': return whatIf(data, intent.text, trace, plan, intent.timing);
        case 'search': return search(data, message, trace, plan, intent);
        case 'repeat': return repeat(api, data, message, trace, audit);
        case 'recurring': {
            const found = findRecurring(data);
            trace.step('Сгруппировал списания в выписке по контрагенту и месяцу, чтобы найти повторяющиеся.');
            trace.assumptions.push('Платёж, который повторялся в прошлые месяцы, повторится и в следующем на похожую сумму.');
            return simple(recurringText(found), recurringCard(found));
        }
        case 'receivables': {
            const position = financeAgent.position(data);
            trace.receiptIds = [...position.inflows.filter(({ source }) => source === 'receivable'), ...position.overdue_inflows].map(({ id }) => id);
            return simple(financeAgent.receivables(data), financeCards.receivables(data));
        }
        case 'history': return simple(financeAgent.history(data), financeCards.history(data));
        case 'bills': return simple(financeAgent.bills(data), financeCards.bills(data));
        case 'summary': return simple(analyticsAgent.describe(data), summaryCard(data));
        case 'payment': {
            try {
                const draft = paymentAgent.prepare(data, intent);
                const bill = data.bills.find(({ id }) => id === draft.obligation_id);
                trace.step(bill ? `Нашёл счёт к оплате ${bill.document_ref}: ${bill.counterparty_name}, осталось оплатить ${formatMoney(bill.amount_minor - bill.settled_minor)}, срок ${dateText(bill.due_date)}.`
                    : `Нашёл получателя в справочнике контрагентов, сумма из вашего запроса ${formatMoney(draft.amount_minor)}.`);
                if (bill) trace.facts.push(`Счёт ${bill.document_ref}: сумма ${formatMoney(bill.amount_minor)}, оплачено ${formatMoney(bill.settled_minor)}, срок ${dateText(bill.due_date)}.`);
                return preparePayment(api, data, draft, bill ? `Оплата по счёту ${bill.document_ref}` : 'Перевод по запросу пользователя', trace, audit);
            } catch (error) {
                if (!(error instanceof BankError)) throw error;
                trace.reason = error.message;
                trace.conclusion = 'черновик не создан.';
                if (error.need) trace.pending = { kind: 'payment', amountMinor: intent.amountMinor ?? null, target: '', ...error.need };
                return { reply: error.message, card: error.card ?? null };
            }
        }
        default: return { reply: 'Не понял запрос.', card: menu };
    }
}

function auditText(audit) {
    const entries = audit?.list(10) ?? [];
    if (!entries.length) return 'Журнал пока пуст.';
    return ['Последние записи журнала операций:', ...entries.map((entry) =>
        `• ${entry.at.slice(0, 19).replace('T', ' ')} · ${entry.type}${entry.api ? ` · ${entry.api} → ${entry.status}` : ''}` +
        `${entry.amount_minor ? ` · ${formatMoney(entry.amount_minor)} ${entry.counterparty ?? ''}` : ''}${entry.method ? ` · ${entry.method}` : ''}`),
    'Полный журнал в формате JSON: GET /api/audit.'].join('\n');
}

async function answerCommand(api, accountId, message, audit, options, batch) {
    message = plainQuestion(message);
    const { state } = options;
    const text = normalize(message);
    let intent = batch ? batch.intent : options.resumedIntent ?? localIntent(message);
    if (intent?.action === 'why' && /^(?:а\s+)?почему[?.!\s]*$/u.test(text)) return { reply: explain(state.trace) };
    if (intent?.action === 'why') {
        const question = text.replace(/^(?:а\s+)?(?:почему|объясни|обоснуй)[,\s]+/u, '');
        const aboutLast = /^(?:так|столько|так много|так мало|такая сумма|именно|это)(?:[?.!\s]|$)/u.test(question);
        const topic = question !== text && !aboutLast ? readFinanceIntent(question) : null;
        if (!topic) return { reply: state.trace?.brief ?? explain(state.trace) };
        intent = topic;
    }
    if (intent?.action === 'audit') return { reply: auditText(audit) };
    if (intent?.action === 'fault_on' || intent?.action === 'fault_off') {
        if (intent.action === 'fault_off') Object.assign(faults, { read: false, send: false });
        else faults[intent.target] = true;
        audit?.log({ type: 'fault_mode', read: faults.read, send: faults.send });
        return { reply: intent.action === 'fault_off' ? 'Режим сбоя выключен, банковское API снова отвечает.'
            : intent.target === 'send' ? 'Режим сбоя отправки включён: чтение работает, но отправка подтверждённого платежа вернёт ошибку 500. Чтобы выключить, напишите «выключи сбой».'
                : 'Режим сбоя включён: банковское API будет отвечать ошибкой 500. Чтобы выключить, напишите «выключи сбой».' };
    }
    if (state.pending && Date.now() - state.pending.at > pendingLifetime) delete state.pending;
    const pending = batch ? null : state.pending;
    let question = message;
    let joined = null;
    let continued = Boolean(options.resumedIntent);
    if (pending && (!intent || pending.kind === 'read' && pending.slot !== 'filter' && accountScopedActions.has(intent.action))) {
        joined = continuation(pending, message);
        if (joined) {
            intent = joined;
            continued = true;
            question = `${pending.question} → ${message}`;
        }
    }
    if (!batch && !pending && state.previous?.intent.action === 'what_if') {
        const purchase = state.previous.intent;
        if (/^(?:а\s+)?(?:если\s+)?(?:взять|купить|куплю|оплатить|покупать|подождать|дождаться)(?:\s|$)/u.test(text)
            && /поступлен|зачислен|клиент.*оплат/u.test(text)
            && /после|подождать|дождаться/u.test(text) && !/\d/u.test(normalizePurchaseAmounts(text))) {
            intent = { ...purchase, timing: 'next_receipt' };
        } else if (/^(?:а\s+)?(?:оставь|оставим|оставить|сохрани|сохранить)\s/u.test(text)
            && /резерв|подушк|неприкосновенн/u.test(text)) {
            const full = updatePurchaseReserve(purchase.text, text);
            if (full) intent = { ...purchase, text: full };
        } else if (!intent) {
            const full = purchaseFollowUp(purchase.text, text, true);
            if (full) intent = { ...localIntent(full), timing: purchase.timing };
        }
    }
    if (!batch && !joined && !options.resumedIntent && !paymentCommand.test(text) && !['yes', 'no'].includes(intent?.action)) {
        const previous = state.previous;
        if (previous?.clarification === 'delay' && (!intent || /^(?:все поступления|все клиенты)[?.!\s]*$/u.test(text))
            && (/^[a-z][a-z\d-]+(?:[?.!\s]*)$/iu.test(text) || /^все (?:поступления|клиенты)/u.test(text))) {
            intent = { ...previous.intent, delayText: `${previous.intent.delayText} ${text}` };
            continued = true;
        } else {
            const refinement = continueFinance(previous, text);
            if (refinement) {
                intent = refinement;
                continued = true;
            }
        }
    }
    if (!batch && !intent) intent = await modelIntent(message, state.previous, api, accountId, audit, { sensitive: options.sensitive });
    else if (!continued && intent?.weak) {
        const interpreted = await modelIntent(message, state.previous, api, accountId, audit, { requireSpecific: true, sensitive: options.sensitive });
        if (interpreted) {
            intent = interpreted;
        } else {
            intent = unresolvedQualifier(text, intent, false) ?? readClarification('goal');
        }
    }
    if (accountScopedActions.has(intent?.action) && !intent.accountScope && !intent.all && intent.action !== 'all_balances') {
        const accountScope = readAccountScope(text);
        if (accountScope) intent = { ...intent, accountScope };
    }
    intent = unresolvedQualifier(text, intent, continued) ?? intent;
    if (!intent && pending?.kind === 'read') intent = readClarification(pending.slot, pending.base, pending.ask);
    if (!intent && /покаж|провер|посчитай|как(?:ой|ая|ое|ую|ие)|сколько|статус|платеж|счет|дат[ау]|покуп|потрат/u.test(text)) intent = readClarification('goal');
    const trace = createTrace(question, intent, accountId, audit, api);
    if (batch) trace.deferPayments = true;
    if (joined) trace.step(`Понял «${message}» как ответ на мой вопрос к запросу «${pending.question}» и объединил их.`);
    let result;
    try {
        result = batch && (!intent || intent.action === 'unknown')
            ? { reply: `Не распознал действие «${message}».` }
            : await respond(api, accountId, message, intent, trace, audit, options);
    } catch (error) {
        const goal = understood[trace.intent] ?? 'выполнить запрос';
        if (error instanceof ApiFailure) {
            trace.reason = `банковский сервис ${error.api} ответил ошибкой 500 — это сбой на стороне банка, а не в вашем запросе.`;
            trace.gaps.push(`Не получил данные (${error.label}), поэтому не смог ${goal}. По неполученным данным выводов не делаю.`);
            trace.conclusion = 'запрос не выполнен, деньги не списывались, черновик не создавался.';
            result = { reply: [`Банк временно не отвечает: при запросе «${error.label}» сервис вернул ошибку 500.`,
                `Поэтому я не смог ${goal}. Ничего не отправлено и не списано.`,
                'Что можно сделать: повторите запрос через минуту. Черновики и подготовленные платежи не потеряются.'].join('\n') };
        } else if (error instanceof BankError) {
            trace.reason = error.message;
            result = { reply: error.message };
        } else {
            console.error(error);
            trace.reason = 'внутренняя ошибка при обработке запроса.';
            result = { reply: 'Не смог обработать запрос из-за внутренней ошибки. Ничего не отправлено. Попробуйте переформулировать запрос.' };
        }
    }
    // A request the model understood as a payment says how it was read, so the draft's recipient and amount are no surprise.
    if (!batch && intent?.understoodAs) {
        const said = `Понял так: «${intent.understoodAs}».`;
        result = { ...result, reply: `${said}\n${result.reply}`, ...(result.card ? { card: { ...result.card, lead: `${said}\n${result.card.lead ?? result.reply}` } } : {}) };
    }
    const remember = (answer) => {
        state.trace = trace;
        if (!batch && trace.pending) {
            state.pending = { ...trace.pending, question: joined ? pending.question : message, ask: answer.reply, at: Date.now() };
        } else if (intent?.action !== 'yes') delete state.pending;
        if (!batch && answer.order?.status === 'draft') state.draft = answer.order.id;
        const topic = intent && financeTopic(intent);
        if (topic && !trace.reason) {
            const remembered = intent.action === 'search' ? { ...intent, baseMessage: intent.baseMessage ?? message } : intent;
            state.previous = { intent: remembered, message, clarification: answer.clarification, receiptIds: trace.receiptIds, selectedReceipt: trace.selectedReceipt };
            state.topics.set(topic, state.previous);
            if (topic === 'analytics' && trace.category) state.topics.set(`analytics:${trace.category}`, state.previous);
        } else if (intent && !['yes', 'no', 'receipt_reference'].includes(intent.action) && !trace.reason) {
            delete state.previous;
        }
        audit?.log({ type: 'agent_request', account_id: accountId, intent: trace.intent,
            outcome: answer.order ? 'draft_awaiting_confirmation' : trace.reason ? 'clarification_or_refusal' : 'answered',
            order_id: answer.order?.id ?? null, steps: trace.steps.length });
    };
    if (trace.deferred) {
        batch.stage({ ...trace.deferred, trace, result, remember });
        delete trace.deferred;
    } else {
        remember(result);
    }
    return result;
}

async function answerBatch(api, accountId, commands, audit, options) {
    if (commands.length > 8) return { reply: 'Разделите запрос на сообщения до восьми действий в каждом.' };
    const intents = await Promise.all(commands.map((command) => localIntent(plainQuestion(command)) ?? modelIntent(command, null, api, accountId, audit, { sensitive: options.sensitive })));
    const payments = intents.filter((intent) => intent?.action === 'payment');
    const sharedAmount = payments.length > 1 && payments.some(({ target }) => /(?:^|\s)(?:по\s+\d|на\s+общую\s+сумму)/u.test(target));
    const ready = new Map();
    const results = [];
    for (const [index, command] of commands.entries()) {
        const intent = intents[index];
        if (intent?.action === 'yes' || intent?.action === 'no') {
            results.push({ reply: 'Чтобы подтвердить или отменить черновик, откройте карточку нужного платежа.' });
        } else if (sharedAmount && intent?.action === 'payment') {
            results.push({ reply: `«${command}» — укажите сумму каждого платежа отдельно.` });
        } else {
            const result = await answerCommand(api, accountId, command, audit, options, { intent, stage: (item) => ready.set(index, item) });
            results.push(result);
        }
    }

    const seen = new Set();
    function reject(index, item, reason) {
        item.trace.reason = reason;
        item.trace.conclusion = 'черновик не создан.';
        results[index] = { reply: `«${commands[index]}» — ${reason}` };
        item.remember(results[index]);
        ready.delete(index);
    }
    for (const [index, item] of ready) {
        const { draft } = item;
        const key = draft.obligation_id ?? `${draft.counterparty_id}:${draft.amount_minor}`;
        if (seen.has(key)) reject(index, item, 'этот платёж уже есть в запросе.');
        seen.add(key);
    }

    let lead;
    if (ready.size) {
        let response;
        const first = ready.values().next().value;
        try {
            response = first.trace.call('POST', '/payments/batch', 'создание черновиков',
                ({ orders }) => `черновиков: ${orders.length}`, { account_id: accountId, payments: [...ready.values()].map(({ draft }) => draft) });
        } catch (error) {
            if (!(error instanceof ApiFailure || error instanceof BankError)) throw error;
            lead = error instanceof ApiFailure ? 'Банк временно недоступен. Черновики не созданы.' : error.message;
            for (const [index, item] of ready) reject(index, item, 'черновик не создан.');
        }
        if (response) {
            const { orders, total, remaining } = response;
            let position = 0;
            for (const [index, item] of ready) {
                const order = orders[position++];
                item.trace.step(`Черновик ${order.id} создан банковским API в составе группы.`);
                results[index] = item.finish(order, item.result);
                item.remember(results[index]);
            }
            options.state.draft = orders.length === 1 ? orders[0].id : orders.map(({ id }) => id);
            if (orders.length > 1) lead = `Поручения на ${formatMoney(total)}. После их оплаты на счёте останется ${formatMoney(remaining)}.`;
        }
    }
    return { reply: [lead, ...results.map(({ reply }) => reply)].filter(Boolean).join('\n\n'), lead, results };
}

// "Почему?", the audit log and the demo fault switch are about the agent itself, not new work for it.
const serviceActions = new Set(['why', 'audit', 'fault_on', 'fault_off']);

export const orchestratorAgent = {
    // Such messages are free on every plan: explaining an answer is part of the answer.
    isService(message) {
        return splitCommands(normalize(message)).length === 1 && serviceActions.has(localIntent(message)?.action);
    },
    async answer(api, accountId, message, audit, plan = null, { conversationId, decorate } = {}) {
        // Personal data is looked for in the message as typed, before it is split and lower-cased for the rules and the model.
        const options = { plan, decorate, state: conversation(accountId, conversationId), sensitive: personalWords(message) };
        const resume = resumeFinance(options.state.topics, normalize(message));
        if (resume) {
            if (!resume.previous) return { reply: 'В этом чате ещё нет ответа по этой теме. Уточните, что посчитать или показать.' };
            const resumedIntent = resume.followUp ? continueFinance(resume.previous, resume.followUp) : resume.previous.intent;
            if (!resumedIntent) return { reply: 'Нашёл предыдущий вопрос по этой теме. Уточните, что поменять в расчёте.' };
            const resumed = await answerCommand(api, accountId, message, audit, { ...options, resumedIntent });
            saveConversations();
            return resumed;
        }
        const commands = splitCommands(normalize(message));
        if (plan && commands.length > plan.multi_actions) {
            const next = upgradeFor(plan, (entry) => entry.multi_actions >= commands.length);
            const first = upgradeFor(plan, (entry) => entry.multi_actions > 1);
            const reply = plan.multi_actions === 1
                ? `Несколько действий в одном сообщении доступны с тарифа ${first.name} (до ${first.multi_actions})`
                    + `${next && next !== first ? `, а ${actionsText(commands.length)} за раз — с ${next.name}` : ''}. Пока напишите их по одному.`
                : `В сообщении ${actionsText(commands.length)}, а на тарифе ${plan.name} — до ${plan.multi_actions} за раз. `
                    + (next ? `Разделите их или перейдите на ${next.name}: до ${next.multi_actions}.` : 'Разделите их на несколько сообщений.');
            audit?.log({ type: 'plan_limit', account_id: accountId, plan: plan.id, feature: 'multi_actions', actions: commands.length });
            return { reply, card: { lead: reply, choices: next ? [toPlans(next)] : [] } };
        }
        const result = await (commands.length > 1 ? answerBatch(api, accountId, commands, audit, options) : answerCommand(api, accountId, message, audit, options));
        saveConversations();
        return result;
    },
    // A confirmation happens outside the chat, but "почему?" afterwards must cover it too.
    noteConfirmation(order, { method, booked, failure }) {
        const what = `${formatMoney(order.amount_minor)} получателю «${order.counterparty_name}»`;
        const trace = createTrace(`Подтверждение платежа ${what}`, { action: 'confirm' }, order.account_id, null);
        trace.facts.push(`Черновик ${order.id}: ${what}${order.document_ref ? `, документ ${order.document_ref}` : ''}.`);
        const how = method === 'signature' ? 'цифровая подпись привязанного телефона' : 'код из SMS';
        trace.step(`Получил подтверждение: ${how} — проверка пройдена.`);
        if (booked) {
            trace.step(`[API] POST /bank/v1/payments/${order.id}/execute — платёж проведён, операция ${booked.booked_transaction_id}.`);
            trace.conclusion = `платёж ${what} отправлен после вашего подтверждения; факт подтверждения записан в журнал.`;
        } else {
            trace.step(`[API] POST /bank/v1/payments/${order.id}/execute — ошибка, платёж не исполнен.`);
            trace.reason = failure;
            trace.gaps.push('Банк не вернул результат исполнения, поэтому платёж не проведён. Черновик сохранён, деньги не списаны.');
            trace.conclusion = 'платёж не отправлен; можно повторить подтверждение позже с новым кодом.';
        }
        for (const state of conversations.values()) {
            const drafts = [state.draft].flat();
            if (state.accountId !== order.account_id || !drafts.includes(order.id)) continue;
            state.trace = trace;
            delete state.pending;
            if (booked) {
                const remaining = drafts.filter((id) => id !== order.id);
                state.draft = remaining.length > 1 ? remaining : remaining[0];
            }
        }
        saveConversations();
    },
};
