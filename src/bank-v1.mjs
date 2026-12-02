import { createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { BankError } from './bank.mjs';
import { normalizeNumber } from './account-numbers.mjs';
import { faults } from './faults.mjs';

// The bank API in the organisers' format (/api/v1: clients, balances, counterparties, PAYDOCBY documents),
// served from the same bank as /bank/v1. The clients, the counterparty directory and the executed documents are the
// organisers' own (data/organizers, with the errors fixed by scripts/import-organizers.mjs); payments made in the app
// join them as new documents of the same client.

const banks = {
    BPSB: { bic: 'BPSBBY2X', name: "ОАО 'СБЕР БАНК' Г.МИНСК" },
    FINP: { bic: 'FINPBY2X', name: "ЗАО 'ФИНПИЛОТ ДЕМО-БАНК' Г.МИНСК" },
    DEMO: { bic: 'DEMOBY2X', name: "ОАО 'ДЕМО-БАНК' Г.МИНСК" },
};
const statuses = {
    draft: { id: 17010, name: 'Черновик', businessDescription: null, iconName: 'InProgress', statusColor: '#8A94A6' },
    accepted: { id: 17020, name: 'Принят банком', businessDescription: null, iconName: 'InProgress', statusColor: '#2B7DE9' },
    executed: { id: 17041, name: 'Исполнен', businessDescription: null, iconName: 'Success', statusColor: '#21A19A' },
    rejected: { id: 17060, name: 'Отклонен', businessDescription: null, iconName: 'Error', statusColor: '#E5484D' },
};
// What a client fills in; the bank adds the dates and the reference.
const editable = ['PAYMENT_TYPE', 'PAYMENT_URGENCY', 'CHARGES_TYPE', 'COMMON_COLUMNS_DOC_DATE', 'COMMON_COLUMNS_DOC_NUMBER',
    'COMMON_COLUMNS_CUSTOMER_ACCOUNT', 'COMMON_COLUMNS_CUSTOMER_CURRENCY_CODE', 'COMMON_COLUMNS_AMOUNT', 'PAYMENT_PURPOSE',
    'COMMON_COLUMNS_CONTRAGENT', 'COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER', 'COMMON_COLUMNS_CONTRAGENT_ACCOUNT',
    'CONTRAGENT_BANK_NAME', 'COMMON_COLUMNS_CONTRAGENT_BANK_BIC', 'COMMON_COLUMNS_CONTRAGENT_BANK_COUNTRY_CODE'];
const required = ['COMMON_COLUMNS_CUSTOMER_ACCOUNT', 'COMMON_COLUMNS_AMOUNT', 'PAYMENT_PURPOSE', 'COMMON_COLUMNS_CONTRAGENT', 'COMMON_COLUMNS_CONTRAGENT_ACCOUNT'];
const reasons = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 409: 'Conflict',
    422: 'Unprocessable Entity', 500: 'Internal Server Error', 502: 'Bad Gateway' };

const amountText = (minor) => (minor / 100).toFixed(2);
const isoDay = (text) => text.split('.').reverse().join('-');

