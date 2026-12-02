import Feather from '@expo/vector-icons/Feather';
import { requireOptionalNativeModule } from 'expo';
import { useRef, useState } from 'react';
import { Modal, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Backdrop, glass, themed, useColors } from './theme';

// A guide to the whole app: one swipeable card per section. Example questions go straight to the assistant.
const steps = [
    {
        icon: 'compass', title: 'Добро пожаловать в ФинПилот',
        lead: 'ИИ-помощник для бизнес-счёта: считает, объясняет и готовит платежи. Деньги двигаются только после вашего подтверждения.',
        points: [
            ['message-circle', 'Пишите или говорите обычными словами — как бухгалтеру.'],
            ['help-circle', 'После любого ответа спросите «почему?»: помощник покажет данные, шаги и допущения.'],
            ['star', 'Тариф и пробный период — в правом верхнем углу.'],
        ],
    },
    {
        icon: 'grid', title: 'Обзор',
        lead: 'Главный экран: сколько денег есть, сколько можно потратить и что ждёт впереди.',
        points: [
            ['credit-card', 'Счета переключаются сверху, «+» открывает новый счёт.'],
            ['trending-up', 'Прогноз остатка и налоговая копилка: хватит ли на ближайший налог.'],
            ['send', 'Быстрые действия: перевести, добавить платёж, открыть счёт.'],
            ['clock', '«Дата демо» с кнопками «+1» и «+7» показывает, что будет через несколько дней.'],
        ],
    },
    {
        icon: 'cpu', title: 'Помощник',
        lead: 'Круглая лаймовая кнопка внизу. Чат и голосовой ввод: нажмите на микрофон и говорите.',
        points: [
            ['bar-chart-2', 'Баланс, расходы, поступления, поиск операций.'],
            ['shuffle', '«А что если…» — проверка покупки или задержки поступления до того, как решать.'],
            ['edit-3', 'Подготовка платежа по номеру счёта или документа.'],
        ],
        examples: ['Хватит ли денег до конца месяца?', 'А что если купить оборудование за 250 000 BYN?', 'Какие счета к оплате?'],
    },
    {
        icon: 'shield', title: 'Платежи и подтверждение',
        lead: 'Помощник только готовит черновик. Платёж уходит в банк, когда вы подтвердите его сами.',
        points: [
            ['file-text', 'Вкладка «Платежи»: счета к оплате, поручения, перевод по номеру счёта.'],
            ['check-circle', '«Подтвердить платёж» — цифровой подписью с PIN или кодом из SMS.'],
            ['x-circle', '«Отменить» — черновик не уходит, деньги не списываются.'],
        ],
        examples: ['Какие счета к оплате?'],
    },
    {
        icon: 'calendar', title: 'Календарь и автоплатежи',
        lead: 'Все сроки на одном экране: обязательные платежи, ожидаемые поступления и проведённые операции.',
        points: [
            ['repeat', 'Регулярные платежи из выписки можно запланировать на следующий месяц.'],
            ['bell', 'Напоминания за неделю, за день и в день платежа.'],
            ['zap', 'Автоплатёж проводится в срок только после вашего одобрения.'],
        ],
        examples: ['Какие регулярные расходы запланировать на следующий месяц?'],
    },
    {
        icon: 'clock', title: 'Операции',
        lead: 'Полная выписка: нажмите на операцию, чтобы увидеть детали и способ подтверждения.',
        points: [
            ['download', 'Выгрузка выписки в Excel — на тарифах Pro и Max.'],
            ['search', 'Найти платёж быстрее через помощника: по сумме, дате или получателю.'],
        ],
        examples: ['Найди последний платёж'],
    },
    {
        icon: 'lock', title: 'Ваши данные под защитой',
        lead: 'Запросы понимает модель на сервере ФинПилота. Перед любой моделью, даже локальной, текст обезличивается.',
        points: [
            ['user-x', 'ФИО, адреса, телефоны, карты, паспорта, счета, суммы и названия компаний заменяются метками.'],
            ['mic-off', 'Голос распознаётся только локально и никуда не отправляется.'],
            ['file', 'Каждое действие с деньгами записывается в журнал аудита.'],
        ],
    },
];

// Shown once on the first launch; the flag lives in the phone's secure store, or in the browser on the web.
const seenKey = 'finpilot.guide-seen';
export async function guideSeen() {
    try {
        if (requireOptionalNativeModule('ExpoSecureStore')) return Boolean(await (await import('expo-secure-store')).getItemAsync(seenKey));
        return Boolean(globalThis.localStorage?.getItem(seenKey));
    } catch {
        return true;
    }
}
export async function markGuideSeen() {
    try {
        if (requireOptionalNativeModule('ExpoSecureStore')) await (await import('expo-secure-store')).setItemAsync(seenKey, '1');
        else globalThis.localStorage?.setItem(seenKey, '1');
    } catch {
        // Not remembered: the guide opens once more next time, which is harmless.
    }
}

