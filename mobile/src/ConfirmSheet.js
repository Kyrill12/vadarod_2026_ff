import Feather from '@expo/vector-icons/Feather';
import { requireOptionalNativeModule } from 'expo';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { api, post } from './api';
import { dateLabel, formatMoney } from './format';
import { Button } from './ui';
import { themed, useColors } from './theme';

// The incoming SMS is simulated: the server returns its text and the sheet shows it like a phone notification.
function IncomingSms({ sms }) {
    const styles = useStyles();
    return (
        <View style={styles.sms}>
            <View style={styles.smsHead}>
                <Feather name="message-square" size={14} color="#c4cfe0" />
                <Text style={styles.smsMeta}>SMS · {sms.to} · сейчас</Text>
            </View>
            <Text style={styles.smsText}>{sms.text}</Text>
        </View>
    );
}

function DigitsInput({ value, onChange, onSubmit, secret, autoFocus = true }) {
    const styles = useStyles();
    const colors = useColors();
    return (
        <TextInput style={styles.code} value={value} onChangeText={(text) => onChange(text.replace(/\D/g, '').slice(0, 6))}
            placeholder="••••••" placeholderTextColor={colors.muted} keyboardType="number-pad" maxLength={6}
            secureTextEntry={secret} textContentType={secret ? 'none' : 'oneTimeCode'} autoComplete={secret ? 'off' : 'sms-otp'}
            autoFocus={autoFocus} onSubmitEditing={onSubmit} />
    );
}

