import {useEffect, useRef, useState} from 'react'
import {ActivityIndicator, Image, Pressable, View, useWindowDimensions} from 'react-native'
import {Text, TextInput} from '../ui/text.tsx'
import {Icon} from '../ui/icon.tsx'
import type {Account, AccountController} from '../account.ts'
import {useStyle} from '../ui/style.tsx'
import {Button} from '../ui/button.tsx'
import {TextField} from '../ui/text-field.tsx'
import {openAccountAuthorization} from '../platform/external-link'
import {isObject} from '../../../../utils/object.ts'

type Mode = 'choose' | 'signin' | 'signup' | 'reset' | 'verify' | 'reset-sent' | 'new-password'
const berries = [
  {top: '8%', right: '16%', size: 80, rotate: '12deg'},
  {top: '15%', left: '8%', size: 54, rotate: '-15deg'},
  {top: '35%', right: '6%', size: 44, rotate: '-20deg'},
  {top: '70%', left: '6%', size: 76, rotate: '10deg'},
  {top: '82%', right: '14%', size: 50, rotate: '-12deg'},
] as const

export type AccountRecovery = {token: string | null; finish(): void}
export function AccountEntry({account, recovery}: {account: AccountController; recovery?: AccountRecovery | undefined}) {
  const {color, scaled, font, radius} = useStyle(), {width, height} = useWindowDimensions(), compact = width < 600
  const [mode, setMode] = useState<Mode>(recovery ? recovery.token ? 'new-password' : 'reset' : account.value?.phase === 'expired' ? 'signin' : 'choose')
  const [email, setEmail] = useState(account.value?.email ?? ''), [password, setPassword] = useState(''), [name, setName] = useState('')
  const [visible, setVisible] = useState(false), [error, setError] = useState<{field: 'Name' | 'Email' | 'Password'; message: string}>()
  const emailField = useRef<TextInput>(null), passwordField = useRef<TextInput>(null), nameField = useRef<TextInput>(null)
  const alive = useRef(true)
  const requestedProviders = useRef('')
  const [providers, setProviders] = useState<string[]>([]), [authorizationError, setAuthorizationError] = useState('')
  useEffect(() => {alive.current = true; return () => {alive.current = false}}, [])
  useEffect(() => {
    const origin = account.value?.origin
    if (!origin || !account.connected || account.disabled || requestedProviders.current === origin) return
    requestedProviders.current = origin; setProviders([])
    void account.act({action: 'providers'}).then(result => {
      if (alive.current && requestedProviders.current === origin && isObject(result) && Array.isArray(result.providers))
        setProviders(result.providers.filter((value): value is string => typeof value === 'string' && ['google', 'apple'].includes(value)))
    }).catch(() => {if (alive.current && requestedProviders.current === origin) setProviders([])})
  }, [account.value?.origin, account.connected, account.disabled, account.act])
  const social = async (provider: string) => {
    setAuthorizationError('')
    try {
      const result = await account.act({action: 'social', provider})
      if (alive.current && isObject(result) && typeof result.url === 'string') await openAccountAuthorization(result.url)
    } catch {if (alive.current) setAuthorizationError('Sign-in could not be opened. Try again.')}
  }
  const change = (next: Mode) => {setPassword(''); setVisible(false); setError(undefined); setMode(next)}
  const submit = async (action: 'signin' | 'signup' | 'verify' | 'reset' | 'new-password') => {
    if (account.disabled) return
    setError(undefined)
    if (action !== 'new-password' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {setError({field: 'Email', message: 'Enter a valid email address.'}); emailField.current?.focus(); return}
    if (action === 'signup' && !name.trim()) {setError({field: 'Name', message: 'Enter your name.'}); nameField.current?.focus(); return}
    if (['signin', 'signup', 'new-password'].includes(action) && (password.length < 12 || password.length > 128)) {
      setError({field: 'Password', message: 'Use a password with 12–128 characters.'}); passwordField.current?.focus(); return
    }
    const input = {action: action === 'new-password' ? 'reset-password' : action, ...(action === 'new-password' ? {token: recovery?.token ?? null} : {}), email: email.trim(), ...(['signin', 'signup', 'new-password'].includes(action) ? {password} : {}), ...(action === 'signup' ? {name: name.trim()} : {})}
    setPassword(''); setVisible(false)
    const result = await account.act(input) as Account | undefined
    if (!alive.current || !result || result.feedback !== 'success') return
    if (action === 'signup' || action === 'verify') change('verify')
    if (action === 'reset') change('reset-sent')
    if (action === 'new-password') {recovery?.finish(); change('signin')}
  }
  const expanded = mode !== 'choose', form = mode === 'signin' || mode === 'signup' || mode === 'reset' || mode === 'new-password'
  const title = {choose: '', signin: 'Welcome back', signup: 'Create your account', reset: 'Reset your password', verify: 'Check your email', 'reset-sent': 'Check your email', 'new-password': 'Choose a new password'}[mode]
  const message = authorizationError || account.error || (account.value?.feedback === 'error' ? account.value.message : '')
  const field = (label: 'Name' | 'Email' | 'Password') => {
    const secret = label === 'Password', current = secret ? password : label === 'Email' ? email : name
    return <TextField label={label} ref={secret ? passwordField : label === 'Email' ? emailField : nameField} accessibilityLabel={label} value={current}
          onChangeText={value => {(secret ? setPassword : label === 'Email' ? setEmail : setName)(value); if (error?.field === label) setError(undefined)}}
          error={error?.field === label ? error.message : undefined} editable={!account.disabled}
          secureTextEntry={secret && !visible} autoCapitalize={label === 'Name' ? 'words' : 'none'} autoCorrect={false}
          keyboardType={label === 'Email' ? 'email-address' : 'default'} maxLength={label === 'Email' ? 254 : 128}
          autoComplete={secret ? ['signup', 'new-password'].includes(mode) ? 'new-password' : 'current-password' : label === 'Email' ? 'email' : 'name'}
          returnKeyType={label === 'Name' || label === 'Email' && mode !== 'reset' ? 'next' : 'go'}
          onSubmitEditing={() => {if (label === 'Name') emailField.current?.focus(); else if (label === 'Email' && mode !== 'reset') passwordField.current?.focus(); else if (form) void submit(mode)}}
          style={{fontSize: scaled(16)}}
          trailing={secret && <Button label={visible ? 'Hide password' : 'Show password'} icon={visible ? 'hide' : 'show'} compact
            disabled={account.disabled} onPress={() => setVisible(!visible)} />} />
  }
  return <View testID="account-entry" style={{width: '100%', maxWidth: scaled(880), alignSelf: 'center', paddingHorizontal: scaled(compact ? 16 : 24), paddingBottom: scaled(24)}}>
    <View pointerEvents="none" aria-hidden importantForAccessibility="no-hide-descendants" style={{position: 'absolute', top: 0, left: 0, right: 0, height: expanded ? 200 : Math.min(height * .7, 520)}}>
      {berries.filter((_, index) => !expanded && !compact || index < 2).map(({size, rotate, ...position}, index) => <Image key={index}
        source={require('../../assets/strawberry.png')} accessible={false} resizeMode="contain"
        style={{position: 'absolute', ...position, width: compact ? size * .65 : size, height: compact ? size * .65 : size, transform: [{rotate}]}} />)}
    </View>
    <View style={{alignItems: 'center', justifyContent: 'center', paddingVertical: scaled(30)}}>
      <Text accessibilityRole="header" style={{color: color.ink, fontWeight: font.weight.bold, letterSpacing: scaled(-2), textAlign: 'center',
        fontSize: scaled(expanded ? 40 : compact ? 44 : 68), lineHeight: scaled(expanded ? 44 : compact ? 49 : 74)}}>finally,{'\n'}someone{'\n'}who listens.</Text>
    </View>
    <View style={{width: '100%', maxWidth: scaled(380), alignSelf: 'center', gap: scaled(14)}}>
      {!expanded && <>
        {providers.includes('apple') && <Pressable accessibilityRole="button" accessibilityLabel="Continue with Apple" accessibilityState={{disabled: account.disabled}} disabled={account.disabled}
          onPress={() => {void social('apple')}} style={{minHeight: scaled(48), borderRadius: radius(24), backgroundColor: '#000', alignItems: 'center', opacity: account.disabled ? .55 : 1}}>
          <Image source={require('../../assets/apple-continue.png')} accessible={false} resizeMode="contain" style={{width: '100%', height: scaled(48)}} />
        </Pressable>}
        {providers.includes('google') && <Pressable accessibilityRole="button" accessibilityLabel="Continue with Google" accessibilityState={{disabled: account.disabled}} disabled={account.disabled}
          onPress={() => {void social('google')}} style={{minHeight: scaled(48), borderRadius: radius(24), borderWidth: 1, borderColor: '#747775', backgroundColor: '#fff',
            flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: scaled(10), opacity: account.disabled ? .55 : 1}}>
          <Image source={require('../../assets/google.png')} accessible={false} style={{width: scaled(20), height: scaled(20)}} />
          <Text style={{fontSize: scaled(14), fontWeight: font.weight.medium, color: '#1f1f1f'}}>Continue with Google</Text>
        </Pressable>}
        <Pressable accessibilityRole="button" accessibilityLabel="Continue with Email" onPress={() => change('signin')}
          style={({pressed}) => ({minHeight: scaled(48), borderRadius: radius(24), backgroundColor: pressed ? color.border : color.fill, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: scaled(10)})}>
          <Icon name="mail" size={20} color={color.ink} /><Text style={{color: color.ink, fontSize: scaled(14), fontWeight: font.weight.semibold}}>Continue with Email</Text>
        </Pressable>
      </>}
      {expanded && <Text accessibilityRole="header" style={{color: color.ink, fontSize: scaled(22), fontWeight: font.weight.semibold}}>{title}</Text>}
      {account.value?.phase === 'expired' && <Text style={{color: color.secondary}}>{account.scope === 'browser' ? 'Your session has ended. Sign in again to reconnect.' : 'Your session has ended. Sign in again to reconnect this machine.'}</Text>}
      {!account.connected && <Text accessibilityRole="alert" style={{color: color.secondary}}>{account.scope === 'browser' ? 'Connecting to your account…' : 'Waiting for your machine. Sign-in will be available when it reconnects.'}</Text>}
      {mode === 'choose' && account.value?.feedback === 'success' && <Text accessibilityLiveRegion="polite" style={{color: color.secondary}}>{account.value.message}</Text>}
      {recovery && !recovery.token && <Text style={{color: color.secondary}}>This password reset link is missing or expired. Request a fresh link below.</Text>}
      {form && <>
        {mode === 'signup' && field('Name')}
        {mode !== 'new-password' && field('Email')}
        {mode !== 'reset' && field('Password')}
        {mode === 'signup' && <Text style={{color: color.secondary, fontSize: scaled(12)}}>Use 12–128 characters for your password.</Text>}
        <Button label={account.working ? 'Please wait…' : mode === 'signup' ? 'Create account' : mode === 'reset' ? 'Send reset link' : mode === 'new-password' ? 'Save new password' : 'Sign in'} primary
          disabled={account.disabled} onPress={() => {void submit(mode)}} />
        {mode === 'signin' && <View style={{flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap'}}>
          <Button label="Create an account" disabled={account.disabled} onPress={() => change('signup')} />
          <Button label="Forgot password?" disabled={account.disabled} onPress={() => change('reset')} />
        </View>}
        {mode === 'signin' && <Button label="Resend verification email" disabled={account.disabled} onPress={() => {void submit('verify')}} />}
      </>}
      {mode === 'verify' && <>
        <Text style={{color: color.secondary, lineHeight: scaled(22)}}>Open the verification link sent to {email.trim()}, then come back to sign in.</Text>
        <Button label="I have verified my email" primary disabled={account.disabled} onPress={() => change('signin')} />
        <Button label="Resend verification email" disabled={account.disabled} onPress={() => {void submit('verify')}} />
      </>}
      {mode === 'reset-sent' && <Text style={{color: color.secondary, lineHeight: scaled(22)}}>If an account exists for {email.trim()}, a reset link will arrive by email. Choose a new password using that link, then return here to sign in.</Text>}
      {!!message && <Text accessibilityRole="alert" style={{color: color.danger, lineHeight: scaled(21)}}>{message}</Text>}
      {account.working && <ActivityIndicator accessibilityLabel="Updating account" color={color.accent} />}
      {expanded && <Button label={mode === 'signin' ? 'Other sign-in options' : 'Back to sign in'} disabled={account.disabled}
        onPress={() => {recovery?.finish(); change(mode === 'signin' ? 'choose' : 'signin')}} />}
    </View>
  </View>
}
