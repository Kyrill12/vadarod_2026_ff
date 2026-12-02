// Builds the materials listed in section 6 of the brief from the same data the app serves:
// a fresh copy of data/organizers.sqlite (the organisers' clients, see scripts/import-organizers.mjs),
// read directly and through the mock bank API. ОАО НЕФТЕХИМ is the client the API examples use.
// Usage: node scripts/build-materials.mjs  →  docs/materials/
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const out = join(root, 'docs', 'materials');
const work = mkdtempSync(join(tmpdir(), 'finpilot-materials-'));
copyFileSync(join(root, 'data', 'organizers.sqlite'), join(work, 'banking.sqlite'));
process.env.FINPILOT_DB = join(work, 'banking.sqlite');

const { openBank } = await import('../src/bank.mjs');
const { createBankApi } = await import('../src/bank-api.mjs');
const { faults } = await import('../src/faults.mjs');
const { findRecurring } = await import('../src/recurring.mjs');
const { formatMoney } = await import('../public/money.js');

const bank = openBank();
const scope = bank.forCompany('co_2000000030');
const api = createBankApi(scope);
const main = 'acc_2000000030_1';
const profiles = new Map(bank.records('client').map((profile) => [`co_${profile.id}`, profile]));
const db = new DatabaseSync(process.env.FINPILOT_DB, { readOnly: true });

const categories = { sales: 'Продажи', rent: 'Аренда', payroll: 'Зарплата', supplies: 'Поставщики', logistics: 'Логистика',
    equipment: 'Оборудование', tax: 'Налоги', fee: 'Комиссия банка', interest: 'Проценты', transfer: 'Переводы' };
const kinds = { customer: 'Покупатель', supplier: 'Поставщик', landlord: 'Арендодатель', payroll: 'Зарплатный проект', government: 'Бюджет', own: 'Свой счёт' };
const statuses = { booked: 'проведена', pending: 'в обработке (удержание)', cancelled: 'отменена', open: 'открыт', partially_paid: 'оплачен частично',
    paid: 'оплачен', expected: 'ожидается', overdue: 'просрочено', received: 'зачислено', draft: 'черновик', scheduled: 'запланировано',
    submitted: 'отправлено', failed: 'отклонено банком' };
const day = (date) => date ? date.slice(0, 10).split('-').reverse().join('.') : '—';
const money = (minor) => formatMoney(minor);
const signed = (minor) => `${minor > 0 ? '+' : '−'}${formatMoney(Math.abs(minor))}`;
const number = (value) => value ? value.replace(/(.{4})(?=.)/g, '$1 ') : '—';
const cell = (value) => String(value ?? '—').replaceAll('|', '\\|');
const table = (head, rows) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.map(cell).join(' | ')} |`)].join('\n');
const header = (title, lead) => `# ${title}\n\n${lead}\n\nДанные — синтетический набор организаторов хакатона (\`data/organizers\`) с исправленными ошибками; `
    + `поступления, счета к оплате, налог и ожидаемые поступления дополнены нами (идентификаторы \`sup_…\`, см. README). `
    + `Суммы в белорусских рублях (BYN), дата снимка — ${day(bank.company.business_date)}. Файл собран скриптом \`scripts/build-materials.mjs\`.\n`;

// The example client first, then the rest.
const companies = db.prepare('SELECT * FROM companies ORDER BY id = ? DESC, id').all(scope.company.id);
const accountsOf = db.prepare(`SELECT a.*, b.booked_balance_minor, b.held_minor, b.available_balance_minor FROM accounts a
    JOIN account_balances b ON b.account_id = a.id WHERE a.company_id = ? ORDER BY a.opening_date, a.id`);
const transactionsOf = db.prepare(`SELECT t.*, p.name AS counterparty_name FROM bank_transactions t LEFT JOIN counterparties p ON p.id = t.counterparty_id
    WHERE t.account_id = ? ORDER BY COALESCE(t.booking_date, substr(t.occurred_at, 1, 10)), t.id`);
const obligationsOf = db.prepare(`SELECT o.*, p.name AS counterparty_name FROM obligations o JOIN counterparties p ON p.id = o.counterparty_id
    WHERE o.account_id = ? ORDER BY o.due_date, o.id`);
const receivablesOf = db.prepare(`SELECT r.*, p.name AS counterparty_name FROM receivables r JOIN counterparties p ON p.id = r.counterparty_id
    WHERE r.account_id = ? ORDER BY r.expected_date, r.id`);
const ordersOf = db.prepare(`SELECT o.*, p.name AS counterparty_name FROM payment_orders o JOIN counterparties p ON p.id = o.counterparty_id
    WHERE o.account_id = ? ORDER BY o.created_at, o.id`);
