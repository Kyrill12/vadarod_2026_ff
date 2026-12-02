import Feather from '@expo/vector-icons/Feather';
import { Pressable, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { monthEnd } from '../calendar';
import { accountNumber, dateLabel, formatMoney, unpaid } from '../format';
import { glass, themed, useColors } from '../theme';
import { Card, Empty, TransactionRow } from '../ui';
import UpcomingPayments, { DemoClock } from '../UpcomingPayments';
import CashForecast from '../CashForecast';

// Mirrors financeAgent.freeFunds on the server: everything due this month, expected receipts kept apart.
function freeFunds(data, account) {
    const periodEnd = monthEnd(data.company.business_date);
    const due = data.bills.filter((bill) => unpaid(bill) && bill.due_date <= periodEnd);
    const dueMinor = due.reduce((sum, bill) => sum + bill.amount_minor - bill.settled_minor, 0);
    const expected = data.receivables.filter((receipt) => receipt.status === 'expected'
        && receipt.expected_date >= data.company.business_date && receipt.expected_date <= periodEnd);
    return { periodEnd, dueMinor, dueCount: due.length, free: account.available_balance_minor - dueMinor,
        expectedMinor: expected.reduce((sum, receipt) => sum + receipt.amount_minor, 0) };
}

// Share of the balance that stays free after this month's bills.
function FreeRing({ share }) {
    const colors = useColors();
    const styles = useStyles();
    const radius = 24;
    const length = 2 * Math.PI * radius;
    return (
        <View style={styles.ring} accessibilityLabel={`Свободно ${share}% баланса`}>
            <Svg width={56} height={56} style={styles.ringSvg}>
                <Circle cx={28} cy={28} r={radius} stroke="rgba(255,255,255,0.16)" strokeWidth={7} fill="none" />
                <Circle cx={28} cy={28} r={radius} stroke={colors.lime} strokeWidth={7} fill="none" strokeLinecap="round"
                    strokeDasharray={`${(length * share) / 100} ${length}`} transform="rotate(-90 28 28)" />
            </Svg>
            <Text style={styles.ringText}>{share}%</Text>
        </View>
    );
}

export default function Overview({ data, account, onOpen, onOperation, onSheet, autopay, onApprove, onCancelAutopay, onClock }) {
    const styles = useStyles();
    const colors = useColors();
    const funds = freeFunds(data, account);
    const { summary } = data;
    const balance = account.available_balance_minor;
    const share = balance > 0 ? Math.max(0, Math.min(100, Math.round((funds.free / balance) * 100))) : 0;
    return (
        <>
            <DemoClock today={data.company.business_date} onClock={onClock} />
            <View style={styles.hero}>
                <View>
                    <Text style={styles.heroLabel}>Доступно · {account.name}</Text>
                    <Text style={styles.heroNumber} selectable>{accountNumber(account.number)}</Text>
                    <Text style={styles.balanceValue} adjustsFontSizeToFit numberOfLines={1}>{formatMoney(balance)}</Text>
                    {account.held_minor ? <Text style={styles.heroLabel}>Заморожено {formatMoney(account.held_minor)} — банк удерживает до проведения</Text> : null}
                </View>
                <View style={styles.free}>
                    <View style={{ flex: 1 }}>
                        <Text style={styles.freeLabel}>Свободно до {dateLabel(funds.periodEnd)}</Text>
                        <Text style={[styles.freeValue, funds.free < 0 && { color: colors.heroError }]} adjustsFontSizeToFit numberOfLines={1}>
                            {funds.free < 0 ? `Не хватает ${formatMoney(-funds.free)}` : formatMoney(funds.free)}
                        </Text>
                    </View>
                    <FreeRing share={share} />
                </View>
                <View style={styles.heroFooter}>
                    <Text style={styles.heroNote}>
                        {funds.dueCount ? `Обязательные −${formatMoney(funds.dueMinor)}` : 'Обязательных платежей нет'}
                    </Text>
                    {funds.expectedMinor ? <Text style={styles.heroNote}>Ожидается +{formatMoney(funds.expectedMinor)} — тратить после зачисления</Text> : null}
                </View>
            </View>

            <View style={styles.actions}>
                <ActionButton icon="send" title="Перевести" onPress={() => onSheet('transfer')} />
                <ActionButton icon="file-plus" title="Добавить платёж" onPress={() => onSheet('bill')} />
                <ActionButton icon="plus-circle" title="Новый счёт" onPress={() => onSheet('account')} />
            </View>

            <TaxPot bills={data.bills} balance={balance} onAdd={() => onSheet('bill')} />
            <CashForecast forecast={data.forecast} />


            {autopay ? <UpcomingPayments autopay={autopay} onApprove={onApprove} onCancel={onCancelAutopay} /> : null}

            <Card title="За месяц">
                <Metric label="Поступления" value={formatMoney(summary.incoming)} color={colors.success} />
                <Metric label="Списания" value={formatMoney(summary.outgoing)} />
                <Metric label="К оплате" value={formatMoney(summary.outstanding)} />
            </Card>

            <Card title="Последние операции" action="Вся история" onAction={() => onOpen('history')}>
                {data.transactions.length
                    ? data.transactions.slice(0, 5).map((entry) => <TransactionRow key={entry.id} entry={entry} onPress={onOperation} />)
                    : <Empty>На этом счёте пока нет операций.</Empty>}
            </Card>
        </>
    );
}

function TaxPot({ bills, balance, onAdd }) {
    const styles = useStyles();
    const openBills = bills.filter(unpaid);
    const tax = openBills.filter((bill) => bill.category === 'tax' && bill.amount_minor > bill.settled_minor)
        .sort((a, b) => a.due_date.localeCompare(b.due_date))[0];
    if (!tax) {
        return (
            <Card title="Налоговая копилка" action="Добавить" onAction={onAdd}>
                <Empty>Добавьте платёж категории «Налоги», чтобы отслеживать его покрытие.</Empty>
            </Card>
        );
    }

    const remaining = tax.amount_minor - tax.settled_minor;
    const otherDue = openBills
        .filter((bill) => bill.id !== tax.id && bill.due_date <= tax.due_date)
        .reduce((sum, bill) => sum + bill.amount_minor - bill.settled_minor, 0);
    const covered = Math.min(remaining, Math.max(0, balance - otherDue));
    const progress = 100 * covered / remaining;
    const coverage = `Покрыто остатком ${formatMoney(covered)} из ${formatMoney(remaining)}`;
    return (
        <Card title="Налоговая копилка">
            <Text style={styles.metricValue}>{coverage}</Text>
            <View accessible accessibilityRole="progressbar" accessibilityLabel="Покрытие налогового платежа"
                accessibilityValue={{ min: 0, max: 100, now: Math.floor(progress) }} style={styles.taxTrack}>
                <View style={[styles.taxFill, { width: `${progress}%` }]} />
            </View>
            <Text style={styles.metricLabel}>Срок оплаты · {dateLabel(tax.due_date)}</Text>
        </Card>
    );
}

function ActionButton({ icon, title, onPress }) {
    const styles = useStyles();
    const colors = useColors();
    return (
        <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.action, pressed && { opacity: 0.6 }]}>
            <Feather name={icon} size={20} color={colors.ink} />
            <Text style={styles.actionText} numberOfLines={2}>{title}</Text>
        </Pressable>
    );
}