export function createBankV1({ bank, file, confirmations, executeOrder, audit, orderFacts, checkActive = () => {} }) {
    const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
    state.ids ??= {};
    state.counterparties ??= {};
    state.drafts ??= {};
    state.keys ??= {};
    state.next ??= 20095301;
    const save = () => {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, JSON.stringify(state, null, 2));
    };
    const stamp = (iso) => {
        const parts = Object.fromEntries(new Intl.DateTimeFormat('ru-RU', { timeZone: bank.company.time_zone || 'UTC', day: '2-digit', month: '2-digit',
            year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(iso)).map((part) => [part.type, part.value]));
        return { date: `${parts.day}.${parts.month}.${parts.year}`, time: `${parts.day}.${parts.month}.${parts.year} ${parts.hour}:${parts.minute}:${parts.second}` };
    };
    const day = (iso) => iso.slice(0, 10).split('-').reverse().join('.');
    // Ids are given once and kept in the state file, so a document keeps its number across restarts.
    function idFor(key) {
        if (!state.ids[key]) {
            state.ids[key] = state.next++;
            save();
        }
        return state.ids[key];
    }
    const bankOf = (iban) => banks[iban?.slice(4, 8)] ?? banks.DEMO;
    const directory = () => bank.records('counterparty');
    const original = () => new Map(bank.records('document').map((document) => [`txn_doc_${document.id}`, document]));

    // A client of the organisers' list and its bank scope; clients without accounts have no scope.
    function clientOf(id) {
        const profile = bank.records('client').find((entry) => String(entry.id) === String(id));
        if (!profile) return null;
        const scope = profile.accounts.length ? bank.forCompany(`co_${profile.id}`) : null;
        // Accounts opened in the app belong to the client too.
        return { profile: { ...profile, accounts: scope ? scope.accounts().map((account) => account.number) : [] }, scope };
    }
    function accounts(ctx) {
        return ctx.scope ? ctx.scope.accounts() : [];
    }

    function balance(ctx, account) {
        return { accountNumber: account.number, clientId: ctx.profile.id, currency: { code: '933', alphaCode: 'BYN' }, balance: amountText(account.available_balance_minor) };
    }

    // The organisers' directory, then the payees a client added in the app by account number.
    function counterparties(ctx) {
        const list = directory().map(({ counterparty_id: id, name, unp, account, bank: bankName, bic }) => ({ counterparty_id: id, name, unp, account, bank: bankName, bic }));
        for (const entry of ctx.scope?.counterparties() ?? []) {
            if (!entry.id.startsWith('cp_user_')) continue;
            if (!state.counterparties[entry.id]) {
                state.counterparties[entry.id] = `CP-${String(101 + Object.keys(state.counterparties).length).padStart(3, '0')}`;
                save();
            }
            list.push({ counterparty_id: state.counterparties[entry.id], name: entry.name, unp: null, account: entry.account_number,
                bank: bankOf(entry.account_number).name, bic: bankOf(entry.account_number).bic });
        }
        return list;
    }

    // Every outgoing payment of the client as a PAYDOCBY document: the organisers' documents as they are,
    // payment orders made in the app and drafts started through this API.
    function sources(ctx) {
        const list = [];
        const own = new Map(accounts(ctx).map((account) => [account.id, account]));
        const payees = new Map((ctx.scope?.counterparties() ?? []).map((entry) => [entry.id, entry]));
        const imported = original();
        for (const account of own.values()) {
            const data = ctx.scope.snapshot(account.id);
            const ordered = new Set(data.orders.map((order) => order.booked_transaction_id).filter(Boolean));
            const booked = new Map(data.transactions.map((entry) => [entry.id, entry]));
            for (const order of data.orders) {
                list.push({ key: `order:${order.id}`, account, order, entry: booked.get(order.booked_transaction_id) ?? null,
                    payee: payees.get(order.counterparty_id) ?? null, target: own.get(order.counterparty_id?.replace(/^cp_own_/, '')) ?? null,
                    at: order.created_at });
            }
            for (const entry of data.transactions) {
                if (imported.has(entry.id)) {
                    list.push({ key: `doc:${entry.id}`, id: imported.get(entry.id).id, imported: imported.get(entry.id), at: entry.occurred_at });
                    continue;
                }
                if (entry.amount_minor >= 0 || !entry.counterparty_id || ordered.has(entry.id) || entry.status === 'cancelled'
                    || entry.counterparty_id.startsWith('cp_own_')) continue;
                list.push({ key: `tx:${entry.id}`, account, entry, payee: payees.get(entry.counterparty_id) ?? null, at: entry.occurred_at });
            }
        }
        // New documents get numbers after the organisers' ones, oldest first, the first time they are seen.
        for (const source of [...list].sort((x, y) => x.at.localeCompare(y.at) || x.key.localeCompare(y.key))) source.id ??= idFor(source.key);
        for (const [id, draft] of Object.entries(state.drafts)) {
            if (!draft.order_id && String(draft.clientId) === String(ctx.profile.id)) list.push({ key: `v1:${id}`, id: Number(id), draft, at: draft.created_at });
        }
        return list;
    }

    // The creator id the client's own documents carry.
    function creatorOf(ctx) {
        return bank.records('document').find((document) => document.clientId === ctx.profile.id)?.customerCreatorId ?? 30700000 + (ctx.profile.id % 1000);
    }

    function documentOf(ctx, source) {
        if (source.imported) {
            const { clientId: _owner, ...document } = source.imported;
            return document;
        }
        const { order, entry, account, payee, target } = source;
        const draft = state.drafts[source.id];
        const listed = new Map(directory().map((item) => [item.account, item]));
        let status;
        const attributes = {
            PAYMENT_TYPE: '1', PAYMENT_URGENCY: '21', CHARGES_TYPE: '1', COMMON_COLUMNS_CUSTOMER_UNP: ctx.profile.unp,
            COMMON_COLUMNS_CUSTOMER_CURRENCY_CODE: '933', COMMON_COLUMNS_CONTRAGENT_BANK_COUNTRY_CODE: '112',
        };
        if (source.draft) {
            status = statuses.draft;
            Object.assign(attributes, { COMMON_COLUMNS_DOC_DATE: day(source.draft.created_at) });
        } else {
            const number = target ? target.number : payee?.account_number;
            const counterpart = target
                ? { name: ctx.profile.name, unp: ctx.profile.unp, number }
                : { name: payee?.name ?? entry?.counterparty_name ?? order?.counterparty_name, unp: listed.get(number)?.unp ?? null, number };
            const amount = order ? order.amount_minor : -entry.amount_minor;
            const created = stamp(order ? order.created_at : entry.occurred_at);
            Object.assign(attributes, {
                COMMON_COLUMNS_DOC_DATE: entry?.booking_date ? day(entry.booking_date) : created.date,
                COMMON_COLUMNS_DOC_NUMBER: (order ?? entry).document_ref ?? String(source.id).slice(-7),
                COMMON_COLUMNS_CUSTOMER_ACCOUNT: account.number,
                COMMON_COLUMNS_AMOUNT: amountText(amount),
                PAYMENT_PURPOSE: target ? 'Перевод собственных средств между счетами'
                    : order ? (order.document_ref ? `Оплата по счёту ${order.document_ref}` : 'Оплата по договору') : entry.description,
                COMMON_COLUMNS_CONTRAGENT: counterpart.name,
                COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER: counterpart.unp,
                COMMON_COLUMNS_CONTRAGENT_ACCOUNT: counterpart.number,
                CONTRAGENT_BANK_NAME: bankOf(counterpart.number).name,
                COMMON_COLUMNS_CONTRAGENT_BANK_BIC: bankOf(counterpart.number).bic,
            });
            const stage = order?.status ?? (entry.status === 'pending' ? 'submitted' : 'booked');
            status = { draft: statuses.draft, scheduled: statuses.accepted, submitted: statuses.accepted, booked: statuses.executed,
                failed: { ...statuses.rejected, businessDescription: `Отклонён банком${order?.failure_code ? `: ${order.failure_code}` : ''}` },
                cancelled: { ...statuses.rejected, businessDescription: 'Отозван клиентом до отправки в банк' } }[stage] ?? statuses.accepted;
            if (stage !== 'draft' && stage !== 'cancelled') attributes.COMMON_COLUMNS_DATE_RECEIVED = stamp(entry?.occurred_at ?? order.created_at).time;
            if (stage === 'booked') {
                attributes.COMMON_COLUMNS_DATE_EXECUTION = stamp(entry?.booked_at ?? entry?.occurred_at ?? order.created_at).time;
                attributes.COMMON_COLUMNS_DOC_REFERENCE = `IFT${String(source.id).padStart(13, '0')}`;
            }
        }
        // What the client typed through PATCH wins over what the bank derived.
        for (const [name, value] of Object.entries(draft?.attributes ?? {})) {
            if (value === null || value === '') delete attributes[name];
            else attributes[name] = value;
        }
        return {
            id: source.id,
            attributes: Object.entries(attributes).filter(([, value]) => value != null).map(([enumName, value]) => ({ enumName, value: String(value) })),
            docType: 'PAYDOCBY',
            status,
            customerCreatorId: draft?.customerCreatorId ?? creatorOf(ctx),
            postClientCreatorId: ctx.profile.id,
            serviceType: draft?.serviceType ?? (order ? 'MOBILE_CLIENT' : 'INTERNET_CLIENT'),
            isFavorite: draft?.isFavorite ?? false,
        };
    }

    function documents(ctx) {
        return sources(ctx).map((source) => ({ source, document: documentOf(ctx, source) }));
    }
    const attribute = (document, name) => document.attributes.find((entry) => entry.enumName === name)?.value ?? null;

    // A draft started here becomes a payment order of the demo bank once it has an account, payee, amount and purpose:
    // from then on the app shows it for confirmation like any other draft.
    function materialize(ctx, id) {
        const draft = state.drafts[id];
        const values = draft.attributes;
        if (required.some((name) => !values[name])) return;
        const account = accounts(ctx).find((entry) => entry.number === normalizeNumber(values.COMMON_COLUMNS_CUSTOMER_ACCOUNT));
        if (!account) throw new BankError('COMMON_COLUMNS_CUSTOMER_ACCOUNT: счёт не принадлежит клиенту.', 400);
        if (!/^\d{1,13}(?:\.\d{1,2})?$/.test(values.COMMON_COLUMNS_AMOUNT) || Number(values.COMMON_COLUMNS_AMOUNT) <= 0) {
            throw new BankError('COMMON_COLUMNS_AMOUNT: положительная сумма с точкой и не более чем двумя знаками после неё.', 400);
        }
        const payee = ctx.scope.payee({ account_number: values.COMMON_COLUMNS_CONTRAGENT_ACCOUNT, name: values.COMMON_COLUMNS_CONTRAGENT });
        const amount = Math.round(Number(values.COMMON_COLUMNS_AMOUNT) * 100);
        const current = draft.order_id ? bank.snapshot(account.id).orders.find((order) => order.id === draft.order_id) : null;
        if (current?.status === 'draft' && current.account_id === account.id && current.counterparty_id === payee.id
            && current.amount_minor === amount && current.document_ref === (values.COMMON_COLUMNS_DOC_NUMBER ?? null)) return;
        if (current?.status === 'draft') bank.cancel(current.id);
        const order = bank.draftPayment({ account_id: account.id, counterparty_id: payee.id, amount_minor: amount, obligation_id: null,
            document_ref: values.COMMON_COLUMNS_DOC_NUMBER ?? null });
        draft.order_id = order.id;
        state.ids[`order:${order.id}`] = Number(id);
        save();
        audit.log({ type: 'draft_created', channel: 'api_v1', document_id: Number(id), ...orderFacts(order), warnings: order.warnings });
    }

    // ---- HTTP ----

    const now = () => new Date().toISOString();
    const fail = (status, message, path) => ({ status, body: { timestamp: now(), status, error: reasons[status], message, path } });

    // Bank errors (an unknown payee account, insufficient funds, a plan limit) come back in the specification's error format.
    async function handle(method, pathname, query, headers, body) {
        try {
            return await route(method, pathname, query, headers, body);
        } catch (error) {
            if (!(error instanceof BankError)) throw error;
            return fail(reasons[error.status] ? error.status : 400, error.message, pathname);
        }
    }

    async function route(method, pathname, query, headers, body) {
        // One bearer token for API clients: FINPILOT_API_TOKEN, else the public server's access token (it guards the same header), else 'demo'.
        const expected = createHash('sha256').update(`Bearer ${process.env.FINPILOT_API_TOKEN?.trim() || process.env.FINPILOT_ACCESS_TOKEN?.trim() || 'demo'}`).digest();
        if (!timingSafeEqual(expected, createHash('sha256').update(String(headers.authorization ?? '')).digest())) {
            return fail(401, 'Отсутствует или невалиден токен авторизации.', pathname);
        }
        if (!headers['x-request-id']) return fail(400, 'Отсутствует обязательный заголовок X-Request-ID.', pathname);
        const requestId = headers['x-request-id'];

        const balanceMatch = /^\/api\/v1\/accounts\/([^/]+)\/balance$/.exec(pathname);
        if (balanceMatch && method === 'GET') {
            const error = (status, code, message) => ({ status, body: { timestamp: now(), requestId, error: { code, message } } });
            if (faults.read) return error(502, 'CORE_UNAVAILABLE', 'АБС недоступна. Повторите запрос позже.');
            const number = decodeURIComponent(balanceMatch[1]);
            if (!normalizeNumber(number)) return error(400, 'INVALID_IBAN', `Номер счёта ${number} не соответствует формату IBAN или неверна контрольная сумма.`);
            const owner = bank.records('client').map((entry) => clientOf(entry.id)).find((entry) => accounts(entry).some((item) => item.number === number));
            if (!owner) return error(404, 'ACCOUNT_NOT_FOUND', `Счет ${number} не найден`);
            return { status: 200, body: balance(owner, accounts(owner).find((item) => item.number === number)) };
        }

        const clientMatch = /^\/api\/v1\/clients\/([^/]+)(\/counterparties|\/documents(?:\/([^/]+)(\/sign)?)?)?$/.exec(pathname);
        if (!clientMatch) return fail(404, 'Метод не найден.', pathname);
        if (!/^\d+$/.test(clientMatch[1])) return fail(400, 'Идентификатор клиента должен быть числом.', pathname);
        const ctx = clientOf(clientMatch[1]);
        if (!ctx) return fail(404, `Клиент с id=${clientMatch[1]} не найден`, pathname);
        const clientId = ctx.profile.id;
        if (faults.read) return fail(500, 'Внутренняя ошибка сервиса: АБС не ответила.', pathname);
        const [, , part, documentId, sign] = clientMatch;

        if (!part && method === 'GET') return { status: 200, body: ctx.profile };

        if (part === '/counterparties' && method === 'GET') {
            const byUnp = query.get('unp');
            const byName = query.get('name')?.toLowerCase();
            return { status: 200, body: counterparties(ctx).filter((entry) => (!byUnp || entry.unp === byUnp)
                && (!byName || entry.name.toLowerCase().includes(byName))) };
        }

        if (part === '/documents' && method === 'GET') {
            const from = query.get('dateFrom');
            const to = query.get('dateTo');
            const limit = query.has('limit') ? Number(query.get('limit')) : 20;
            const offset = query.has('offset') ? Number(query.get('offset')) : 0;
            if ([from, to].some((date) => date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || !Number.isInteger(limit) || limit < 1 || limit > 100
                || !Number.isInteger(offset) || offset < 0 || (query.has('statusId') && !/^\d+$/.test(query.get('statusId')))) {
                return fail(400, 'Невалидные параметры фильтрации: даты YYYY-MM-DD, limit 1–100, offset от 0.', pathname);
            }
            const list = documents(ctx).map(({ document }) => document).filter((document) => {
                const date = isoDay(attribute(document, 'COMMON_COLUMNS_DOC_DATE') ?? '');
                return (!query.has('docType') || document.docType === query.get('docType'))
                    && (!query.has('statusId') || document.status.id === Number(query.get('statusId')))
                    && (!query.has('isFavorite') || String(document.isFavorite) === query.get('isFavorite'))
                    && (!from || date >= from) && (!to || date <= to);
            }).sort((a, b) => isoDay(attribute(b, 'COMMON_COLUMNS_DOC_DATE') ?? '').localeCompare(isoDay(attribute(a, 'COMMON_COLUMNS_DOC_DATE') ?? '')) || b.id - a.id);
            return { status: 200, body: list.slice(offset, offset + limit) };
        }

        if (part === '/documents' && method === 'POST') {
            const key = headers['x-idempotency-key'];
            if (!key) return fail(400, 'Отсутствует обязательный заголовок X-Idempotency-Key.', pathname);
            if (body?.docType !== 'PAYDOCBY' || !['MOBILE_CLIENT', 'INTERNET_CLIENT'].includes(body?.serviceType) || !Number.isInteger(body?.customerCreatorId)) {
                return fail(400, 'Ожидаются docType PAYDOCBY, serviceType MOBILE_CLIENT или INTERNET_CLIENT и целый customerCreatorId.', pathname);
            }
            if (!ctx.scope) return fail(409, 'У клиента нет счетов: создать платёжное поручение не с чего.', pathname);
            checkActive();
            const fingerprint = JSON.stringify([body.docType, body.serviceType, body.customerCreatorId]);
            const known = state.keys[key];
            if (known && known.fingerprint !== fingerprint) return fail(409, 'Повторный запрос с тем же X-Idempotency-Key, но другими параметрами.', pathname);
            let id = known?.id;
            if (!id) {
                id = state.next++;
                state.drafts[id] = { clientId, created_at: now(), serviceType: body.serviceType, customerCreatorId: body.customerCreatorId, isFavorite: false, attributes: {} };
                state.keys[key] = { fingerprint, id };
                save();
                audit.log({ type: 'document_created', channel: 'api_v1', document_id: id });
            }
            return { status: 201, headers: { Location: `/api/v1/clients/${clientId}/documents/${id}` }, body: { id } };
        }

        const found = documentId && documents(ctx).find(({ document }) => String(document.id) === documentId);
        if (documentId && !found) return fail(404, `Документ ${documentId} не найден.`, pathname);

        if (documentId && !sign && method === 'PATCH') {
            if (!Array.isArray(body?.attributes) || body.attributes.some((entry) => !editable.includes(entry?.enumName)
                || !(entry.value === null || typeof entry.value === 'string'))) {
                return fail(400, `attributes: массив { enumName, value }, enumName из списка: ${editable.join(', ')}.`, pathname);
            }
            if (found.document.status.id !== statuses.draft.id) return fail(409, 'Изменять можно только черновик.', pathname);
            const draft = state.drafts[found.document.id];
            if (!draft) return fail(409, 'Этот черновик создан в приложении ФинПилот: измените его там.', pathname);
            checkActive();
            for (const { enumName, value } of body.attributes) draft.attributes[enumName] = value;
            if (typeof body.isFavorite === 'boolean') draft.isFavorite = body.isFavorite;
            save();
            materialize(ctx, found.document.id);
            return { status: 200, body: documents(ctx).find(({ document }) => document.id === found.document.id).document };
        }

        if (documentId && sign && method === 'POST') {
            const key = headers['x-idempotency-key'];
            if (!key) return fail(400, 'Отсутствует обязательный заголовок X-Idempotency-Key.', pathname);
            if (!Number.isInteger(body?.signerId) || !['GOS_ECP', 'MOBILE_ECP', 'OTP_SMS'].includes(body?.signType) || typeof body?.signature !== 'string') {
                return fail(400, 'Ожидаются целый signerId, signType GOS_ECP, MOBILE_ECP или OTP_SMS и строка signature.', pathname);
            }
            // A repeated request with the same key returns the signed document instead of paying twice.
            if (state.keys[`sign:${key}`]) {
                if (state.keys[`sign:${key}`].id !== found.document.id) return fail(409, 'X-Idempotency-Key уже использован для другого документа.', pathname);
                return { status: 200, body: found.document };
            }
            const order = found.source.order;
            if (found.document.status.id !== statuses.draft.id || !order) {
                return fail(409, found.document.status.id === statuses.draft.id ? 'Черновик заполнен не полностью: нужны счёт, сумма, получатель и назначение.'
                    : `Документ в статусе «${found.document.status.name}» подписать нельзя.`, pathname);
            }
            checkActive();
            if (body.signType !== 'OTP_SMS') {
                return fail(422, 'Проверка сертификатов ГосСУОК в демо-версии недоступна. Подпишите документ одноразовым кодом: signType OTP_SMS.', pathname);
            }
            // The one-time code is requested in the app ("Получить код по SMS"), the same code that confirms the payment there.
            const code = /^\d{6}$/.test(body.signature) ? body.signature : Buffer.from(body.signature, 'base64').toString('utf8').trim();
            try {
                confirmations.check(order, { method: 'sms', code });
            } catch (error) {
                audit.log({ type: 'confirmation_rejected', channel: 'api_v1', method: 'sms', ...orderFacts(order), reason: error.message, result: 'not_sent' });
                return fail(422, `Код подтверждения не принят: ${error.message}`, pathname);
            }
            audit.log({ type: 'payment_confirmed', actor: 'user', method: 'sms', channel: 'api_v1', ...orderFacts(order) });
            executeOrder(order, 'sms');
            state.keys[`sign:${key}`] = { id: found.document.id };
            save();
            return { status: 200, body: documents(ctx).find(({ document }) => document.id === found.document.id).document };
        }

        return fail(404, 'Метод не найден.', pathname);
    }

    return {
        handle,
    };
}