export default function GuideSheet({ onClose, onAsk }) {
    const styles = useStyles();
    const colors = useColors();
    const insets = useSafeAreaInsets();
    const { width } = useWindowDimensions();
    const pager = useRef(null);
    const [page, setPage] = useState(0);
    const last = page === steps.length - 1;
    const go = (index) => {
        pager.current?.scrollTo({ x: index * width, animated: true });
        setPage(index);
    };

    return (
        <Modal animationType="fade" visible onRequestClose={onClose}>
            <View style={[styles.screen, { paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16 }]}>
                <Backdrop />
                <View style={styles.top}>
                    <Text style={styles.counter}>{page + 1} из {steps.length}</Text>
                    <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Закрыть инструкцию">
                        <Text style={styles.skip}>{last ? 'Закрыть' : 'Пропустить'}</Text>
                    </Pressable>
                </View>
                <ScrollView ref={pager} horizontal pagingEnabled showsHorizontalScrollIndicator={false} style={styles.pager}
                    onMomentumScrollEnd={(event) => setPage(Math.round(event.nativeEvent.contentOffset.x / width))}>
                    {steps.map((step) => (
                        <ScrollView key={step.title} style={{ width }} contentContainerStyle={styles.page}>
                            <View style={styles.badge}><Feather name={step.icon} size={34} color={colors.onLime} /></View>
                            <Text style={styles.title}>{step.title}</Text>
                            <Text style={styles.lead}>{step.lead}</Text>
                            <View style={styles.card}>
                                {step.points.map(([icon, text]) => (
                                    <View key={text} style={styles.point}>
                                        <View style={styles.pointIcon}><Feather name={icon} size={16} color={colors.ink} /></View>
                                        <Text style={styles.pointText}>{text}</Text>
                                    </View>
                                ))}
                            </View>
                            {step.examples ? (
                                <View style={styles.examples}>
                                    <Text style={styles.examplesTitle}>Попробуйте спросить</Text>
                                    {step.examples.map((example) => (
                                        <Pressable key={example} style={({ pressed }) => [styles.example, pressed && { opacity: 0.6 }]}
                                            onPress={() => onAsk(example)} accessibilityRole="button">
                                            <Text style={styles.exampleText}>{example}</Text>
                                            <Feather name="arrow-up-right" size={16} color={colors.ink} />
                                        </Pressable>
                                    ))}
                                </View>
                            ) : null}
                        </ScrollView>
                    ))}
                </ScrollView>
                <View style={styles.bottom}>
                    <View style={styles.dots}>
                        {steps.map((step, index) => (
                            <Pressable key={step.title} onPress={() => go(index)} hitSlop={6} accessibilityLabel={`Шаг ${index + 1}: ${step.title}`}>
                                <View style={[styles.dot, index === page && styles.dotActive]} />
                            </Pressable>
                        ))}
                    </View>
                    <View style={styles.actions}>
                        {page > 0 ? (
                            <Pressable style={({ pressed }) => [styles.back, pressed && { opacity: 0.6 }]} onPress={() => go(page - 1)}
                                accessibilityRole="button" accessibilityLabel="Назад">
                                <Feather name="arrow-left" size={20} color={colors.ink} />
                            </Pressable>
                        ) : null}
                        <Pressable style={({ pressed }) => [styles.next, pressed && { opacity: 0.8 }]} onPress={() => (last ? onClose() : go(page + 1))}
                            accessibilityRole="button">
                            <Text style={styles.nextText}>{last ? 'Начать работу' : 'Далее'}</Text>
                        </Pressable>
                    </View>
                </View>
            </View>
        </Modal>
    );
}

const useStyles = themed((colors) => ({
    screen: { flex: 1, backgroundColor: colors.bg },
    top: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 20, paddingVertical: 8 },
    counter: { color: colors.muted, fontWeight: '600' },
    skip: { color: colors.ink, fontWeight: '700' },
    pager: { flex: 1 },
    page: { paddingHorizontal: 20, paddingTop: 16, paddingBottom: 24, gap: 14 },
    badge: { width: 72, height: 72, borderRadius: 24, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center', marginBottom: 4 },
    title: { fontSize: 28, fontWeight: '800', color: colors.ink, letterSpacing: -0.6 },
    lead: { fontSize: 16, lineHeight: 23, color: colors.muted },
    card: { ...glass(colors, 22), padding: 16, gap: 14 },
    point: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
    pointIcon: { width: 32, height: 32, borderRadius: 10, backgroundColor: colors.avatar, alignItems: 'center', justifyContent: 'center' },
    pointText: { flex: 1, fontSize: 15, lineHeight: 21, color: colors.ink, paddingTop: 5 },
    examples: { gap: 8 },
    examplesTitle: { color: colors.muted, fontWeight: '700', fontSize: 13, textTransform: 'uppercase', letterSpacing: 0.6 },
    example: { ...glass(colors, 16), flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 14, paddingVertical: 12 },
    exampleText: { flex: 1, color: colors.ink, fontWeight: '600' },
    bottom: { paddingHorizontal: 20, gap: 16 },
    dots: { flexDirection: 'row', justifyContent: 'center', gap: 6 },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.line },
    dotActive: { width: 22, backgroundColor: colors.ink },
    actions: { flexDirection: 'row', gap: 10 },
    back: { ...glass(colors, 999), width: 54, height: 54, alignItems: 'center', justifyContent: 'center' },
    next: { flex: 1, height: 54, borderRadius: 999, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
    nextText: { color: colors.onLime, fontWeight: '800', fontSize: 16 },
}));
