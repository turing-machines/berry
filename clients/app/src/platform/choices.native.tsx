import {Pressable, View} from 'react-native'
import {Text} from '../ui/text.tsx'
import {useStyle} from '../ui/style.tsx'
import {Icon} from '../ui/icon.tsx'
import type {ChoicesProps} from '../ui/contracts.ts'

export function Choices({label,options,selected,multiple=false,disabled,change}:ChoicesProps) {
  const {color, scaled, radius, font, selection}=useStyle()
  return <View accessibilityLabel={label} style={{gap:scaled(8),minWidth:0,width:'100%'}}>
    {options.map(option=>{
      const checked=selected.includes(option.id)
      return <Pressable key={option.id} accessibilityRole={multiple?'checkbox':'radio'} accessibilityLabel={option.label}
        accessibilityState={{checked,disabled}} disabled={disabled} onPress={()=>change(option.id)}
        style={{flexDirection:'row',alignItems:'flex-start',gap:scaled(10),minHeight:scaled(48),padding:scaled(12),borderWidth:1,borderColor:checked?color.accent:color.border,
          borderRadius:radius(10),backgroundColor:checked&&selection==='fill'?color.accentSoft:color.panel,opacity:disabled?0.6:1}}>
        <View style={{paddingTop:scaled(2)}}><Icon name={multiple?checked?'checked':'unchecked':checked?'radio-checked':'radio'} size={17} color={checked?color.accent:color.secondary} /></View>
        <Text style={{flex:1,minWidth:0,color:color.ink,fontSize:scaled(14),lineHeight:scaled(21),fontWeight:checked&&selection==='ink'?font.weight.bold:font.weight.normal}}>{option.label}{option.description && <Text style={{color:color.secondary,fontSize:scaled(13)}}>{'\n'+option.description}</Text>}</Text>
      </Pressable>
    })}
  </View>
}
