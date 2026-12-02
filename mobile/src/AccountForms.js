import { useState } from 'react';
import { Text } from 'react-native';
import { post } from './api';
import { addDays } from './calendar';
import { accountNumber, formatMoney, parseAmount, parseDate, shortDate } from './format';
import { Choices, Field, Sheet, useSheetStyles } from './Sheet';
import { Button } from './ui';

const compact = (text) => text.replace(/\s+/g, '').toUpperCase();

// Runs a request from a form and shows its error under the button.
function useSubmit() {
    const [error, setError] = useState(null);
    const [code, setCode] = useState(null);
    async function submit(action) {
        setError(null);
        setCode(null);
        try {
            await action();
        } catch (problem) {
            setError(problem.message);
            setCode(problem.code ?? null);
        }
    }
    return [error, submit, setError, code];
}

export function NewAccountSheet({ accountId, onClose, onDone, onPlans }) {
    const styles = useSheetStyles();
    const [name, setName] = useState('');
    const [opening, setOpening] = useState('');
    const [error, submit, setError, code] = useSubmit();
    const create = () => submit(async () => {
        const openingMinor = opening.trim() ? parseAmount(opening) : 0;
        if (openingMinor === null) return setError('Начальный остаток — сумма в рублях, например 5000 или 1250,50.');
        // The new account goes to the client whose account is open.
        onDone(await post('/api/accounts', { name: name.trim(), openingBalanceMinor: openingMinor, accountId }));
    });
    return (
        <Sheet title="Новый счёт" onClose={onClose}>
            <Field label="Название" value={name} onChangeText={setName} placeholder="Например, Налоговый резерв" maxLength={60} autoFocus />
            <Field label="Начальный остаток, BYN" value={opening} onChangeText={setOpening} placeholder="0" keyboardType="decimal-pad"
                hint="В демо-версии счёт можно открыть сразу с деньгами. Номер счёта банк присвоит сам." />
            <Button title="Открыть счёт" onPress={create} disabled={!name.trim()} />
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {code === 'PLAN_LIMIT' ? <Button title="Сравнить тарифы" kind="secondary" onPress={onPlans} /> : null}
        </Sheet>
    );
}

// A transfer by account number: to one of the company's own accounts or to any payee.
export function TransferSheet({ data, account, onClose, onDraft }) {
    const styles = useSheetStyles();
    const [number, setNumber] = useState('');
    const [name, setName] = useState('');
    const [amount, setAmount] = useState('');
    const [document, setDocument] = useState('');
    const [error, submit, setError] = useSubmit();
    const others = data.accounts.filter(({ id }) => id !== account.id);
    const typed = compact(number);
    const own = data.accounts.find((entry) => entry.number === typed);
    const known = own ? null : data.payees.find((entry) => entry.account_number === typed);
    const needsName = typed.length >= 28 && !own && !known;
    const send = () => submit(async () => {
        const amountMinor = parseAmount(amount);
        if (!amountMinor) return setError('Укажите сумму в рублях, например 2500 или 1250,50.');
        onDraft(await post('/api/transfers', { accountId: account.id, number: typed, name: name.trim(), amountMinor, documentRef: document.trim() }));
    });
    return (
        <Sheet title="Перевод по номеру счёта" onClose={onClose}>
            <Text style={styles.label}>Списать со счёта «{account.name}» · доступно {formatMoney(account.available_balance_minor)}</Text>
            {others.length ? (
                <>
                    <Text style={styles.label}>На свой счёт</Text>
                    <Choices options={others.map((entry) => [entry.number, entry.name])} value={own?.number} onChange={setNumber} />
                </>
            ) : null}
            <Field label="Номер счёта получателя" value={accountNumber(typed)} onChangeText={setNumber} placeholder="BY00 XXXX 0000 0000 0000 0000 0000"
                autoCapitalize="characters" autoCorrect={false} maxLength={34}
                hint={own ? `Свой счёт «${own.name}»` : known ? `Получатель: ${known.name}` : 'Номер есть в карточке операции или в реквизитах получателя.'} />
            {needsName ? <Field label="Получатель" value={name} onChangeText={setName} placeholder="Название организации" maxLength={80} /> : null}
            <Field label="Сумма, BYN" value={amount} onChangeText={setAmount} placeholder="0" keyboardType="decimal-pad" />
            <Field label="Номер документа (необязательно)" value={document} onChangeText={setDocument} placeholder="Например, СЧ-125" maxLength={40} />
            <Button title="Подготовить перевод" onPress={send} disabled={!typed || !amount || (needsName && !name.trim())} />
            <Text style={styles.hint}>Деньги уйдут только после подтверждения кодом из SMS или подписью.</Text>
            {error ? <Text style={styles.error}>{error}</Text> : null}
        </Sheet>
    );
}