const counterpartiesOf = db.prepare("SELECT * FROM counterparties WHERE company_id = ? AND kind <> 'own' ORDER BY kind, name");
const historyOf = db.prepare(`SELECT COUNT(*) AS count, SUM(CASE WHEN amount_minor > 0 THEN amount_minor ELSE 0 END) AS incoming,
    SUM(CASE WHEN amount_minor < 0 THEN -amount_minor ELSE 0 END) AS outgoing, MIN(booking_date) AS first, MAX(booking_date) AS last
    FROM bank_transactions WHERE counterparty_id = ? AND status = 'booked'`);
const billsOf = db.prepare("SELECT document_ref, amount_minor - settled_minor AS left_minor, due_date, status FROM obligations WHERE counterparty_id = ? ORDER BY due_date");

// 1. Client profiles.
function clients() {
    const parts = [header('Профили клиентов', 'Клиенты банка из набора организаторов: индивидуальные предприниматели и юридические лица. У каждого клиента свои счета и данные.')];
    for (const company of companies) {
        const accounts = accountsOf.all(company.id);
        const booked = accounts.flatMap((account) => transactionsOf.all(account.id)).filter(({ status }) => status === 'booked');
        const months = [...new Set(booked.map(({ booking_date }) => booking_date.slice(0, 7)))].sort();
        const counterparties = counterpartiesOf.all(company.id);
        parts.push(`## ${company.name} (\`${company.id}\`)\n`,
            table(['Поле', 'Значение'], [
                ['ID клиента', profiles.get(company.id)?.id ?? '—'],
                ['Форма', profiles.get(company.id)?.type.description ?? '—'],
                ['УНП', profiles.get(company.id)?.unp ?? '—'],
                ['Часовой пояс', company.time_zone],
                ['Дата банковского дня', day(company.business_date)],
                ['Счетов', accounts.length],
                ['Контрагентов', `${counterparties.length}: ${[...new Set(counterparties.map(({ kind }) => kinds[kind]))].join(', ').toLowerCase()}`],
                ['Период выписки', months.length ? `${day(`${months[0]}-01`)} — ${day(company.business_date)}` : 'операций нет'],
                ['Поступления за период', money(booked.filter(({ amount_minor }) => amount_minor > 0).reduce((sum, { amount_minor }) => sum + amount_minor, 0))],
                ['Списания за период', money(booked.filter(({ amount_minor }) => amount_minor < 0).reduce((sum, { amount_minor }) => sum - amount_minor, 0))],
            ]), '',
            '### Счета\n',
            table(['ID', 'Название', 'Номер счёта', 'Открыт', 'Учтённый остаток', 'Удержано', 'Доступно'],
                accounts.map((account) => [`\`${account.id}\``, account.name, number(account.number), day(account.opening_date),
                    money(account.booked_balance_minor), money(account.held_minor), money(account.available_balance_minor)])), '');
    }
    return parts.join('\n');
}

