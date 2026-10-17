import {useState, type ReactNode} from 'react'
import {View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {SettingRow, SettingsToggle} from '../ui/settings.tsx'
import {TextField} from '../ui/text-field.tsx'
import type {Schema} from '../../../../machine/control/tool-definition.ts'
import type {Json} from '../../../../machine/memory/value.ts'
import {useStyle} from '../ui/style.tsx'
import {mergeConfiguration} from '../../../../utils/object.ts'
import {Button} from '../ui/button.tsx'

// Draft construction is a UI affordance. The package schema at admission is
// authoritative; required empty strings and incomplete alternatives stay visible.
export function initialConfiguration(schema: Schema): Json {
  if ('const' in schema) return schema.const!
  if (schema.enum) return schema.enum[0]!
  if (schema.oneOf) return initialConfiguration(schema.oneOf[0]!)
  if (schema.type === 'object') return Object.fromEntries((schema.required ?? []).map(name => [name, initialConfiguration(schema.properties?.[name] ?? {})]))
  if (schema.type === 'array') return Array.from({length: schema.minItems ?? 0}, () => initialConfiguration(schema.items!))
  if (schema.type === 'boolean') return false
  if (schema.type === 'integer') return Math.ceil(schema.minimum ?? 0)
  if (schema.type === 'number') return schema.minimum ?? 0
  return schema.type === 'string' ? '' : null
}

function kind(value: Json | undefined): NonNullable<Schema['type']> {
  return value === null || value === undefined ? 'null' : Array.isArray(value) ? 'array' : typeof value as NonNullable<Schema['type']>
}

// Used only to choose an initial visible alternative, never to admit a value.
function resembles(schema: Schema, value: Json | undefined): boolean {
  if ('const' in schema) return JSON.stringify(schema.const) === JSON.stringify(value)
  if (schema.type && schema.type !== kind(value) && !(schema.type === 'integer' && kind(value) === 'number')) return false
  if (schema.enum && !schema.enum.some(item => JSON.stringify(item) === JSON.stringify(value))) return false
  if (schema.type === 'object' && value && typeof value === 'object' && !Array.isArray(value))
    return Object.entries(schema.properties ?? {}).every(([name, field]) => !(name in value) || resembles(field, (value as Record<string, Json>)[name]))
  return true
}

type Props = {defaults?: Json | undefined; path?: readonly string[]; credential?: ((path: readonly string[], value: Json | undefined, onChange: (value: Json) => void) => ReactNode) | undefined; schema: Schema; value: Json | undefined; onChange(value: Json): void; label: string; disabled?: boolean; depth?: number}

export function ConfigurationForm({schema, value, onChange, label, disabled = false, depth = 0, defaults, path = [], credential}: Props) {
  const {color, scaled, radius, font} = useStyle(), [alternative, setAlternative] = useState<number>(), [property, setProperty] = useState('')
  const effective = mergeConfiguration(defaults, value)
  const credentialField = credential?.(path, effective, onChange)
  if (credentialField) return credentialField
  if (depth > 64) return <Text style={{color: color.danger}}>Configuration exceeds the supported nesting depth.</Text>
  if ('const' in schema) return <Text selectable style={{color: color.secondary}}>{label}: {JSON.stringify(schema.const)}</Text>
  if (schema.enum) return <View style={{gap: scaled(6)}}>{!!schema.description && <Text style={{color: color.secondary, lineHeight: scaled(20)}}>{schema.description}</Text>}
    <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>{schema.enum.map((item, index) => <Button key={index}
      label={`${JSON.stringify(effective) === JSON.stringify(item) ? 'Selected: ' : ''}${typeof item === 'string' ? item : JSON.stringify(item)}`}
      selected={JSON.stringify(effective) === JSON.stringify(item)} disabled={disabled} onPress={() => onChange(item)} />)}</View></View>
  if (schema.oneOf) {
    const index = alternative ?? Math.max(0, schema.oneOf.findIndex(option => resembles(option, effective)))
    // Sibling constraints continue to be enforced by the machine at admission.
    const {oneOf, ...base} = schema
    const selected = {...base, ...oneOf[index]}
    if (base.properties && oneOf[index]?.properties) selected.properties = {...base.properties, ...oneOf[index]!.properties}
    if (base.required || oneOf[index]?.required) selected.required = [...new Set([...base.required ?? [], ...oneOf[index]?.required ?? []])]
    return <View style={{gap: scaled(8)}}><Text style={{color: color.secondary}}>{label}{schema.description ? ` · ${schema.description}` : ''}</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>{oneOf.map((option, position) => <Button key={position}
        label={`${index === position ? 'Selected: ' : ''}${option.description ?? `Option ${position + 1}`}`} disabled={disabled}
        onPress={() => {setAlternative(position); onChange(initialConfiguration({...base, ...option}))}} />)}</View>
      <ConfigurationForm key={index} schema={selected} value={value} defaults={defaults} path={path} credential={credential} onChange={onChange} label={label} disabled={disabled} depth={depth + 1} />
    </View>
  }
  if (!schema.type) {
    const selected = kind(effective)
    return <View style={{gap: scaled(8)}}>
      <Text style={{color: color.secondary}}>{schema.description ?? label}</Text>
      <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>{(['string', 'number', 'boolean', 'object', 'array', 'null'] as const).map(type =>
        <Button key={type} label={`${selected === type ? 'Selected: ' : ''}${type}`} disabled={disabled}
          onPress={() => onChange(initialConfiguration({type, ...(type === 'array' ? {items: {}} : {})}))} />)}</View>
      <ConfigurationForm schema={{type: selected, ...(selected === 'array' ? {items: {}} : {})}} value={value} defaults={defaults} path={path} credential={credential} onChange={onChange} label={label} disabled={disabled} depth={depth + 1} />
    </View>
  }
  if (schema.type === 'object') {
    const object: Readonly<Record<string, Json>> = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, Json> : {}
    const inherited = defaults && typeof defaults === 'object' && !Array.isArray(defaults) ? defaults as Record<string, Json> : {}
    const names = [...new Set([...Object.keys(schema.properties ?? {}), ...Object.keys(inherited), ...Object.keys(object)])]
    return <View style={{minWidth: 0}}>
      {!!schema.description && <Text style={{color: color.secondary}}>{schema.description}</Text>}
      {names.map(name => {
        const required = schema.required?.includes(name) === true, present = Object.hasOwn(object, name), field = Object.hasOwn(schema.properties ?? {}, name) ? schema.properties![name]! : {}
        const title = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]/g, ' ').replace(/^./, letter => letter.toUpperCase())
        const {description, ...control} = field
        return <SettingRow key={name} label={title} hint={!required ? 'Optional' : undefined}
          description={description}
          stacked={field.type === 'object' || field.type === 'array' || !!field.oneOf}>
          {(present || Object.hasOwn(inherited, name)) ? <><ConfigurationForm schema={control} value={object[name]} defaults={inherited[name]} path={[...path, name]} credential={credential} label={`${label} ${name}`} disabled={disabled} depth={depth + 1}
            onChange={next => onChange({...object, [name]: next})} />
            {!present && <Text style={{color: color.muted, fontSize: scaled(12)}}>Using default value</Text>}
            {present && (!required || Object.hasOwn(inherited, name)) && <View style={{alignItems: 'flex-start'}}><Button label={Object.hasOwn(inherited, name) ? "Use default" : "Remove value"} accessibilityLabel={`Unset ${name}`} disabled={disabled} onPress={() => {const next = {...object}; delete next[name]; onChange(next)}} /></View>}</>
            : <View style={{alignItems: 'flex-start'}}><Button label={`Set ${title.toLowerCase()}`} accessibilityLabel={`Set ${name}`} icon="add" disabled={disabled} onPress={() => onChange({...object, [name]: initialConfiguration(field)})} /></View>}
        </SettingRow>
      })}
      {schema.additionalProperties !== false && <View style={{gap: scaled(6)}}>
        <TextField accessibilityLabel={`${label} new field name`} placeholder="Field name" value={property} onChangeText={setProperty} editable={!disabled} />
        <Button label={`Add field to ${label}`} disabled={disabled || !property || Object.hasOwn(object, property)} onPress={() => {
          onChange({...object, [property]: null}); setProperty('')
        }} />
      </View>}
    </View>
  }
  if (schema.type === 'array') {
    const array = Array.isArray(effective) ? effective : []
    return <View style={{gap: scaled(10)}}>{!!schema.description && <Text style={{color: color.secondary}}>{schema.description}</Text>}
      {array.map((item, index) => <View key={index} style={{gap: scaled(12), padding: scaled(14), borderColor: color.border, borderWidth: 1, borderRadius: radius(12)}}>
        <Text style={{color: color.ink, fontWeight: font.weight.medium}}>Item {index + 1}</Text>
        <ConfigurationForm schema={schema.items!} value={item} path={[...path, String(index)]} credential={credential} label={`${label} ${index + 1}`} disabled={disabled} depth={depth + 1}
          onChange={next => onChange(array.map((held, at) => at === index ? next : held))} />
        <View style={{flexDirection: 'row', flexWrap: 'wrap', gap: scaled(6)}}>
          <Button label={`Remove item ${index + 1}`} disabled={disabled || array.length <= (schema.minItems ?? 0)} onPress={() => onChange(array.filter((_, at) => at !== index))} />
          {index > 0 && <Button label={`Move item ${index + 1} up`} disabled={disabled} onPress={() => {
            const next = [...array]; [next[index - 1], next[index]] = [next[index]!, next[index - 1]!]; onChange(next)
          }} />}
        </View>
      </View>)}
      <Button label="Add item" accessibilityLabel={`Add item to ${label}`} icon="add" disabled={disabled || schema.maxItems !== undefined && array.length >= schema.maxItems}
        onPress={() => onChange([...array, initialConfiguration(schema.items!)])} />
    </View>
  }
  return <View style={{gap: scaled(4)}}>{!!schema.description && ['boolean', 'null'].includes(schema.type) && <Text style={{color: color.secondary}}>{schema.description}</Text>}
    {schema.type === 'boolean' ? <SettingsToggle label={`${label}: ${effective === true ? 'On' : 'Off'}`} value={effective === true} disabled={disabled} change={onChange} />
      : schema.type === 'null' ? <Text style={{color: color.muted}}>No value</Text>
        : schema.type === 'string' ? <TextField accessibilityLabel={label} description={schema.description} value={typeof effective === 'string' ? effective : ''} onChangeText={onChange} editable={!disabled} />
          : <NumberField label={label} description={schema.description} value={effective} onChange={onChange} disabled={disabled} />}
  </View>
}

function NumberField({label, description, value, onChange, disabled}: Omit<Props, 'schema'> & {description?: string | undefined}) {
  const [draft, setDraft] = useState<{source: Json; text: string}>()
  const text = draft?.source === value ? draft?.text ?? '' : String(value ?? '')
  const valid = text.trim() !== '' && Number.isFinite(Number(text))
  return <TextField accessibilityLabel={label} description={description} value={text} editable={!disabled} keyboardType="numeric"
    onChangeText={text => {const source = text.trim() && Number.isFinite(Number(text)) ? Number(text) : text; setDraft({source, text}); onChange(source)}}
    error={valid ? undefined : 'Enter a finite number. An incomplete value cannot be saved.'} />
}
