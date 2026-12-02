import { BankError } from './bank.mjs';
import { faults } from './faults.mjs';

// Mock bank API: fixed endpoints under /bank/v1 over the synthetic database, one error format, demo faults.
// The agent reaches bank data only through this API; a real bank would replace the handlers, not the agent.
// One API per client: bank is the scope of one company (openBank().forCompany), as a bank session is.
const codes = { 400: 'VALIDATION_ERROR', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 409: 'CONFLICT', 500: 'INTERNAL_ERROR' };
const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value);

export function createBankApi(bank) {
    const snapshot = (accountId) => bank.snapshot(accountId);
    const list = (items) => ({ items, count: items.length });

    function transactions({ id }, query) {
        const filters = Object.fromEntries(['counterparty_id', 'category', 'exclude_category', 'from', 'to', 'direction', 'status',
            'amount_minor', 'min_amount_minor', 'max_amount_minor', 'document_ref']
            .map((key) => [key, query.get(key) || null]));
        if (filters.from && !isDate(filters.from) || filters.to && !isDate(filters.to)) throw new BankError('Даты from и to задаются как ГГГГ-ММ-ДД.');
        if (filters.direction && !['in', 'out'].includes(filters.direction)) throw new BankError('direction принимает in или out.');
        const amount = filters.amount_minor && Number(filters.amount_minor);
        if (filters.amount_minor && (!Number.isSafeInteger(amount) || amount <= 0)) throw new BankError('amount_minor — положительное целое число копеек.');
        const min = filters.min_amount_minor && Number(filters.min_amount_minor);
        const max = filters.max_amount_minor && Number(filters.max_amount_minor);
        if ([min, max].some((value) => value !== null && !Number.isSafeInteger(value)) || (min !== null && max !== null && min > max)) {
            throw new BankError('Границы суммы задаются целым числом копеек, от меньшей к большей.');
        }
        const counterparties = filters.counterparty_id?.split(',');
        const items = snapshot(id).transactions.filter((entry) => {
            const date = entry.booking_date ?? entry.occurred_at.slice(0, 10);
            const absoluteAmount = Math.abs(entry.amount_minor);
            return (!counterparties || counterparties.includes(entry.counterparty_id))
                && (!filters.category || entry.category === filters.category)
                && (!filters.exclude_category || entry.category !== filters.exclude_category)
                && (!filters.from || date >= filters.from) && (!filters.to || date <= filters.to)
                && (!filters.direction || (filters.direction === 'in' ? entry.amount_minor > 0 : entry.amount_minor < 0))
                && (!filters.status || entry.status === filters.status)
                // The amount matches either way, a payment out or money in.
                && (!amount || absoluteAmount === amount) && (min === null || absoluteAmount >= min) && (max === null || absoluteAmount <= max)
                && (!filters.document_ref || (entry.document_ref ?? '').toUpperCase() === filters.document_ref.toUpperCase());
        });
        return { ...list(items), filters, source: 'bank_transactions' };
    }

    function draftFrom(body) {
        if (!body || typeof body !== 'object') throw new BankError('Ожидается JSON с реквизитами платежа.');
        const { account_id, counterparty_id, amount_minor } = body;
        if (typeof account_id !== 'string') throw new BankError('Не указан счёт списания account_id.');
        if (typeof counterparty_id !== 'string') throw new BankError('Не указан получатель counterparty_id.');
        if (!Number.isSafeInteger(amount_minor) || amount_minor <= 0) throw new BankError('amount_minor должен быть положительным целым числом копеек.');
        const data = snapshot(account_id);
        if (!data.payees.some(({ id }) => id === counterparty_id)) throw new BankError('У получателя нет платёжных реквизитов в справочнике.', 404);
        return { account_id, counterparty_id, amount_minor, obligation_id: body.obligation_id ?? null, document_ref: body.document_ref ?? null };
    }

    const routes = [
        ['GET', /^\/profile$/, () => bank.company],
        ['GET', /^\/accounts$/, () => list(bank.accounts())],
        ['POST', /^\/accounts$/, (_, __, body) => [201, bank.openAccount(body ?? {})]],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/transactions\/(?<transaction>[\w-]+)$/, ({ id, transaction }) => bank.transaction(id, transaction)],
        ['POST', /^\/accounts\/(?<id>[\w-]+)\/obligations$/, ({ id }, _, body) => [201, bank.addBill(id, body ?? {})]],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/balance$/, ({ id }) => {
            const account = bank.account(id);
            return { account_id: id, currency: 'BYN', as_of: bank.company.business_date, booked_minor: account.booked_balance_minor,
                held_minor: account.held_minor, available_minor: account.available_balance_minor };
        }],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/transactions$/, transactions],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/obligations$/, ({ id }) => list(snapshot(id).bills)],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/receivables$/, ({ id }) => list(snapshot(id).receivables)],
        ['GET', /^\/accounts\/(?<id>[\w-]+)\/payments$/, ({ id }) => list(snapshot(id).orders)],
        ['GET', /^\/counterparties$/, () => list(bank.payees())],
        // Resolves an account number to a payee; an unknown number needs the payee's name and is saved for next time.
        ['POST', /^\/counterparties$/, (_, __, body) => bank.payee(body ?? {})],
        // Risk check without side effects: duplicates, first payment to a payee, insufficient funds.
        ['POST', /^\/payments\/check$/, (_, __, body) => bank.inspect(draftFrom(body))],
        ['POST', /^\/payments\/batch$/, (_, __, body) => {
            if (!Array.isArray(body?.payments) || !body.payments.length || body.payments.length > 8) {
                throw new BankError('Передайте от одного до восьми платежей.');
            }
            return [201, bank.draftPayments(body.account_id, body.payments.map(draftFrom))];
        }],
        ['POST', /^\/payments$/, (_, __, body) => [201, bank.draftPayment(draftFrom(body))]],
        ['POST', /^\/payments\/(?<id>[\w-]+)\/cancel$/, ({ id }) => bank.cancel(id)],
        // Execution is never open to callers: only the confirmation route calls it, after an SMS code or a signature.
        ['POST', /^\/payments\/(?<id>[\w-]+)\/execute$/, ({ id }, _, __, internal) => {
            if (!internal) throw new BankError('Платёж исполняется только после подтверждения клиента через /api/orders/{id}/confirm.', 403);
            if (faults.send) throw Object.assign(new BankError('Сервис исполнения платежей временно недоступен.', 500), { code: 'BANK_TEMPORARILY_UNAVAILABLE' });
            return bank.confirm(id);
        }],
    ];

    // Never throws: every outcome is a status and a JSON body, as over HTTP.
    function handle(method, path, query = new URLSearchParams(), body = null, internal = false) {
        try {
            if (faults.read) throw Object.assign(new BankError('Банковский сервис временно недоступен.', 500), { code: 'BANK_TEMPORARILY_UNAVAILABLE' });
            for (const [verb, pattern, handler] of routes) {
                const match = verb === method && path.match(pattern);
                if (!match) continue;
                const result = handler(match.groups ?? {}, query, body, internal);
                return Array.isArray(result) ? { status: result[0], body: result[1] } : { status: 200, body: result };
            }
            return { status: 404, body: { error: { code: 'NOT_FOUND', message: 'Эндпоинт не найден.' } } };
        } catch (error) {
            if (!(error instanceof BankError)) console.error(error);
            const status = error instanceof BankError ? error.status : 500;
            return { status, body: { error: { code: error.code ?? codes[status] ?? 'ERROR', message: status === 500 && !error.code ? 'Внутренняя ошибка банка.' : error.message } } };
        }
    }

    // The in-process client the agent uses; a failed call throws BankError with the API's status and code.
    function request(method, target, body) {
        const url = new URL(target, 'http://bank');
        const { status, body: result } = handle(method, url.pathname, url.searchParams, body, true);
        if (status >= 400) throw Object.assign(new BankError(result.error.message, status), { code: result.error.code });
        return result;
    }

    return {
        handle,
        client: { get: (target) => request('GET', target), post: (target, body) => request('POST', target, body ?? {}) },
    };
}