// 2. Operations history and payment documents, including regular payments and receipts.
function operations() {
    const parts = [header('История операций и платёжные документы', 'Выписка по каждому счёту, регулярные платежи, счета к оплате (обязательства), ожидаемые поступления и платёжные поручения.')];
    for (const company of companies) {
        for (const account of accountsOf.all(company.id)) {
            const entries = transactionsOf.all(account.id);
            if (!entries.length && !obligationsOf.all(account.id).length) continue;
            parts.push(`## ${company.name} · ${account.name} (\`${account.id}\`, ${number(account.number)})\n`);
            parts.push('### Выписка\n', entries.length ? table(['Дата', 'Описание', 'Контрагент', 'Категория', 'Документ', 'Сумма', 'Статус', 'Референс банка'],
                entries.map((entry) => [day(entry.booking_date ?? entry.occurred_at), entry.description, entry.counterparty_name ?? 'Банк',
                    categories[entry.category], entry.document_ref, signed(entry.amount_minor), statuses[entry.status], `\`${entry.bank_reference}\``]))
                : 'Операций нет.', '');
            if (company.id === scope.company.id) {
                const { suggestions } = findRecurring(bank.snapshot(account.id));
                parts.push('### Регулярные платежи\n', suggestions.length
                    ? table(['Получатель', 'Категория', 'Месяцев подряд', 'Обычный день', 'Сумма', 'Основание'],
                        suggestions.map((item) => [item.title, categories[item.category], item.months_in_row, item.date.slice(8), money(item.amount_minor), item.amount_basis]))
                    : 'Повторяющихся ежемесячных списаний не найдено.', '');
            }
            const bills = obligationsOf.all(account.id);
            if (bills.length) {
                parts.push('### Счета к оплате (обязательства)\n', table(['Документ', 'Получатель', 'Категория', 'Сумма', 'Оплачено', 'Выставлен', 'Срок', 'Статус'],
                    bills.map((bill) => [bill.document_ref, bill.counterparty_name, categories[bill.category], money(bill.amount_minor), money(bill.settled_minor),
                        day(bill.created_date), day(bill.due_date), statuses[bill.status]])), '');
            }
            const receipts = receivablesOf.all(account.id);
            if (receipts.length) {
                parts.push('### Ожидаемые поступления\n', table(['Документ', 'Плательщик', 'Сумма', 'Ожидается', 'Статус'],
                    receipts.map((receipt) => [receipt.document_ref, receipt.counterparty_name, money(receipt.amount_minor), day(receipt.expected_date),
                        statuses[receipt.status]])), '');
            }
            const orders = ordersOf.all(account.id);
            if (orders.length) {
                parts.push('### Платёжные поручения (документы)\n', table(['ID', 'Получатель', 'Документ', 'Сумма', 'Создано', 'Статус', 'Код отказа'],
                    orders.map((order) => [`\`${order.id}\``, order.counterparty_name, order.document_ref, money(order.amount_minor), day(order.created_at),
                        statuses[order.status], order.failure_code])), '');
            }
        }
    }
    parts.push('## Как создаётся новый платёжный документ\n',
        '1. Агент находит получателя и сумму: по счёту к оплате (`obligation_id`), по найденной операции или из запроса.',
        '2. `POST /bank/v1/payments/check` проверяет риски без последствий: дубль, первый платёж получателю, нехватка средств.',
        '3. `POST /bank/v1/payments` создаёт поручение в статусе `draft`. Агент показывает получателя, сумму и назначение и просит подтвердить.',
        '4. Исполнение `POST /bank/v1/payments/{id}/execute` вызывается только после кода из SMS или подписи клиента. Снаружи этот вызов возвращает 403.',
        '5. После исполнения поручение получает статус `booked`, в выписке появляется списание, счёт к оплате отмечается оплаченным.', '');
    return parts.join('\n');
}

// 3. Counterparty directory with bank details and relationship history.
function counterparties() {
    const parts = [header('Справочник контрагентов', 'Реквизиты контрагентов и история отношений с ними по выписке. `bank_details_ref` — идентификатор реквизитов получателя в банке; без него платёж контрагенту подготовить нельзя.')];
    for (const company of companies) {
        parts.push(`## ${company.name}\n`, table(['ID', 'Название', 'Тип', 'Номер счёта', 'Реквизиты для платежа', 'Операций', 'Получено от него', 'Оплачено ему', 'Первая', 'Последняя', 'Открытые счета'],
            counterpartiesOf.all(company.id).map((entry) => {
                const history = historyOf.get(entry.id);
                const open = billsOf.all(entry.id).filter(({ status }) => ['open', 'partially_paid'].includes(status));
                return [`\`${entry.id}\``, entry.name, kinds[entry.kind], number(entry.account_number), entry.bank_details_ref ? `\`${entry.bank_details_ref}\`` : 'нет (только плательщик)',
                    history.count, money(history.incoming ?? 0), money(history.outgoing ?? 0), day(history.first), day(history.last),
                    open.length ? open.map((bill) => `${bill.document_ref}: ${money(bill.left_minor)} до ${day(bill.due_date)}`).join('; ') : '—'];
            })), '');
    }
    return parts.join('\n');
}