const billCategories = [['supplies', 'Поставщики'], ['rent', 'Аренда'], ['logistics', 'Логистика'], ['payroll', 'Зарплата'], ['tax', 'Налоги']];

// A bill the user adds: it lands in "Счета к оплате", the calendar and the upcoming payments.
export function BillSheet({ data, account, onClose, onDone }) {
    const styles = useSheetStyles();
    const payees = data.payees.filter(({ kind }) => kind !== 'own');
    const [payee, setPayee] = useState(payees[0]?.id ?? 'new');
    const [number, setNumber] = useState('');
    const [name, setName] = useState('');
    const [amount, setAmount] = useState('');
    const [due, setDue] = useState(shortDate(addDays(data.company.business_date, 7)));
    const [category, setCategory] = useState('supplies');
    const [document, setDocument] = useState('');
    const [error, submit, setError] = useSubmit();
    const save = () => submit(async () => {
        const amountMinor = parseAmount(amount);
        if (!amountMinor) return setError('Укажите сумму в рублях, например 2500 или 1250,50.');
        const dueDate = parseDate(due);
        if (!dueDate) return setError('Срок оплаты — дата в виде ДД.ММ.ГГГГ.');
        const recipient = payee === 'new' ? { number: compact(number), name: name.trim() } : { counterpartyId: payee };
        onDone(await post('/api/bills', { accountId: account.id, ...recipient, amountMinor, dueDate, category, documentRef: document.trim() }));
    });
    return (
        <Sheet title="Добавить платёж" onClose={onClose}>
            <Text style={styles.label}>Получатель</Text>
            <Choices options={[...payees.map((entry) => [entry.id, entry.name]), ['new', '+ Новый получатель']]} value={payee} onChange={setPayee} />
            {payee === 'new' ? (
                <>
                    <Field label="Номер счёта получателя" value={accountNumber(compact(number))} onChangeText={setNumber}
                        placeholder="BY00 XXXX 0000 0000 0000 0000 0000" autoCapitalize="characters" autoCorrect={false} maxLength={34} />
                    <Field label="Название получателя" value={name} onChangeText={setName} placeholder="Название организации" maxLength={80} />
                </>
            ) : null}
            <Field label="Сумма, BYN" value={amount} onChangeText={setAmount} placeholder="0" keyboardType="decimal-pad" />
            <Field label="Оплатить до" value={due} onChangeText={setDue} placeholder="ДД.ММ.ГГГГ" keyboardType="numbers-and-punctuation" maxLength={10} />
            <Text style={styles.label}>Категория</Text>
            <Choices options={billCategories} value={category} onChange={setCategory} />
            <Field label="Номер счёта-фактуры (необязательно)" value={document} onChangeText={setDocument} placeholder="Например, INV-77" maxLength={40}
                hint="Без номера платёж получит свой, вида USR-1A2B3C." />
            <Button title="Добавить в «Счета к оплате»" onPress={save} disabled={!amount || (payee === 'new' && (!number.trim() || !name.trim()))} />
            {error ? <Text style={styles.error}>{error}</Text> : null}
        </Sheet>
    );
}
