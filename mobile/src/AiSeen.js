import Feather from '@expo/vector-icons/Feather';
import { useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { themed, useColors } from './theme';

const purposes = { intent: 'разбор запроса', reply: 'ответ своими словами' };

// Where a request to the model went and what was hidden in it, in the words of the audit entry.
export function aiWhere({ provider, purpose, masked, left_server: leftServer }) {
    const place = leftServer ? `${provider}, внешний сервис` : `${provider} на этом компьютере`;
    const hidden = masked ? `скрыто данных: ${masked}` : 'личных данных нет';
    return `${place} · ${purposes[purpose] ?? purpose} · ${hidden}`;
}

// Under an assistant's answer: the masked text the model got. Closed by default, so the chat stays short.
export default function AiSeen({ requests, onJournal }) {
    const styles = useStyles();
    const colors = useColors();
    const [open, setOpen] = useState(false);
    const outside = requests.some(({ left_server: leftServer }) => leftServer);
    return (
        <View style={styles.box}>
            <Pressable onPress={() => setOpen(!open)} style={styles.toggle} accessibilityRole="button" accessibilityState={{ expanded: open }} hitSlop={6}>
                <Feather name={outside ? 'cloud' : 'shield'} size={14} color={outside ? colors.warning : colors.success} />
                <Text style={styles.toggleText}>Что увидел ИИ</Text>
                <Feather name={open ? 'chevron-up' : 'chevron-down'} size={14} color={colors.muted} />
            </Pressable>
            {open ? (
                <View style={styles.body}>
                    {requests.map((request, index) => (
                        <View key={index} style={styles.item}>
                            <Text style={styles.text} selectable>{request.text}</Text>
                            <Text style={[styles.meta, request.left_server && { color: colors.warning }]}>{aiWhere(request)}</Text>
                        </View>
                    ))}
                    <Text style={styles.hint}>Имена, суммы, счета и документы заменены метками до передачи модели. Настоящие значения остаются на сервере.</Text>
                    {onJournal ? (
                        <Pressable onPress={onJournal} accessibilityRole="button" hitSlop={6}>
                            <Text style={styles.link}>Весь журнал ИИ</Text>
                        </Pressable>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}

const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

const useStyles = themed((colors) => ({
    box: { alignSelf: 'flex-start', maxWidth: '88%', marginTop: 4, marginLeft: 6 },
    toggle: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 2 },
    toggleText: { color: colors.muted, fontSize: 12, fontWeight: '600' },
    body: { marginTop: 6, gap: 8, borderLeftWidth: 2, borderLeftColor: colors.line, paddingLeft: 10 },
    item: { gap: 2 },
    text: { fontFamily: mono, fontSize: 12, lineHeight: 18, color: colors.ink },
    meta: { fontSize: 11, color: colors.success },
    hint: { fontSize: 11, lineHeight: 16, color: colors.muted },
    link: { fontSize: 12, fontWeight: '600', color: colors.ink, textDecorationLine: 'underline' },
}));
