import { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import { aiWhere } from './AiSeen';
import { api } from './api';
import { Sheet } from './Sheet';
import { themed, useColors } from './theme';

// Every request to a model from the audit trail: what it got, where it went. Shows at a glance that nothing left the computer.
export default function AiJournalSheet({ onClose }) {
    const styles = useStyles();
    const colors = useColors();
    const [entries, setEntries] = useState(null);
    const [error, setError] = useState(null);

    useEffect(() => {
        let active = true;
        api('/api/audit?limit=500')
            .then((result) => active && setEntries(result.entries.filter(({ type }) => type === 'ai_request')))
            .catch((problem) => active && setError(problem.message));
        return () => { active = false; };
    }, []);

    const outside = entries?.filter(({ left_server: leftServer }) => leftServer).length ?? 0;
    const masked = entries?.reduce((sum, entry) => sum + (entry.masked ?? 0), 0) ?? 0;
    return (
        <Sheet title="Журнал ИИ" onClose={onClose}>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {!entries && !error ? <ActivityIndicator color={colors.ink} /> : null}
            {entries ? (
                <View style={[styles.summary, outside && styles.summaryWarn]}>
                    <Text style={styles.summaryTitle}>
                        {!entries.length ? 'К модели ещё не обращались' : outside ? `Наружу ушло обращений: ${outside} из ${entries.length}` : `Все ${entries.length} обращений — на этом компьютере`}
                    </Text>
                    <Text style={styles.summaryText}>
                        Модель получает только обезличенный текст: имена, суммы, счета и документы заменены метками. Скрыто значений: {masked}.
                    </Text>
                </View>
            ) : null}
            {(entries ?? []).map((entry) => (
                <View key={entry.id} style={styles.row}>
                    <Text style={styles.time}>{new Date(entry.at).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</Text>
                    <Text style={styles.text} selectable>{entry.text}</Text>
                    <Text style={[styles.meta, entry.left_server && { color: colors.warning }]}>{aiWhere(entry)}</Text>
                </View>
            ))}
        </Sheet>
    );
}

const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

const useStyles = themed((colors) => ({
    error: { color: colors.error },
    summary: { backgroundColor: colors.successBg, borderRadius: 14, padding: 14, gap: 4, marginBottom: 6 },
    summaryWarn: { backgroundColor: colors.warningBg },
    summaryTitle: { color: colors.ink, fontSize: 15, fontWeight: '700' },
    summaryText: { color: colors.muted, fontSize: 13, lineHeight: 18 },
    row: { paddingVertical: 10, borderTopWidth: 1, borderTopColor: colors.line, gap: 3 },
    time: { color: colors.muted, fontSize: 11 },
    text: { fontFamily: mono, fontSize: 12, lineHeight: 18, color: colors.ink },
    meta: { fontSize: 11, color: colors.success },
}));
