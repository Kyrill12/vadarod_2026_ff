import Feather from '@expo/vector-icons/Feather';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import { api } from './api';
import { Sheet } from './Sheet';
import { themed, useColors } from './theme';

// The organisers' clients with accounts; choosing one opens its first account.
export default function ClientSheet({ current, onChoose, onClose }) {
    const styles = useStyles();
    const colors = useColors();
    const [clients, setClients] = useState(null);
    const [error, setError] = useState(null);

    useEffect(() => {
        let active = true;
        api('/api/clients').then((result) => active && setClients(result.clients)).catch((problem) => active && setError(problem.message));
        return () => { active = false; };
    }, []);

    return (
        <Sheet title="Клиент" onClose={onClose}>
            {error ? <Text style={styles.error}>{error}</Text> : null}
            {!clients && !error ? <ActivityIndicator color={colors.ink} /> : null}
            {(clients ?? []).map((client) => {
                const selected = client.id === current;
                return (
                    <Pressable key={client.id} onPress={() => onChoose(client)} accessibilityRole="button" accessibilityState={{ selected }}
                        style={({ pressed }) => [styles.row, selected && styles.rowActive, pressed && { opacity: 0.6 }]}>
                        <View style={styles.avatar}>
                            <Feather name={client.name.startsWith('ИП') ? 'user' : 'briefcase'} size={18} color={colors.ink} />
                        </View>
                        <View style={styles.copy}>
                            <Text style={styles.name} numberOfLines={1}>{client.name}</Text>
                            <Text style={styles.meta}>{client.accounts === 1 ? '1 счёт' : `${client.accounts} ${client.accounts < 5 ? 'счёта' : 'счетов'}`}</Text>
                        </View>
                        {selected ? <Feather name="check" size={20} color={colors.ink} /> : null}
                    </Pressable>
                );
            })}
        </Sheet>
    );
}

const useStyles = themed((colors) => ({
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 18, borderWidth: 1, borderColor: colors.surfaceBorder,
        backgroundColor: colors.surface },
    rowActive: { borderColor: colors.ink },
    avatar: { width: 38, height: 38, borderRadius: 12, backgroundColor: colors.avatar, alignItems: 'center', justifyContent: 'center' },
    copy: { flex: 1 },
    name: { color: colors.ink, fontWeight: '700', fontSize: 15 },
    meta: { color: colors.muted, fontSize: 13, marginTop: 2 },
    error: { color: colors.error, textAlign: 'center' },
}));
