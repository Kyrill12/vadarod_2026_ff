import Feather from '@expo/vector-icons/Feather';
import { requireOptionalNativeModule } from 'expo';
import { lazy, Suspense, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import AiSeen from '../AiSeen';
import ChatCard from '../ChatCard';
import { OrderCard } from '../ui';
import { glass, themed, useColors } from '../theme';

// The reason is shown on screen, so a phone without voice says which module or load step failed.
function voiceUnavailable(reason) {
    console.warn(`Голосовой ввод недоступен: ${reason}`);
    return function VoiceUnavailable() {
        const styles = useStyles();
        return <Text style={styles.note}>Голосовой ввод недоступен: {reason}</Text>;
    };
}

const VoiceCommand = lazy(async () => {
    const missing = ['ExpoAudio', 'ExpoSpeech', 'FileSystem'].filter((name) => !requireOptionalNativeModule(name));
    if (missing.length) return { default: voiceUnavailable(`в сборке нет модулей ${missing.join(', ')}`) };
    return import('../VoiceCommand').catch((problem) => ({ default: voiceUnavailable(`не загрузился компонент записи (${problem?.message ?? problem})`) }));
});

const prompts = [
    ['А что если?', 'А что если сегодня купить оборудование за 250 000 BYN и оставить резерв 100 000 BYN?'],
    ['Баланс', 'Покажи баланс'],
    ['Свободные деньги', 'Сколько я могу потратить?'],
    ['Хватит ли денег', 'Хватит ли денег до конца месяца?'],
    ['Найти платёж', 'Найди последний платёж'],
    ['Почему?', 'Почему ты так решил?'],
    ['Счета к оплате', 'Какие счета к оплате?'],
    ['Поступления', 'Какие поступления ожидаются?'],
    ['Регулярные платежи', 'Какие регулярные расходы запланировать на следующий месяц?'],
    ['Повторить платёж', 'Повтори последний платёж'],
];

export default function Assistant({ account, messages, orders, tariff, pending, onSend, onOrderAction, onOpen, onPlans }) {
    const styles = useStyles();
    const colors = useColors();
    const [text, setText] = useState('');
    const list = useRef(null);

    function submit(value = text) {
        const message = value.trim();
        if (!message || pending) return;
        setText('');
        onSend(message);
    }

    return (
        <View style={styles.screen}>
            <ScrollView ref={list} style={styles.list} contentContainerStyle={styles.listContent}
                onContentSizeChange={() => list.current?.scrollToEnd({ animated: true })} keyboardShouldPersistTaps="handled">
                <Text style={styles.context}>Счёт: {account.name}</Text>
                {messages.map((message) => (
                    <View key={message.id} style={message.sender === 'user' ? styles.userWrap : styles.botWrap}>
                        <View style={[styles.bubble, message.sender === 'user' ? styles.user : styles.bot]}>
                            <Text style={message.sender === 'user' ? styles.userText : styles.botText}>{message.text}</Text>
                        </View>
                        {message.ai?.length ? <AiSeen requests={message.ai} onJournal={() => onOpen('ai')} /> : null}
                        {message.card ? <ChatCard card={message.card} onPrompt={submit} onOpen={onOpen} /> : null}
                        {/* The card follows the payment's current status: it may have been confirmed or declined elsewhere since. */}
                        {message.order ? <OrderCard order={orders?.find(({ id }) => id === message.order.id) ?? message.order} onAction={onOrderAction} /> : null}
                    </View>
                ))}
            </ScrollView>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.prompts}
                contentContainerStyle={styles.promptsContent} keyboardShouldPersistTaps="handled">
                {prompts.map(([label, prompt]) => (
                    <Pressable key={label} style={({ pressed }) => [styles.chip, pressed && { opacity: 0.6 }]}
                        onPress={() => submit(prompt)} disabled={pending}>
                        <Text style={styles.chipText}>{label}</Text>
                    </Pressable>
                ))}
            </ScrollView>
            {Platform.OS !== 'web' ? (
                <Suspense fallback={null}><VoiceCommand key={account.id} disabled={pending} onSend={onSend} /></Suspense>
            ) : null}
            <View style={styles.composer}>
                <TextInput style={styles.input} value={text} onChangeText={setText} placeholder="Напишите сообщение…"
                    placeholderTextColor={colors.muted} maxLength={800} returnKeyType="send" onSubmitEditing={() => submit()}
                    submitBehavior="submit" />
                <Pressable style={[styles.send, (!text.trim() || pending) && { opacity: 0.4 }]} onPress={() => submit()}
                    disabled={!text.trim() || pending} accessibilityLabel="Отправить сообщение">
                    <Feather name="send" size={20} color={colors.onLime} />
                </Pressable>
            </View>
            {tariff ? (
                <Pressable onPress={onPlans} accessibilityRole="button" hitSlop={6}>
                    <Text style={[styles.note, !tariff.remaining && { color: colors.error }]}>
                        {tariff.plan.name}: осталось {tariff.remaining} из {tariff.limit} запросов на неделе
                    </Text>
                </Pressable>
            ) : null}
        </View>
    );
}

const useStyles = themed((colors) => ({
    screen: { flex: 1 },
    list: { flex: 1 },
    listContent: { padding: 16, gap: 10 },
    context: { alignSelf: 'center', color: colors.muted, fontSize: 12, marginBottom: 4 },
    botWrap: { alignItems: 'stretch' },
    userWrap: { alignItems: 'flex-end' },
    bubble: { borderRadius: 18, paddingHorizontal: 14, paddingVertical: 10, maxWidth: '88%' },
    bot: { ...glass(colors, 20), alignSelf: 'flex-start' },
    user: { backgroundColor: colors.hero, borderWidth: 1, borderColor: colors.heroBorder },
    botText: { color: colors.ink, fontSize: 15, lineHeight: 21 },
    userText: { color: colors.heroInk, fontSize: 15, lineHeight: 21 },
    prompts: { flexGrow: 0 },
    promptsContent: { paddingHorizontal: 16, gap: 8, paddingBottom: 8 },
    chip: { borderRadius: 999, borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.surface, paddingHorizontal: 14, paddingVertical: 9 },
    chipText: { color: colors.ink, fontWeight: '600', fontSize: 13 },
    composer: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, alignItems: 'center' },
    input: { flex: 1, minHeight: 46, borderRadius: 999, borderWidth: 1, borderColor: colors.surfaceBorder, backgroundColor: colors.field, paddingHorizontal: 14, fontSize: 16, color: colors.ink },
    send: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
    note: { color: colors.muted, fontSize: 12, textAlign: 'center', paddingVertical: 6 },
}));