function Metric({ label, value, color }) {
    const styles = useStyles();
    return (
        <View style={styles.metric}>
            <Text style={styles.metricLabel}>{label}</Text>
            <Text style={[styles.metricValue, color && { color }]}>{value}</Text>
        </View>
    );
}

const useStyles = themed((colors) => ({
    hero: { gap: 14, padding: 22, borderRadius: 32, marginBottom: 14, backgroundColor: colors.hero, borderWidth: 1, borderColor: colors.heroBorder,
        shadowColor: colors.shadow, shadowOpacity: 0.28, shadowRadius: 24, shadowOffset: { width: 0, height: 14 }, elevation: 6 },
    heroLabel: { color: colors.heroMuted, fontSize: 13, fontWeight: '600' },
    heroNumber: { color: colors.heroMuted, fontSize: 12, marginTop: 2, letterSpacing: 0.3 },
    actions: { flexDirection: 'row', gap: 10, marginBottom: 14 },
    action: { ...glass(colors, 20), flex: 1, alignItems: 'center', gap: 6, paddingVertical: 12, paddingHorizontal: 6 },
    actionText: { color: colors.ink, fontSize: 12, fontWeight: '700', textAlign: 'center' },
    balanceValue: { color: colors.heroInk, fontSize: 38, fontWeight: '800', marginTop: 2, letterSpacing: -1.4 },
    free: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 20,
        backgroundColor: colors.heroInset, borderWidth: 1, borderColor: colors.heroInsetBorder },
    freeLabel: { color: colors.heroLime, fontSize: 12, fontWeight: '600' },
    freeValue: { color: colors.lime, fontSize: 24, fontWeight: '800', letterSpacing: -0.7 },
    ring: { width: 56, height: 56, alignItems: 'center', justifyContent: 'center' },
    ringSvg: { position: 'absolute' },
    ringText: { color: colors.lime, fontSize: 12, fontWeight: '700' },
    heroFooter: { gap: 2 },
    heroNote: { color: colors.heroMuted, fontSize: 12 },
    taxTrack: { height: 8, marginVertical: 8, borderRadius: 4, backgroundColor: colors.line, overflow: 'hidden' },
    taxFill: { height: '100%', backgroundColor: colors.success },
    metric: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 8, borderTopWidth: 1, borderTopColor: colors.line },
    metricLabel: { color: colors.muted, fontSize: 15 },
    metricValue: { color: colors.ink, fontWeight: '700', fontSize: 15 },
}));
