// Builds the bank the app starts from out of the organisers' data (data/organizers/*.txt):
// clients, accounts, balances, counterparties and executed PAYDOCBY documents, with the errors in those files fixed,
// plus a few marked supplements the files do not have (incoming payments, bills, expected receipts, a tax payment),
// so the forecast, the calendar and autopayments have something to work on.
// Usage: node scripts/import-organizers.mjs  →  data/organizers.sqlite
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { migrateBank } from '../src/migrate-bank.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const source = join(root, 'data', 'organizers');
const target = join(root, 'data', 'organizers.sqlite');
const businessDate = '2026-11-24';
const openingDate = '2026-10-01';
const fixes = [];

// The files are JSON with NULL instead of null and text after the closing bracket: read up to the bracket that closes the first one.
function load(path) {
    const text = readFileSync(join(source, path), 'utf8').replace(/\bNULL\b/g, 'null');
    const start = text.search(/[[{]/);
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let index = start; index < text.length; index += 1) {
        const char = text[index];
        if (inString) {
            if (escaped) escaped = false;
            else if (char === '\\') escaped = true;
            else if (char === '"') inString = false;
        } else if (char === '"') inString = true;
        else if (char === '[' || char === '{') depth += 1;
        else if ((char === ']' || char === '}') && --depth === 0) {
            if (text.slice(index + 1).trim()) fixes.push(`${path}: отброшен текст после JSON`);
            return JSON.parse(text.slice(start, index + 1));
        }
    }
    throw new Error(`${path}: JSON не закрыт`);
}

// IBAN check digits (ISO 7064 mod 97): the bank code and the account stay, only the two digits after BY are recomputed.
function remainder(text) {
    const digits = text.replace(/[A-Z]/g, (letter) => String(letter.charCodeAt(0) - 55));
    let rest = 0;
    for (let index = 0; index < digits.length; index += 7) rest = Number(`${rest}${digits.slice(index, index + 7)}`) % 97;
    return rest;
}
const ibanValid = (iban) => /^BY\d{2}[A-Z0-9]{4}\d{4}[A-Z0-9]{16}$/.test(iban) && remainder(`${iban.slice(4)}${iban.slice(0, 4)}`) === 1;
const ibanOf = (bban) => `BY${String(98 - remainder(`${bban}BY00`)).padStart(2, '0')}${bban}`;
function fixIban(iban, where) {
    if (ibanValid(iban)) return iban;
    const fixed = ibanOf(iban.slice(4));
    fixes.push(`${where}: IBAN ${iban} → ${fixed} (неверные контрольные цифры)`);
    return fixed;
}

const minor = (text) => Math.round(Number(String(text).replace(',', '.')) * 100);
// "12.11.2026 09:15:10" in Minsk (UTC+3) → ISO in UTC.
function utc(text) {
    const [date, time = '09:00:00'] = text.split(' ');
    const [day, month, year] = date.split('.');
    return new Date(Date.parse(`${year}-${month}-${day}T${time}+03:00`)).toISOString().replace('.000Z', 'Z');
}
const isoDate = (text) => text.split(' ')[0].split('.').reverse().join('-');
const shortName = (name) => name.replace(/^Индивидуальный предприниматель\s+/u, 'ИП ');
function category(purpose) {
    if (/оборудован|прибор/iu.test(purpose)) return 'equipment';
    if (/достав|транспорт|экспедир|логистик/iu.test(purpose)) return 'logistics';
    if (/аренд/iu.test(purpose)) return 'rent';
    if (/налог/iu.test(purpose)) return 'tax';
    return 'supplies';
}

// ---- Clients and accounts ----
const clients = load('Клиенты/Клиенты список.txt').clients;
const balanceRows = readFileSync(join(source, 'Баланс', 'Балансы счетов.txt'), 'utf8').split(/\r?\n/).slice(1)
    .map((line) => line.split('|').map((part) => part.trim())).filter((parts) => parts.length === 3 && /^\d+$/.test(parts[0]));
// Each client's balance rows go to its accounts in the same order: the balance file still has the old numbers of some accounts.
const oldNumbers = new Map();
for (const client of clients) {
    if (client.type?.id == null) {
        const type = /^Индивидуальный предприниматель/u.test(client.name)
            ? { id: 2, nameShort: 'ИП', description: 'Индивидуальный предприниматель' } : { id: 1, nameShort: 'ЮЛ', description: 'Юридическое лицо' };
        fixes.push(`Клиент ${client.id}: пустой type.id, тип по названию — ${type.nameShort}`);
        client.type = { ...client.type, ...type };
    }
    if (!client.branch?.bic) {
        fixes.push(`Клиент ${client.id}: пустой branch.bic, указан BPSBBY2X, как у филиалов остальных клиентов`);
        client.branch = { ...client.branch, bic: 'BPSBBY2X' };
    }
    client.original = client.accounts;
    client.accounts = client.accounts.map((iban) => fixIban(iban, `Клиент ${client.id}`));
    const rows = balanceRows.filter(([id]) => Number(id) === client.id);
    if (rows.length !== client.accounts.length) fixes.push(`Клиент ${client.id}: счетов ${client.accounts.length}, строк баланса ${rows.length}`);
    client.balances = client.accounts.map((iban, index) => {
        const row = rows[index];
        if (!row) return 0;
        if (row[1] !== client.original[index]) {
            oldNumbers.set(row[1], { client: client.id, iban });
            fixes.push(`Баланс клиента ${client.id}: счёт ${row[1]} в списке клиентов — ${iban}`);
        }
        return minor(row[2]);
    });
    if (!client.accounts.length) fixes.push(`Клиент ${client.id}: нет ни одного счёта — доступен в /api/v1, но не в приложении`);
}
const owner = new Map();
for (const client of clients) {
    for (const iban of client.accounts) {
        if (owner.has(iban)) throw new Error(`Счёт ${iban} у клиентов ${owner.get(iban)} и ${client.id}`);
        owner.set(iban, client.id);
    }
}

// ---- Counterparties ----
const documents = new Map();
for (const client of clients) {
    const path = `Документы/Документы клиента ${client.id}.txt`;
    if (!existsSync(join(source, path))) continue;
    const data = load(path);
    documents.set(client.id, Array.isArray(data) ? data : data.documents);
}
const attributesOf = (document) => Object.fromEntries(document.attributes.map(({ enumName, value }) => [enumName, value]));
// Who the documents pay, by UNP: the directory has two ids twice, and its second rows are the payees with the missing numbers.
const paidByUnp = new Map();
for (const list of documents.values()) {
    for (const document of list) {
        const values = attributesOf(document);
        paidByUnp.set(values.COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER, values.COMMON_COLUMNS_CONTRAGENT);
    }
}
const directory = load('Контрагенты/Контрагенты список.txt').counterparties;
const seen = new Set();
for (const entry of directory) {
    entry.account = fixIban(entry.account, `Контрагент ${entry.counterparty_id}`);
    if (!seen.has(entry.counterparty_id)) {
        seen.add(entry.counterparty_id);
        continue;
    }
    const number = Number(entry.counterparty_id.slice(3)) + 1;
    const id = `CP-${String(number).padStart(3, '0')}`;
    const unp = String(200000100 + number);
    const name = paidByUnp.get(unp);
    if (seen.has(id) || !name) throw new Error(`Повтор ${entry.counterparty_id} не удалось разрешить`);
    fixes.push(`Контрагент: второй ${entry.counterparty_id} (${entry.name}, ${entry.unp}) → ${id} ${name}, УНП ${unp} — так он указан в платёжках`);
    Object.assign(entry, { counterparty_id: id, name, unp });
    seen.add(id);
}
directory.sort((a, b) => a.counterparty_id.localeCompare(b.counterparty_id));
const byUnp = new Map(directory.map((entry) => [entry.unp, entry]));

// ---- Documents ----
for (const [clientId, list] of documents) {
    const client = clients.find(({ id }) => id === clientId);
    for (const document of list) {
        for (const attribute of document.attributes) {
            if (attribute.enumName === 'COMMON_COLUMNS_CUSTOMER_ACCOUNT' && !client.accounts.includes(attribute.value)) {
                // A number with wrong check digits gets the fixed ones; an old number from the balance file gets the current account.
                const mapped = client.accounts[client.original.indexOf(attribute.value)]
                    ?? (oldNumbers.get(attribute.value)?.client === clientId ? oldNumbers.get(attribute.value).iban : null);
                if (!mapped) throw new Error(`Документ ${document.id}: счёт ${attribute.value} не принадлежит клиенту ${clientId}`);
                fixes.push(`Документ ${document.id}: счёт плательщика ${attribute.value} → ${mapped}`);
                attribute.value = mapped;
            }
        }
        const values = attributesOf(document);
        const payee = byUnp.get(values.COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER);
        if (!payee) throw new Error(`Документ ${document.id}: получателя с УНП ${values.COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER} нет в справочнике`);
        for (const attribute of document.attributes) {
            if (attribute.enumName === 'COMMON_COLUMNS_CONTRAGENT_ACCOUNT' && attribute.value !== payee.account) {
                fixes.push(`Документ ${document.id}: счёт получателя ${payee.name} ${attribute.value} → ${payee.account} (из справочника)`);
                attribute.value = payee.account;
            }
            if (attribute.enumName === 'COMMON_COLUMNS_CONTRAGENT' && attribute.value !== payee.name) attribute.value = payee.name;
        }
    }
}

// ---- Database ----
const work = mkdtempSync(join(tmpdir(), 'finpilot-organizers-'));
const file = join(work, 'organizers.sqlite');
copyFileSync(join(root, 'banking-fixtures', 'banking.sqlite'), file);
const db = new DatabaseSync(file);
migrateBank(db);
db.exec(`PRAGMA foreign_keys = OFF;
    DELETE FROM payment_orders; DELETE FROM receivables; DELETE FROM obligations; DELETE FROM bank_transactions;
    DELETE FROM counterparties; DELETE FROM accounts; DELETE FROM companies;
    DROP TABLE IF EXISTS demo_meta;
    PRAGMA foreign_keys = ON;
    CREATE TABLE organizer_records (kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, key)) STRICT;`);
const record = db.prepare('INSERT INTO organizer_records (kind, key, value) VALUES (?, ?, ?)');
const addCompany = db.prepare("INSERT INTO companies (id, name, time_zone, business_date) VALUES (?, ?, 'Europe/Minsk', ?)");
const addAccount = db.prepare(`INSERT INTO accounts (id, company_id, name, currency, opening_date, opening_balance_minor, number)
    VALUES (?, ?, ?, 'BYN', ?, ?, ?)`);
const addPayee = db.prepare(`INSERT INTO counterparties (id, company_id, name, kind, bank_details_ref, account_number) VALUES (?, ?, ?, ?, ?, ?)`);
const addEntry = db.prepare(`INSERT INTO bank_transactions (id, company_id, account_id, counterparty_id, bank_reference, occurred_at,
    booked_at, booking_date, amount_minor, status, category, description, document_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'booked', ?, ?, ?)`);
const addBill = db.prepare(`INSERT INTO obligations (id, company_id, account_id, counterparty_id, document_ref, category, amount_minor,
    settled_minor, created_date, due_date, status) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, 'open')`);
const addReceipt = db.prepare(`INSERT INTO receivables (id, company_id, account_id, counterparty_id, document_ref, amount_minor, expected_date,
    status, booked_transaction_id) VALUES (?, ?, ?, ?, ?, ?, ?, 'expected', NULL)`);

const companyId = (client) => `co_${client.id}`;
const accountId = (client, index) => `acc_${client.id}_${index + 1}`;
const payeeId = (client, entry) => `cp_${client.id}_${entry.counterparty_id.toLowerCase().replace('-', '')}`;
const withAccounts = clients.filter((client) => client.accounts.length);
const round10 = (value) => Math.max(1000, Math.round(value / 1000) * 1000);
const supplements = [];

db.exec('BEGIN');
for (const client of clients) {
    record.run('client', String(client.id), JSON.stringify(Object.fromEntries(Object.entries(client).filter(([key]) => !['balances', 'original'].includes(key)))));
    addCompany.run(companyId(client), shortName(client.name), businessDate);
    const booked = client.accounts.map(() => 0);
    const entries = [];
    // Bills and receipts refer to the accounts, which are written last, once their opening balances are known.
    const later = [];
    for (const entry of directory) addPayee.run(payeeId(client, entry), companyId(client), entry.name, 'supplier', `organizers:${entry.counterparty_id}`, entry.account);

    for (const document of documents.get(client.id) ?? []) {
        const values = attributesOf(document);
        const index = client.accounts.indexOf(values.COMMON_COLUMNS_CUSTOMER_ACCOUNT);
        const amount = minor(values.COMMON_COLUMNS_AMOUNT);
        if (document.status.id !== 17041) throw new Error(`Документ ${document.id}: статус ${document.status.id} пока не поддерживается`);
        booked[index] -= amount;
        entries.push([`txn_doc_${document.id}`, index, payeeId(client, byUnp.get(values.COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER)),
            values.COMMON_COLUMNS_DOC_REFERENCE ?? `doc_${document.id}`, utc(values.COMMON_COLUMNS_DATE_RECEIVED ?? values.COMMON_COLUMNS_DOC_DATE),
            utc(values.COMMON_COLUMNS_DATE_EXECUTION ?? values.COMMON_COLUMNS_DOC_DATE), isoDate(values.COMMON_COLUMNS_DATE_EXECUTION ?? values.COMMON_COLUMNS_DOC_DATE),
            -amount, category(values.PAYMENT_PURPOSE ?? ''), values.PAYMENT_PURPOSE ?? 'Платёж', values.COMMON_COLUMNS_DOC_NUMBER ?? null]);
        record.run('document', String(document.id), JSON.stringify({ ...document, clientId: client.id }));
    }

    // ---- Supplements: what the organisers' files lack, on the client's first account, marked by the sup_ prefix ----
    if (client.accounts.length) {
        const main = client.balances[0];
        const paid = -booked[0];
        const base = Math.max(main, paid, 100000);
        // Money in cannot exceed what the account had: the opening balance stays non-negative.
        const room = main + paid;
        const others = withAccounts.filter(({ id }) => id !== client.id);
        const at = withAccounts.indexOf(client);
        const [payerA, payerB] = [others[at % others.length], others[(at + 1) % others.length]];
        const customer = (other) => {
            const id = `sup_${client.id}_c${other.id}`;
            addPayee.run(id, companyId(client), shortName(other.name), 'customer', `organizers-client:${other.id}`, other.accounts[0]);
            return id;
        };
        const [customerA, customerB] = [customer(payerA), customer(payerB)];
        const regular = Math.min(round10(base * 0.3), Math.floor(room * 0.3 / 1000) * 1000);
        const single = Math.min(round10(base * 0.2), Math.floor(room * 0.2 / 1000) * 1000);
        const incoming = [
            ['in_oct', customerA, '2026-10-14', regular, 'Оплата по договору поставки, октябрь', `PP-${client.id % 1000}-10`],
            ['in_nov', customerA, '2026-11-14', regular, 'Оплата по договору поставки, ноябрь', `PP-${client.id % 1000}-11`],
            ['in_single', customerB, '2026-11-06', single, 'Оплата по счёту за выполненные работы', `PP-${client.id % 1000}-21`],
        ].filter(([, , , amount]) => amount > 0);
        for (const [key, payee, date, amount, description, document] of incoming) {
            booked[0] += amount;
            entries.push([`sup_${client.id}_${key}`, 0, payee, `supplement_${client.id}_${key}`, `${date}T08:30:00Z`, `${date}T08:40:00Z`, date,
                amount, 'sales', description, document]);
        }
        // Bills due within a week of the business date: the client's usual suppliers and the tax office.
        const usual = [...new Set((documents.get(client.id) ?? []).map((document) => attributesOf(document).COMMON_COLUMNS_CONTRAGENT_IDENTIFICATION_NUMBER))]
            .map((unp) => byUnp.get(unp));
        const suppliers = usual.length ? usual : directory.slice(at % directory.length, at % directory.length + 2);
        const taxOffice = `sup_${client.id}_tax`;
        addPayee.run(taxOffice, companyId(client), 'Инспекция МНС по г. Минску', 'government', 'organizers-supplement:tax',
            ibanOf(`BPSB3602${String(client.id).padStart(16, '0')}`));
        const bills = [
            ['bill_1', payeeId(client, suppliers[0]), `INV-${client.id % 1000}-301`, 'supplies', round10(base * 0.35), '2026-11-26'],
            ['bill_2', payeeId(client, suppliers[1] ?? suppliers[0]), `INV-${client.id % 1000}-302`, 'logistics', round10(base * 0.2), '2026-11-28'],
            ['bill_tax', taxOffice, `TAX-${client.id % 1000}-11`, 'tax', round10(base * 0.12), '2026-11-30'],
        ];
        for (const [key, payee, document, kind, amount, due] of bills) {
            later.push(() => addBill.run(`sup_${client.id}_${key}`, companyId(client), accountId(client, 0), payee, document, kind, amount, businessDate, due));
        }
        const expected = round10(base * 0.25);
        later.push(() => addReceipt.run(`sup_${client.id}_receipt`, companyId(client), accountId(client, 0), customerB, `RCV-${client.id % 1000}-7`, expected, '2026-11-27'));
        supplements.push(`${shortName(client.name)}: поступлений ${incoming.length}, счетов к оплате ${bills.length} (в т. ч. налог), ожидаемое поступление 1`);
    }

    client.accounts.forEach((iban, index) => {
        const opening = client.balances[index] - booked[index];
        if (opening < 0) throw new Error(`Клиент ${client.id}, счёт ${iban}: отрицательный начальный остаток`);
        addAccount.run(accountId(client, index), companyId(client), index ? `Счёт ••${iban.slice(-4)}` : `Основной счёт ••${iban.slice(-4)}`,
            openingDate, opening, iban);
    });
    for (const [id, index, payee, reference, occurred, bookedAt, date, amount, kind, description, document] of entries) {
        addEntry.run(id, companyId(client), accountId(client, index), payee, reference, occurred, bookedAt, date, amount, kind, description, document);
    }
    for (const insert of later) insert();
}
for (const entry of directory) record.run('counterparty', entry.counterparty_id, JSON.stringify(entry));
fixes.forEach((text, index) => record.run('fix', String(index + 1).padStart(3, '0'), text));
supplements.forEach((text, index) => record.run('supplement', String(index + 1).padStart(3, '0'), text));
db.exec('COMMIT');

// ---- Checks: what was wrong in the files must not be wrong here ----
const problems = [];
for (const { number } of db.prepare('SELECT number FROM accounts UNION ALL SELECT account_number FROM counterparties').all()) {
    if (!ibanValid(number)) problems.push(`IBAN ${number}`);
}
if (new Set(directory.map(({ counterparty_id: id }) => id)).size !== directory.length) problems.push('повтор counterparty_id');
for (const client of withAccounts) {
    client.accounts.forEach((iban, index) => {
        const { available } = db.prepare(`SELECT available_balance_minor AS available FROM account_balances WHERE account_id = ?`).get(accountId(client, index));
        if (available !== client.balances[index]) problems.push(`баланс ${iban}: ${available} вместо ${client.balances[index]}`);
    });
}
if (db.prepare('PRAGMA foreign_key_check').get()) problems.push('внешние ключи');
if (problems.length) throw new Error(`Проверка не пройдена:\n${problems.join('\n')}`);

rmSync(target, { force: true });
db.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
db.close();
try { rmSync(work, { recursive: true, force: true }); } catch { /* Windows keeps the file busy a little longer; the temp folder is harmless */ }
console.log(`data/organizers.sqlite: клиентов ${clients.length} (со счетами ${withAccounts.length}), счетов ${owner.size}, `
    + `контрагентов ${directory.length}, платёжек ${[...documents.values()].flat().length}. Исправлено: ${fixes.length}. Дополнено клиентов: ${supplements.length}.`);
