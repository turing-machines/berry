// The typing indicator — the machine's presence between the send and
// the first token: a quiet three-dot bubble on the machine's side of
// the feed, the affordance every chat reader already knows. It rides
// the feed as the list's footer (ChatFeed), so the landing loop keeps
// it in view exactly like any new content.
//
// Two disciplines make it production-grade rather than a blinking gif:
//   - APPEAR DELAY. The wire's boundary→park seam is milliseconds wide;
//     an indicator that mounts instantly flashes once per answered line
//     (measured on the settle path). It renders nothing until the same
//     working stretch survives the delay — a real wait shows, a seam
//     never does.
//   - ONE DRIVER. The wave is one looping Animated.Value; each dot is a
//     phase-shifted interpolation of it. Three independent loops drift
//     apart over minutes (the long-tool case is exactly when this shows
//     the longest); one clock cannot.
// Reduced motion is honoured: the dots stand still at mid-opacity — the
// presence stays, the motion goes.
import React, { memo, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Text, View } from 'react-native';
import type { Theme } from '../theme';

/** Milliseconds a working stretch must survive before the bubble draws. */
const APPEAR_DELAY = 300;
/** One full wave, all three dots — the loop's period. */
const WAVE_MS = 1200;
/** Per-dot phase shift, as a fraction of the loop. */
const PHASE = 0.15;

// RN-web's Animated has no native driver; native platforms take the
// UI-thread path so a busy JS thread (a big markdown settle) never
// stutters the wave.
const NATIVE = Platform.OS !== 'web';

function Dot({ t, phase, T, still }: { t: Animated.Value; phase: number; T: Theme; still: boolean }) {
    if (still) return <Animated.View style={[T.styles.typingDot, { opacity: 0.55 }]} />;
    // A triangular pulse riding the shared clock: flat, up, down, flat —
    // shifted per dot. Clamped interpolation keeps the tails steady.
    const opacity = t.interpolate({
        inputRange: [0, phase, phase + 0.2, phase + 0.4, 1],
        outputRange: [0.3, 0.3, 1, 0.3, 0.3],
        extrapolate: 'clamp',
    });
    const translateY = t.interpolate({
        inputRange: [0, phase, phase + 0.2, phase + 0.4, 1],
        outputRange: [0, 0, -3, 0, 0],
        extrapolate: 'clamp',
    });
    return <Animated.View style={[T.styles.typingDot, { opacity, transform: [{ translateY }] }]} />;
}

export const TypingIndicator = memo(function TypingIndicator({ T, label }: { T: Theme; label?: string }) {
    // The appear delay: nothing renders until the stretch proves real.
    const [shown, setShown] = useState(false);
    // Reduced motion — asked once, followed live (the OS toggle applies
    // without a remount).
    const [still, setStill] = useState(false);
    const clock = useRef(new Animated.Value(0)).current;
    const entrance = useRef(new Animated.Value(0)).current;

    useEffect(() => {
        const timer = setTimeout(() => setShown(true), APPEAR_DELAY);
        return () => clearTimeout(timer);
    }, []);

    useEffect(() => {
        let dead = false;
        AccessibilityInfo.isReduceMotionEnabled?.()
            .then(on => {
                if (!dead) setStill(on === true);
            })
            .catch(() => {});
        const sub = AccessibilityInfo.addEventListener?.('reduceMotionChanged', on => setStill(on === true));
        return () => {
            dead = true;
            sub?.remove?.();
        };
    }, []);

    useEffect(() => {
        if (!shown) return;
        // The entrance: a short fade-and-rise, once — presence arrives,
        // it does not pop.
        Animated.timing(entrance, {
            toValue: 1,
            duration: 160,
            easing: Easing.out(Easing.quad),
            useNativeDriver: NATIVE,
        }).start();
        if (still) return;
        const wave = Animated.loop(
            Animated.timing(clock, { toValue: 1, duration: WAVE_MS, easing: Easing.linear, useNativeDriver: NATIVE }),
        );
        wave.start();
        return () => wave.stop();
    }, [shown, still, clock, entrance]);

    if (!shown) return null;
    return (
        <Animated.View
            accessibilityLabel={label ? `the agent is running ${label}` : 'the agent is working'}
            style={[
                T.styles.bubble,
                T.styles.main,
                T.styles.typingBubble,
                {
                    opacity: entrance,
                    transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [4, 0] }) }],
                },
            ]}
        >
            <View style={T.styles.typingDots}>
                <Dot t={clock} phase={0} T={T} still={still} />
                <Dot t={clock} phase={PHASE} T={T} still={still} />
                <Dot t={clock} phase={PHASE * 2} T={T} still={still} />
                {typeof label === 'string' && label !== '' && (
                    // the crossing's NAME beside the dots — the machine's
                    // 'ask' said which door; the reader sees "file-write"
                    // the moment the call starts forming, not after it ends
                    <Text style={{ color: T.c.dim, fontSize: 12, marginLeft: 8 }} numberOfLines={1}>
                        ⚙ {label}
                    </Text>
                )}
            </View>
        </Animated.View>
    );
});