// Confirms a draft either with a digital signature unlocked by the signing PIN or with an SMS code.
// With executeOn the same confirmation approves an autopayment the server makes on that date.
export default function ConfirmSheet({ order, accountId, executeOn = null, itemId = null, onClose, onDone }) {
    const styles = useStyles();
    const colors = useColors();
    const scope = { accountId, ...(executeOn && { executeOn }) };
    const finish = (proof) => post(`/api/orders/${order.id}/${executeOn ? 'approve' : 'confirm'}`, { ...scope, ...(itemId && { itemId }), ...proof });
    const [signing, setSigning] = useState(null);
    const [challenge, setChallenge] = useState(null);
    const [hasKey, setHasKey] = useState(false);
    const [bound, setBound] = useState(null);
    const [step, setStep] = useState('choose');
    const [pin, setPin] = useState('');
    const [pinRepeat, setPinRepeat] = useState('');
    const [sms, setSms] = useState(null);
    const [code, setCode] = useState('');
    const [error, setError] = useState(null);
    const [busy, setBusy] = useState(false);

    const loadChallenge = useCallback(async () => {
        setChallenge(await post(`/api/orders/${order.id}/challenge`, { accountId, ...(executeOn && { executeOn }) }));
    }, [accountId, executeOn, order.id]);

    useEffect(() => {
        let active = true;
        if (Platform.OS !== 'web' && ['ExpoCrypto', 'ExpoCryptoAES', 'ExpoSecureStore'].every(requireOptionalNativeModule)) {
            import('./signing').then(async (module) => {
                const identity = await module.deviceIdentity();
                if (!active) return;
                setHasKey(Boolean(identity));
                setSigning(module);
                // Tells the user up front whether this signature needs the binding SMS or only the PIN.
                if (identity) {
                    api(`/api/devices/${identity.deviceId}`).then(({ status }) => active && setBound(status === 'active')).catch(() => {});
                }
                await loadChallenge().catch((problem) => active && setError(problem.message));
            }).catch(() => {
                // Expo Go builds can omit the native modules needed for the signing key.
                if (active) setSigning(null);
            });
        }
        return () => { active = false; };
    }, [loadChallenge]);

    async function run(task) {
        setBusy(true);
        setError(null);
        try {
            await task();
        } catch (problem) {
            setError(problem.message);
            if (problem.code === 'no_key') {
                setHasKey(false);
                setPin('');
                setStep('choose');
            }
            // Every signature attempt spends the one-time challenge, so fetch a fresh one for the next try.
            if (signing) loadChallenge().catch(() => {});
        } finally {
            setBusy(false);
        }
    }

    // The server trusts a new key only after the code sent by SMS is entered on this phone.
    async function bindDevice(identity) {
        const result = await post('/api/devices/register', { ...identity, name: signing.deviceName });
        setSms(result.sms);
        setCode('');
        setStep('bind');
    }

    async function signAndConfirm(signingPin) {
        const { signature, deviceId } = await signing.signText(challenge.text, signingPin);
        try {
            onDone(await finish({ method: 'signature', deviceId, challengeId: challenge.challengeId, signature }));
        } catch (problem) {
            if (problem.code !== 'device_unknown') throw problem;
            await bindDevice(await signing.deviceIdentity());
        }
    }

    const sign = () => run(async () => {
        const identity = await signing.deviceIdentity();
        const { status } = await api(`/api/devices/${identity.deviceId}`);
        if (status === 'active') await signAndConfirm(pin);
        else await bindDevice(identity);
    });

    const setUp = () => run(async () => {
        if (!signing.pinPattern.test(pin)) throw new Error('PIN подписи — 6 цифр.');
        if (pin !== pinRepeat) throw new Error('PIN-коды не совпадают.');
        const identity = await signing.createKey(pin);
        setHasKey(true);
        await bindDevice(identity);
    });

    const bind = () => run(async () => {
        const { deviceId } = await signing.deviceIdentity();
        await post('/api/devices/verify', { deviceId, code });
        setSms(null);
        setStep('choose');
        await signAndConfirm(pin);
    });

    const requestSms = () => run(async () => {
        const result = await post(`/api/orders/${order.id}/sms`, scope);
        setSms(result.sms ?? null);
        setCode('');
        setStep('sms');
    });

    const confirmSms = () => run(async () => {
        onDone(await finish({ method: 'sms', code }));
    });

    const startSetup = () => {
        setPin('');
        setPinRepeat('');
        setError(null);
        setStep('setup');
    };

    return (
        <Modal transparent animationType="slide" visible onRequestClose={onClose}>
            <View style={styles.backdrop}>
                <View style={styles.sheet}>
                    <View style={styles.head}>
                        <Text style={styles.title}>{executeOn ? 'Подтверждение автоплатежа' : 'Подтверждение платежа'}</Text>
                        <Pressable onPress={onClose} hitSlop={12} accessibilityLabel="Закрыть"><Feather name="x" size={22} color={colors.ink} /></Pressable>
                    </View>
                    <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
                        <View style={styles.summary}>
                            <Text style={styles.amount}>{formatMoney(order.amount_minor)}</Text>
                            <Text style={styles.payee}>{order.counterparty_name}{order.document_ref ? ` · ${order.document_ref}` : ''}</Text>
                            {executeOn ? <Text style={styles.payee}>Будет проведён автоматически {dateLabel(executeOn)}, если в этот день хватит денег</Text> : null}
                        </View>

                        {step === 'choose' ? (
                            <>
                                {signing ? (
                                    <>
                                        <Text style={styles.label}>Что будет подписано</Text>
                                        {challenge ? <Text style={styles.signed}>{challenge.text}</Text> : <ActivityIndicator color={colors.ink} />}
                                    </>
                                ) : null}
                                {signing && hasKey ? (
                                    <>
                                        <Text style={styles.label}>PIN подписи</Text>
                                        <DigitsInput value={pin} onChange={setPin} onSubmit={sign} secret autoFocus={false} />
                                        <Button title="Подписать платёж" onPress={sign} disabled={!challenge || !signing.pinPattern.test(pin) || busy} />
                                        {bound === null ? null : (
                                            <Text style={styles.hint}>{bound
                                                ? 'Телефон уже привязан к подписи: нужен только PIN, SMS не придёт. Пароль от iPhone не запрашивается.'
                                                : 'Этот сервер ещё не знает телефон: после PIN придёт SMS с кодом привязки (покажу её здесь).'}</Text>
                                        )}
                                    </>
                                ) : null}
                                {signing && !hasKey ? (
                                    <>
                                        <Button title="Подключить цифровую подпись" onPress={startSetup} disabled={busy} />
                                        <Text style={styles.hint}>Ключ подписи создаётся на этом телефоне и защищается вашим PIN.</Text>
                                    </>
                                ) : null}
                                {!signing ? <Text style={styles.hint}>Для подтверждения используйте код из SMS.</Text> : null}
                                <Button title="Получить код по SMS" kind={signing ? 'secondary' : 'primary'}
                                    onPress={requestSms} disabled={busy} />
                            </>
                        ) : null}

                        {step === 'setup' ? (
                            <>
                                <Text style={styles.label}>Придумайте PIN подписи из 6 цифр</Text>
                                <DigitsInput value={pin} onChange={setPin} secret />
                                <Text style={styles.label}>Повторите PIN</Text>
                                <DigitsInput value={pinRepeat} onChange={setPinRepeat} onSubmit={setUp} secret autoFocus={false} />
                                <Text style={styles.hint}>PIN знаете только вы: без него ключ не открыть. После 5 ошибок ключ удаляется.</Text>
                                <Button title="Создать ключ и привязать телефон" onPress={setUp} disabled={pin.length !== 6 || pinRepeat.length !== 6 || busy} />
                                <Button title="Назад" kind="secondary" onPress={() => setStep('choose')} disabled={busy} />
                            </>
                        ) : null}

                        {step === 'sms' || step === 'bind' ? (
                            <>
                                {sms ? <IncomingSms sms={sms} /> : null}
                                <Text style={styles.label}>{step === 'bind'
                                    ? `Привязка «${signing.deviceName}» к подписи платежей: введите код из SMS`
                                    : 'Введите код из SMS'}</Text>
                                <DigitsInput value={code} onChange={setCode} onSubmit={step === 'bind' ? bind : confirmSms} />
                                <Button title={step === 'bind' ? 'Привязать и подписать' : 'Подтвердить платёж'}
                                    onPress={step === 'bind' ? bind : confirmSms} disabled={code.length !== 6 || busy} />
                                <Button title="Отправить код ещё раз" kind="secondary"
                                    onPress={step === 'bind' ? () => run(async () => bindDevice(await signing.deviceIdentity())) : requestSms} disabled={busy} />
                            </>
                        ) : null}

                        {error ? <Text style={styles.error}>{error}</Text> : null}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const useStyles = themed((colors) => ({
    backdrop: { flex: 1, backgroundColor: colors.overlay, justifyContent: 'flex-end' },
    sheet: { backgroundColor: colors.sheet, borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: '92%', paddingBottom: 24 },
    head: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 18, paddingBottom: 8 },
    title: { fontSize: 18, fontWeight: '800', color: colors.ink },
    body: { paddingHorizontal: 18, gap: 12, paddingBottom: 12 },
    summary: { backgroundColor: colors.hero, borderRadius: 22, padding: 18, borderWidth: 1, borderColor: colors.heroBorder },
    amount: { color: colors.heroInk, fontSize: 28, fontWeight: '800', letterSpacing: -0.5 },
    payee: { color: colors.heroMuted, marginTop: 4 },
    label: { color: colors.muted, fontWeight: '600' },
    signed: { fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }), fontSize: 12, lineHeight: 18,
        color: colors.ink, backgroundColor: colors.field, borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12 },
    hint: { color: colors.muted, fontSize: 13, textAlign: 'center' },
    sms: { backgroundColor: '#1f2b40', borderRadius: 16, padding: 12, gap: 6 },
    smsHead: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    smsMeta: { color: '#c4cfe0', fontSize: 12 },
    smsText: { color: '#ffffff', fontSize: 15, lineHeight: 21 },
    code: { backgroundColor: colors.field, borderWidth: 1, borderColor: colors.line, borderRadius: 14, fontSize: 28, letterSpacing: 10,
        textAlign: 'center', paddingVertical: 12, color: colors.ink, fontWeight: '700' },
    error: { color: colors.error, textAlign: 'center' },
}));
