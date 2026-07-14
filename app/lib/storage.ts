// Settings persistence (the reference's shape): SecureStore on native,
// localStorage on web — the token survives the process either way.
// recall() is synchronous, so only web restores here; native restores
// async in App's boot effect.
import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

export const remember = (key: string, value: string): void => {
    try {
        if (Platform.OS === 'web') {
            if (typeof localStorage !== 'undefined') localStorage.setItem(key, value);
        } else if (value.length === 0) {
            void SecureStore.deleteItemAsync(key);
        } else {
            void SecureStore.setItemAsync(key, value);
        }
    } catch {
        /* storage may be unavailable; state still works */
    }
};

export const recall = (key: string, fallback: string): string => {
    try {
        if (typeof localStorage !== 'undefined') return localStorage.getItem(key) ?? fallback;
    } catch {
        /* ignore */
    }
    return fallback; // native restores async in the boot effect
};
