import {Pressable,Text,View} from 'react-native'
import {useTheme} from '../ui/theme.tsx'
import {Icon} from '../ui/icon.tsx'
import type {ChoicesProps} from '../ui/contracts.ts'

export function Choices({label,options,selected,multiple=false,disabled,change}:ChoicesProps) {
  const {color}=useTheme()
  return <View accessibilityLabel={label} style={{gap:8,minWidth:0,width:'100%'}}>
    {options.map(option=>{
      const checked=selected.includes(option.id)
      return <Pressable key={option.id} accessibilityRole={multiple?'checkbox':'radio'} accessibilityLabel={option.label}
        accessibilityState={{checked,disabled}} disabled={disabled} onPress={()=>change(option.id)}
        style={{flexDirection:'row',alignItems:'flex-start',gap:10,minHeight:48,padding:12,borderWidth:1,borderColor:checked?color.accent:color.border,
          borderRadius:10,backgroundColor:checked?color.accentSoft:color.panel,opacity:disabled?0.6:1}}>
        <View style={{paddingTop:2}}><Icon name={multiple?checked?'checked':'unchecked':checked?'radio-checked':'radio'} size={17} color={checked?color.accent:color.secondary} /></View>
        <Text style={{flex:1,minWidth:0,color:color.ink,fontSize:14,lineHeight:21}}>{option.label}{option.description && <Text style={{color:color.secondary,fontSize:13}}>{'\n'+option.description}</Text>}</Text>
      </Pressable>
    })}
  </View>
}
