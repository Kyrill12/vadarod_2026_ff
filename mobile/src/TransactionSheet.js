import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';
import { api } from './api';
import { accountNumber, categories, dateLabel, formatMoney, orderStatuses, shortDate, signedMoney } from './format';
import { Detail, Sheet, useSheetStyles } from './Sheet';
import { useColors } from './theme';

const statuses = { booked: 'Проведена', pending: 'В обработке: сумма заморожена', cancelled: 'Отменена' };
const methods = { sms: 'Код из SMS', signature: 'Цифровая подпись (ЭЦП)' };
const time = (iso) => `${shortDate(iso)}, ${iso.slice(11, 16)} UTC`;

// Everything the bank knows about one statement entry; the row only shows the essentials.
export default function TransactionSheet({ entry, accountId, onClose }) {
    const styles = useSheetStyles();
    const colors = useColors();
    const [details, setDetails] = useState(null);
    const [error, setError] = useState(null);

    useEffect(() => {
        let active = true;
        api(`/api/transactions/${encodeURIComponent(entry.id)}?account=${encodeURIComponent(accountId)}`)
            .then((result) => active && setDetails(result), (problem) => active && setError(problem.message));
        return () => { active = false; };
    }, [entry.id, accountId]);

    const incoming = entry.amount_minor > 0;
    const item = details ?? entry;
    const party = item.counterparty_name ?? null;
    return (
        <Sheet title="Операция" onClose={onClose}>
            <View style={styles.summary}>
                <Text style={[styles.summaryAmount, incoming && { color: colors.lime }]}>{signedMoney(entry.amount_minor)}</Text>
                <Text style={styles.summaryText}>{entry.description}</Text>
                <Text style={styles.summaryText}>{statuses[entry.status]}</Text>
            </View>
            {!details && !error ? <ActivityIndicator color={colors.ink} /> : null}
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {details ? (
                <View>
                    <Detail label="Дата" value={details.booking_date ? dateLabel(details.booking_date) : `создана ${dateLabel(details.occurred_at)}`} />
                    <Detail label="Категория" value={categories[details.category] ?? details.category} />
                    <Detail label={incoming ? 'Отправитель' : 'Получатель'} value={party} />
                    <Detail label={incoming ? 'Счёт отправителя' : 'Счёт получателя'} value={accountNumber(details.counterparty_number)} selectable />
                    <Detail label={incoming ? 'Зачислено на счёт' : 'Списано со счёта'} value={details.account.name} />
                    <Detail label="Номер вашего счёта" value={accountNumber(details.account.number)} selectable />
                    <Detail label="Документ" value={details.document_ref} />
                    {details.bill ? <Detail label="Оплачен счёт" value={`${details.bill.document_ref}, срок ${dateLabel(details.bill.due_date)}`} /> : null}
                    {details.receipt ? <Detail label="Ожидалось" value={`${details.receipt.document_ref}, ${dateLabel(details.receipt.expected_date)}`} /> : null}
                    {details.order ? <Detail label="Поручение" value={`${orderStatuses[details.order.status]}, создано ${time(details.order.created_at)}`} /> : null}
                    {details.confirmation ? (
                        <Detail label="Подтверждение" value={`${methods[details.confirmation.method] ?? details.confirmation.method}, ${time(details.confirmation.at)}`} />
                    ) : null}
                    {details.booked_at ? <Detail label="Проведена банком" value={time(details.booked_at)} /> : null}
                    <Detail label="Референс банка" value={details.bank_reference} selectable />
                    {details.status === 'pending' && details.amount_minor < 0 ? (
                        <Text style={styles.hint}>Банк удерживает {formatMoney(-details.amount_minor)} до проведения: эти деньги не входят в доступный остаток.</Text>
                    ) : null}
                </View>
            ) : null}
        </Sheet>
    );
}