// 5. Mock responses: every endpoint called through the same handler the app uses, success and error cases.
function mockResponses() {
    const cases = [];
    const call = (title, method, path, body = null) => {
        const url = new URL(path, 'http://bank');
        const { status, body: result } = api.handle(method, url.pathname, url.searchParams, body);
        cases.push({ title, request: `${method} /bank/v1${path}`, body, status, response: result });
        return result;
    };
    call('Профиль клиента', 'GET', '/profile');
    call('Счета', 'GET', '/accounts');
    call('Остаток счёта', 'GET', `/accounts/${main}/balance`);
    call('Выписка за ноябрь, только списания', 'GET', `/accounts/${main}/transactions?from=2026-11-01&to=2026-11-30&direction=out`);
    call('Поиск по контрагенту', 'GET', `/accounts/${main}/transactions?counterparty_id=cp_2000000030_cp007&direction=out`);
    call('Поиск по сумме', 'GET', `/accounts/${main}/transactions?amount_minor=1450000`);
    call('Поиск, который ничего не нашёл', 'GET', `/accounts/${main}/transactions?amount_minor=100`);
    const [first] = call('Поиск по номеру документа', 'GET', `/accounts/${main}/transactions?document_ref=2026124`).items;
    call('Карточка операции', 'GET', `/accounts/${main}/transactions/${first.id}`);
    call('Счета к оплате', 'GET', `/accounts/${main}/obligations`);
    call('Ожидаемые поступления', 'GET', `/accounts/${main}/receivables`);
    call('Платёжные поручения', 'GET', `/accounts/${main}/payments`);
    call('Справочник получателей', 'GET', '/counterparties');
    call('Получатель по номеру своего счёта', 'POST', '/counterparties', { account_number: scope.accounts().find(({ id }) => id === 'acc_2000000030_2').number });
    const bill = { account_id: main, counterparty_id: 'cp_2000000030_cp007', amount_minor: 4146000, obligation_id: 'sup_2000000030_bill_1', document_ref: 'INV-30-301' };
    call('Проверка рисков платежа', 'POST', '/payments/check', bill);
    const draft = call('Черновик платежа по счёту INV-30-301', 'POST', '/payments', bill);
    call('Пакет черновиков', 'POST', '/payments/batch', { account_id: main, payments: [
        { account_id: main, counterparty_id: 'cp_2000000030_cp010', amount_minor: 500000 },
        { account_id: main, counterparty_id: 'sup_2000000030_tax', amount_minor: 300000 },
    ] });
    call('Отмена черновика', 'POST', `/payments/${draft.id}/cancel`);
    call('Ошибка 400: отрицательная сумма', 'POST', '/payments', { account_id: main, counterparty_id: 'cp_2000000030_cp007', amount_minor: -500000 });
    call('Ошибка 400: нет получателя', 'POST', '/payments', { account_id: main, amount_minor: 500000 });
    call('Ошибка 400: неверная дата в фильтре', 'GET', `/accounts/${main}/transactions?from=20.11.2026`);
    call('Ошибка 403: исполнение без подтверждения клиента', 'POST', `/payments/${draft.id}/execute`);
    call('Ошибка 404: нет счёта', 'GET', '/accounts/acc_missing/balance');
    call('Ошибка 404: получателя нет в справочнике', 'POST', '/payments', { account_id: main, counterparty_id: 'cp_unknown', amount_minor: 500000 });
    call('Ошибка 409: документ уже оплачен', 'POST', '/payments', { account_id: main, counterparty_id: 'cp_2000000030_cp007', amount_minor: 1450000, document_ref: '2026124' });
    call('Ошибка 409: недостаточно средств', 'POST', '/payments', { account_id: main, counterparty_id: 'cp_2000000030_cp009', amount_minor: 900000000 });
    faults.read = true;
    call('Ошибка 500: банк недоступен', 'GET', `/accounts/${main}/balance`);
    faults.read = false;
    return cases;
}

function mockMarkdown(cases) {
    const shorten = (value) => Array.isArray(value?.items) && value.items.length > 3
        ? { ...value, items: [...value.items.slice(0, 3), `… ещё ${value.items.length - 3}, полностью в mock-responses.json`] } : value;
    return [header('Набор mock-ответов', 'Ответы mock-API банка на каждый эндпоинт, успешные и с ошибками. Получены вызовом того же обработчика, что использует приложение. '
        + 'Длинные списки сокращены до трёх элементов; полные ответы — в `mock-responses.json`.'),
    ...cases.map((item) => [`## ${item.title}\n`, `\`${item.request}\` → **HTTP ${item.status}**\n`,
        ...(item.body ? ['Тело запроса:\n', '```json', JSON.stringify(item.body, null, 2), '```\n'] : []),
        'Ответ:\n', '```json', JSON.stringify(shorten(item.response), null, 2), '```\n'].join('\n'))].join('\n');
}

mkdirSync(out, { recursive: true });
const cases = mockResponses();
writeFileSync(join(out, '01-clients.md'), clients());
writeFileSync(join(out, '02-operations-and-payments.md'), operations());
writeFileSync(join(out, '03-counterparties.md'), counterparties());
writeFileSync(join(out, '05-mock-responses.md'), mockMarkdown(cases));
writeFileSync(join(out, 'mock-responses.json'), `${JSON.stringify(cases, null, 2)}\n`);
db.close();
// The bank keeps its own connection open until the process ends; Windows then refuses to delete the file, which is harmless.
try { rmSync(work, { recursive: true, force: true }); } catch { /* left in the temp folder */ }
console.log(`Материалы собраны в ${out}`);
