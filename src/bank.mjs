import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, constants } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { makeNumber, normalizeNumber, otherBank, ownBank } from './account-numbers.mjs';
import { addDemoData } from './demo-data.mjs';
import { formatMoney } from '../public/money.js';
import { migrateBank } from './migrate-bank.mjs';
import { createPushStore } from './push-reminders.mjs';

export class BankError extends Error {
    constructor(message, status = 400) {
        super(message);
        this.status = status;
    }
}

// The bank starts from the organisers' clients (data/organizers.sqlite, built by scripts/import-organizers.mjs).
// FINPILOT_FIXTURE points to another source database: the chat tests keep the original demo company of banking-fixtures.
export function openBank() {
    const fixture = process.env.FINPILOT_FIXTURE ? resolve(process.env.FINPILOT_FIXTURE)
        : fileURLToPath(new URL('../data/organizers.sqlite', import.meta.url));
    const filename = process.env.FINPILOT_DB
        ? resolve(process.env.FINPILOT_DB)
        : fileURLToPath(new URL('../.local/banking.sqlite', import.meta.url));
    if (!existsSync(filename)) {
        mkdirSync(dirname(filename), { recursive: true });
        copyFileSync(fixture, filename, constants.COPYFILE_EXCL);
    }
    const db = new DatabaseSync(filename);
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    migrateBank(db);

    // The pitch extras belong to the old demo company only; the organisers' data gets its own, see the import script.
    const furniture = db.prepare('SELECT * FROM companies WHERE id = ?').get('co_furniture');
    if (furniture) addDemoData(db, furniture);
    // Every account and counterparty gets a number once; rows added later get theirs when they are created.
    for (const { id } of db.prepare('SELECT id FROM accounts WHERE number IS NULL').all()) {
        db.prepare('UPDATE accounts SET number = ? WHERE id = ?').run(makeNumber(ownBank, id), id);
    }
    for (const { id } of db.prepare("SELECT id FROM counterparties WHERE account_number IS NULL AND kind <> 'own'").all()) {
        db.prepare('UPDATE counterparties SET account_number = ? WHERE id = ?').run(makeNumber(otherBank, id), id);
    }
    // The demo clock never goes back past the snapshot's own date.
    const fixtureDb = new DatabaseSync(fixture, { readOnly: true });
    const startDate = fixtureDb.prepare('SELECT MIN(business_date) AS date FROM companies').get().date;
    fixtureDb.close();
    const accounts = db.prepare(`SELECT a.id, a.name, a.number, a.opening_date, b.* FROM accounts a
        JOIN account_balances b ON b.account_id = a.id WHERE a.company_id = ? ORDER BY a.opening_date, a.id`);
    const lookupAccount = db.prepare(`SELECT * FROM account_balances WHERE company_id = ? AND account_id = ?`);
    const transactions = db.prepare(`SELECT t.*, p.name AS counterparty_name FROM bank_transactions t
        LEFT JOIN counterparties p ON p.id = t.counterparty_id
        WHERE t.company_id = ? AND t.account_id = ? ORDER BY COALESCE(t.booked_at, t.occurred_at) DESC, t.id DESC`);
    const bills = db.prepare(`SELECT o.*, p.name AS counterparty_name FROM obligations o
        JOIN counterparties p ON p.id = o.counterparty_id WHERE o.company_id = ? AND o.account_id = ?
        ORDER BY o.due_date, o.id`);
    const receivables = db.prepare(`SELECT r.*, p.name AS counterparty_name FROM receivables r
        JOIN counterparties p ON p.id = r.counterparty_id WHERE r.company_id = ? AND r.account_id = ?
        AND r.status IN ('expected', 'overdue') ORDER BY r.expected_date, r.id`);
    const reminderEvents = db.prepare(`
        SELECT o.id AS event_id, 'due' AS type, o.account_id, o.document_ref, o.due_date AS date,
               o.amount_minor - o.settled_minor AS amount_minor, o.status, p.name AS counterparty_name
        FROM obligations o JOIN counterparties p ON p.id = o.counterparty_id
        WHERE o.company_id = ? AND o.status IN ('open', 'partially_paid')
        UNION ALL
        SELECT r.id, 'expected' AS type, r.account_id, r.document_ref, r.expected_date AS date,
               r.amount_minor, r.status, p.name AS counterparty_name
        FROM receivables r JOIN counterparties p ON p.id = r.counterparty_id
        WHERE r.company_id = ? AND r.status IN ('expected', 'overdue')
        ORDER BY date, event_id`);
    const payees = db.prepare(`SELECT id, name, kind, account_number FROM counterparties
        WHERE company_id = ? AND bank_details_ref IS NOT NULL ORDER BY name`);
    const orders = db.prepare(`SELECT o.*, p.name AS counterparty_name FROM payment_orders o
        JOIN counterparties p ON p.id = o.counterparty_id
        WHERE o.company_id = ? AND o.account_id = ? ORDER BY o.created_at DESC, o.id DESC`);
    const exactMatch = db.prepare(`SELECT id FROM bank_transactions WHERE account_id = ? AND counterparty_id = ?
        AND document_ref = ? AND amount_minor < 0 AND status = 'booked' LIMIT 1`);
    const amountMatch = db.prepare(`SELECT id FROM bank_transactions WHERE account_id = ? AND counterparty_id = ?
        AND amount_minor = ? AND status = 'booked' LIMIT 1`);
    const knownPayee = db.prepare(`SELECT id FROM bank_transactions WHERE account_id = ? AND counterparty_id = ?
        AND amount_minor < 0 AND status = 'booked' LIMIT 1`);
    const billById = db.prepare(`SELECT * FROM obligations WHERE company_id = ? AND account_id = ? AND id = ?`);
    const orderById = db.prepare(`SELECT o.*, p.name AS counterparty_name, p.kind AS counterparty_kind, p.bank_details_ref
        FROM payment_orders o JOIN counterparties p ON p.id = o.counterparty_id WHERE o.company_id = ? AND o.id = ?`);
    const accountRow = db.prepare('SELECT * FROM accounts WHERE company_id = ? AND id = ?');
    const accountByNumber = db.prepare('SELECT * FROM accounts WHERE company_id = ? AND number = ?');
    const payeeByNumber = db.prepare('SELECT * FROM counterparties WHERE company_id = ? AND account_number = ?');
    const transactionById = db.prepare(`SELECT t.*, p.name AS counterparty_name, p.kind AS counterparty_kind,
        p.account_number AS counterparty_number FROM bank_transactions t LEFT JOIN counterparties p ON p.id = t.counterparty_id
        WHERE t.company_id = ? AND t.account_id = ? AND t.id = ?`);
    const orderByTransaction = db.prepare(`SELECT * FROM payment_orders WHERE company_id = ?
        AND (booked_transaction_id = ? OR 'demo_' || id || '_in' = ?) LIMIT 1`);
    const receiptByTransaction = db.prepare('SELECT * FROM receivables WHERE company_id = ? AND booked_transaction_id = ?');
    const draftByBill = db.prepare(`SELECT id FROM payment_orders WHERE company_id = ? AND account_id = ?
        AND obligation_id = ? AND status = 'draft' AND amount_minor = ? LIMIT 1`);
    const dueReceipts = db.prepare(`SELECT r.*, p.name AS counterparty_name FROM receivables r
        JOIN counterparties p ON p.id = r.counterparty_id
        WHERE r.company_id = ? AND r.status = 'expected' AND r.expected_date <= ? ORDER BY r.expected_date, r.id`);

    const companyRows = db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM accounts a WHERE a.company_id = c.id) AS account_count,
        (SELECT a.id FROM accounts a WHERE a.company_id = c.id ORDER BY a.opening_date, a.id LIMIT 1) AS first_account
        FROM companies c ORDER BY c.id`);
    const accountCompany = db.prepare('SELECT company_id FROM accounts WHERE id = ?');
    const orderCompany = db.prepare('SELECT company_id FROM payment_orders WHERE id = ?');
    // One scope per company, kept for the life of the process: its company row carries the business date.
    const scopes = new Map();
    function forCompany(id) {
        if (!scopes.has(id)) {
            const row = db.prepare('SELECT * FROM companies WHERE id = ?').get(id);
            if (!row) throw new BankError('Клиент не найден.', 404);
            scopes.set(id, scoped(row));
        }
        return scopes.get(id);
    }
    function forAccount(accountId) {
        const row = accountCompany.get(String(accountId ?? ''));
        if (!row) throw new BankError('Счёт не найден.', 404);
        return forCompany(row.company_id);
    }
    function forOrder(orderId) {
        const row = orderCompany.get(String(orderId ?? ''));
        if (!row) throw new BankError('Платёжное поручение не найдено.', 404);
        return forCompany(row.company_id);
    }
    // Clients the app can work with: those with at least one account.
    const clients = () => companyRows.all().filter((row) => row.account_count > 0);

    // The demo clock is shared: every client lives on the same business date.
    function setBusinessDate(date) {
        if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
            throw new BankError('Некорректная дата.');
        }
        if (date < startDate) throw new BankError(`Раньше ${startDate.split('-').reverse().join('.')} дату демо не перевести: с этого дня начинаются данные.`);
        db.prepare('UPDATE companies SET business_date = ?').run(date);
        const receipts = [];
        for (const { id } of companyRows.all()) {
            const scope = forCompany(id);
            scope.company.business_date = date;
            receipts.push(...scope.settleReceipts());
        }
        return { date, receipts };
    }

    const root = {
        forCompany, forAccount, clients,
        // The default client: the first one with accounts. Its row carries the shared business date and time zone.
        get company() { return forCompany(clients()[0].id).company; },
        push: createPushStore(db),
        account: (id) => forAccount(id).account(id),
        snapshot: (accountId) => forAccount(accountId).snapshot(accountId),
        inspect: (draft) => forAccount(draft.account_id).inspect(draft),
        draftPayment: (draft) => forAccount(draft.account_id).draftPayment(draft),
        draftPayments: (accountId, drafts) => forAccount(accountId).draftPayments(accountId, drafts),
        confirm: (id) => forOrder(id).confirm(id),
        cancel: (id) => forOrder(id).cancel(id),
        addBill: (accountId, body) => forAccount(accountId).addBill(accountId, body),
        transaction: (accountId, id) => forAccount(accountId).transaction(accountId, id),
        reminderEvents: () => clients().flatMap(({ id }) => forCompany(id).reminderEvents()),
        // The most accounts any client has, for the plan's account limit.
        accountCount: () => Math.max(0, ...clients().map((row) => row.account_count)),
        // The organisers' records as imported (client profiles, the counterparty directory, PAYDOCBY documents), for /api/v1.
        records(kind) {
            if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'organizer_records'").get()) return [];
            return db.prepare('SELECT value FROM organizer_records WHERE kind = ? ORDER BY key').all(kind).map(({ value }) => JSON.parse(value));
        },
        setBusinessDate,
    };
    return root;

    function scoped(company) {
        // Expected client payments arrive in full on their date, as the demo assumes; each becomes a statement entry.
        function settleReceipts() {
            const arrived = dueReceipts.all(company.id, company.business_date);
            if (!arrived.length) return [];
            db.exec('BEGIN IMMEDIATE');
            try {
                for (const receipt of arrived) {
                    const transactionId = `txn_${randomUUID()}`;
                    db.prepare(`INSERT INTO bank_transactions
                      (id, company_id, account_id, counterparty_id, bank_reference, occurred_at, booked_at, booking_date,
                       amount_minor, status, category, description, document_ref)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', 'sales', ?, ?)`).run(transactionId, company.id, receipt.account_id,
                        receipt.counterparty_id, `demo_receipt_${receipt.id}`, `${receipt.expected_date}T09:00:00Z`, `${receipt.expected_date}T09:05:00Z`,
                        receipt.expected_date, receipt.amount_minor, `Оплата по ${receipt.document_ref}`, receipt.document_ref);
                    db.prepare("UPDATE receivables SET status = 'received', booked_transaction_id = ? WHERE id = ?").run(transactionId, receipt.id);
                }
                db.exec('COMMIT');
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
            return arrived;
        }

        // A transfer between the company's own accounts goes to a payee that stands for the other account.
        function ownPayee(accountId) {
            const target = accountRow.get(company.id, accountId);
            if (!target) throw new BankError('Счёт не найден.', 404);
            const id = `cp_own_${accountId}`;
            db.prepare(`INSERT OR IGNORE INTO counterparties (id, company_id, name, kind, bank_details_ref, account_number)
                VALUES (?, ?, ?, 'own', ?, ?)`).run(id, company.id, `Свой счёт «${target.name}»`, `own:${accountId}`, target.number);
            return id;
        }

        function ownTarget(counterpartyId) {
            return counterpartyId.startsWith('cp_own_') ? counterpartyId.slice('cp_own_'.length) : null;
        }

        function account(id) {
            const result = lookupAccount.get(company.id, id);
            if (!result) throw new BankError('Счёт не найден.', 404);
            return result;
        }

        function inspect(draft) {
            const balance = account(draft.account_id).available_balance_minor;
            const warnings = [];
            if (draft.obligation_id) {
                const bill = billById.get(company.id, draft.account_id, draft.obligation_id);
                if (!bill || !['open', 'partially_paid'].includes(bill.status)) {
                    return { blocked: true, warnings: ['Этот счёт уже оплачен или отменён.'] };
                }
                if (draft.amount_minor > bill.amount_minor - bill.settled_minor) {
                    return { blocked: true, warnings: ['Сумма превышает неоплаченную часть счёта.'] };
                }
            } else if (draft.document_ref && exactMatch.get(draft.account_id, draft.counterparty_id, draft.document_ref)) {
                return { blocked: true, warnings: ['В выписке уже есть списание по этому документу.'] };
            }
            if (draft.amount_minor > balance) return { blocked: true, warnings: ['Недостаточно доступных средств.'] };
            if (ownTarget(draft.counterparty_id) === draft.account_id) return { blocked: true, warnings: ['Нельзя перевести деньги на тот же счёт.'] };
            if (ownTarget(draft.counterparty_id)) return { blocked: false, warnings };
            if (!knownPayee.get(draft.account_id, draft.counterparty_id)) warnings.push('Первый платёж этому получателю с выбранного счёта.');
            if (amountMatch.get(draft.account_id, draft.counterparty_id, -draft.amount_minor)) {
                warnings.push('В выписке есть платёж этому получателю на ту же сумму. Проверьте назначение.');
            }
            return { blocked: false, warnings };
        }

        function decorate(order) {
            return order.status === 'draft' ? { ...order, ...inspect(order) } : order;
        }

        function draftPayment(draft) {
            if (!Number.isSafeInteger(draft.amount_minor) || draft.amount_minor <= 0) {
                throw new BankError('Укажите положительную сумму платежа.');
            }
            const risk = inspect(draft);
            if (risk.blocked) throw new BankError(risk.warnings[0], 409);
            const existing = draft.obligation_id && draftByBill.get(company.id, draft.account_id, draft.obligation_id, draft.amount_minor);
            if (existing) return decorate(orderById.get(company.id, existing.id));
            const id = `order_${randomUUID()}`;
            db.prepare(`INSERT INTO payment_orders
              (id, company_id, account_id, counterparty_id, obligation_id, document_ref, amount_minor, created_at, status, idempotency_key)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?)`).run(id, company.id, draft.account_id, draft.counterparty_id,
                draft.obligation_id, draft.document_ref, draft.amount_minor, new Date().toISOString(), id);
            return decorate(orderById.get(company.id, id));
        }

        function draftPayments(accountId, drafts) {
            if (drafts.some(({ account_id }) => account_id !== accountId)) {
                throw new BankError('Поручения должны относиться к выбранному счёту.');
            }
            db.exec('BEGIN IMMEDIATE');
            try {
                const available = account(accountId).available_balance_minor;
                const total = drafts.reduce((sum, { amount_minor }) => sum + amount_minor, 0);
                if (total > available) {
                    throw new BankError(`На все платежи нужно ${formatMoney(total)}, а доступно ${formatMoney(available)}. Выберите, какие платежи подготовить.`, 409);
                }
                const orders = drafts.map(draftPayment);
                db.exec('COMMIT');
                return { orders, total, remaining: available - total };
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        }

        function confirm(id) {
            db.exec('BEGIN IMMEDIATE');
            try {
                const order = orderById.get(company.id, id);
                if (!order) throw new BankError('Платёжное поручение не найдено.', 404);
                if (order.status === 'booked') {
                    db.exec('COMMIT');
                    return order;
                }
                if (order.status !== 'draft') throw new BankError('Подтвердить можно только черновик.', 409);
                const risk = inspect(order);
                if (risk.blocked) throw new BankError(risk.warnings[0], 409);
                const transactionId = `txn_${randomUUID()}`;
                const at = new Date().toISOString();
                const bill = order.obligation_id && billById.get(company.id, order.account_id, order.obligation_id);
                const target = ownTarget(order.counterparty_id);
                // A payment to a number the user entered is a transfer; one from the chat without a bill stays with suppliers, as before.
                const category = bill?.category ?? (target || order.bank_details_ref?.startsWith('user:') ? 'transfer' : 'supplies');
                const insert = db.prepare(`INSERT INTO bank_transactions
                  (id, company_id, account_id, counterparty_id, bank_reference, occurred_at, booked_at, booking_date,
                   amount_minor, status, category, description, document_ref)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`);
                insert.run(transactionId, company.id, order.account_id,
                    order.counterparty_id, `demo_${order.id}`, at, at, company.business_date, -order.amount_minor,
                    category, target ? `Перевод на ${order.counterparty_name.replace('Свой счёт', 'свой счёт')}`
                        : order.document_ref ? `Оплата ${order.document_ref}` : `Перевод · ${order.counterparty_name}`,
                    order.document_ref);
                if (target) {
                    const source = accountRow.get(company.id, order.account_id);
                    insert.run(`txn_${randomUUID()}`, company.id, target, ownPayee(order.account_id), `demo_${order.id}_in`, at, at,
                        company.business_date, order.amount_minor, 'transfer', `Перевод со своего счёта «${source.name}»`, order.document_ref);
                }
                if (bill) {
                    const settled = bill.settled_minor + order.amount_minor;
                    db.prepare('UPDATE obligations SET settled_minor = ?, status = ? WHERE id = ?')
                        .run(settled, settled === bill.amount_minor ? 'paid' : 'partially_paid', bill.id);
                }
                db.prepare("UPDATE payment_orders SET status = 'booked', booked_transaction_id = ? WHERE id = ?").run(transactionId, id);
                db.exec('COMMIT');
                return orderById.get(company.id, id);
            } catch (error) {
                db.exec('ROLLBACK');
                throw error;
            }
        }

        return {
            company, account, settleReceipts, reminderEvents: () => reminderEvents.all(company.id, company.id),
            accounts: () => accounts.all(company.id), payees: () => payees.all(company.id),
            snapshot(accountId) {
                account(accountId);
                return {
                    company, accounts: accounts.all(company.id), accountId,
                    transactions: transactions.all(company.id, accountId),
                    bills: bills.all(company.id, accountId),
                    receivables: receivables.all(company.id, accountId),
                    orders: orders.all(company.id, accountId).map(decorate),
                    payees: payees.all(company.id),
                };
            },
            inspect, draftPayment, draftPayments, confirm,
            // Every counterparty with an account number, payees and payers alike; the client's own accounts are not counterparties.
            counterparties: () => db.prepare(`SELECT id, name, kind, account_number FROM counterparties
                WHERE company_id = ? AND kind <> 'own' AND account_number IS NOT NULL ORDER BY id`).all(company.id),
            // A new BYN current account; the demo bank lets the demo start it with some money.
            openAccount({ name, opening_balance_minor = 0 }) {
                const title = typeof name === 'string' ? name.trim() : '';
                if (!title || title.length > 60) throw new BankError('Назовите счёт: до 60 символов.');
                if (!Number.isSafeInteger(opening_balance_minor) || opening_balance_minor < 0) throw new BankError('Начальный остаток не может быть отрицательным.');
                if (accounts.all(company.id).some((entry) => entry.name.toLowerCase() === title.toLowerCase())) throw new BankError('Счёт с таким названием уже есть.', 409);
                const id = `acc_${randomUUID().slice(0, 8)}`;
                db.prepare(`INSERT INTO accounts (id, company_id, name, currency, opening_date, opening_balance_minor, number)
                    VALUES (?, ?, ?, 'BYN', ?, ?, ?)`).run(id, company.id, title, company.business_date, opening_balance_minor, makeNumber(ownBank, id));
                return accounts.all(company.id).find((entry) => entry.id === id);
            },
            // Finds the payee behind an account number: one of the company's own accounts, a known payee or a new one the user names.
            payee({ account_number, name }) {
                const number = normalizeNumber(account_number);
                if (!number) throw new BankError('Проверьте номер счёта: BY, 2 цифры, код банка и ещё 20 знаков. Контрольные цифры не сходятся.');
                const own = accountByNumber.get(company.id, number);
                const id = own ? ownPayee(own.id) : payeeByNumber.get(company.id, number)?.id;
                if (id) return payees.all(company.id).find((entry) => entry.id === id);
                const title = typeof name === 'string' ? name.trim() : '';
                if (!title || title.length > 80) throw new BankError('Этот номер счёта ещё не встречался: укажите название получателя.');
                const created = `cp_user_${randomUUID().slice(0, 8)}`;
                db.prepare(`INSERT INTO counterparties (id, company_id, name, kind, bank_details_ref, account_number)
                    VALUES (?, ?, ?, 'supplier', ?, ?)`).run(created, company.id, title, `user:${number}`, number);
                return payees.all(company.id).find((entry) => entry.id === created);
            },
            // A bill the user adds by hand: it shows among the payments due and can be paid like any other.
            addBill(accountId, { counterparty_id, amount_minor, due_date, document_ref, category }) {
                account(accountId);
                if (!payees.all(company.id).some(({ id }) => id === counterparty_id)) throw new BankError('Получатель не найден.', 404);
                if (ownTarget(counterparty_id)) throw new BankError('Для перевода между своими счетами счёт к оплате не нужен: используйте перевод.');
                if (!Number.isSafeInteger(amount_minor) || amount_minor <= 0) throw new BankError('Укажите положительную сумму.');
                if (typeof due_date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(due_date) || Number.isNaN(Date.parse(`${due_date}T00:00:00Z`))) {
                    throw new BankError('Укажите срок оплаты.');
                }
                if (due_date < company.business_date) throw new BankError('Срок оплаты не может быть в прошлом.');
                if (!['rent', 'payroll', 'supplies', 'logistics', 'tax'].includes(category)) throw new BankError('Выберите категорию платежа.');
                const reference = typeof document_ref === 'string' && document_ref.trim()
                    ? document_ref.trim().toUpperCase().slice(0, 40) : `USR-${randomUUID().slice(0, 6).toUpperCase()}`;
                const id = `ob_user_${randomUUID().slice(0, 8)}`;
                try {
                    db.prepare(`INSERT INTO obligations (id, company_id, account_id, counterparty_id, document_ref, category, amount_minor,
                        settled_minor, created_date, due_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'open')`)
                        .run(id, company.id, accountId, counterparty_id, reference, category, amount_minor, company.business_date, due_date);
                } catch (error) {
                    if (/UNIQUE/.test(error.message)) throw new BankError(`У этого получателя уже есть счёт ${reference}.`, 409);
                    throw error;
                }
                return bills.all(company.id, accountId).find((bill) => bill.id === id);
            },
            // One statement entry with everything known about it: both accounts, the order behind it, the bill or receipt it settled.
            transaction(accountId, id) {
                const own = accountRow.get(company.id, accountId);
                const entry = own && transactionById.get(company.id, accountId, id);
                if (!entry) throw new BankError('Операция не найдена.', 404);
                const order = orderByTransaction.get(company.id, id, entry.bank_reference) ?? null;
                const bill = order?.obligation_id ? db.prepare('SELECT * FROM obligations WHERE id = ?').get(order.obligation_id) : null;
                const receipt = receiptByTransaction.get(company.id, id) ?? null;
                return { ...entry, account: { id: own.id, name: own.name, number: own.number }, order, bill, receipt };
            },
            cancel(id) {
                const updated = db.prepare("UPDATE payment_orders SET status = 'cancelled' WHERE company_id = ? AND id = ? AND status = 'draft'")
                    .run(company.id, id);
                if (!updated.changes) throw new BankError('Отменить можно только черновик.', 409);
                return orderById.get(company.id, id);
            },
        };
    }
}
