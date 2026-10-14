import {useId} from 'react'
import {useTheme} from '../ui/theme.tsx'

import type {ChoicesProps} from '../ui/contracts.ts'

// Native HTML owns checked semantics, focus, Space and radio arrow navigation.
export function Choices({label,options,selected,multiple=false,disabled,change}:ChoicesProps) {
  const name=useId(),{color}=useTheme()
  return <div role={multiple?'group':'radiogroup'} aria-label={label} style={{display:'flex',flexDirection:'column',gap:8,minWidth:0,width:'100%'}}>
    {options.map(option=>{
      const checked=selected.includes(option.id)
      return <label key={option.id} style={{display:'flex',alignItems:'flex-start',gap:10,boxSizing:'border-box',minWidth:0,maxWidth:'100%',minHeight:44,
        padding:12,border:'1px solid '+(checked?color.accent:color.border),borderRadius:10,background:checked?color.accentSoft:color.panel,
        color:color.ink,opacity:disabled?0.6:1,cursor:disabled?'default':'pointer',fontFamily:'-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif',fontSize:14,lineHeight:'21px'}}>
        <input type={multiple?'checkbox':'radio'} name={name} aria-label={option.label} checked={checked} disabled={disabled} onChange={()=>change(option.id)}
          style={{accentColor:color.accent,width:18,height:18,flexShrink:0,margin:'2px 0 0'}} />
        <span style={{minWidth:0,overflowWrap:'anywhere'}}>{option.label}{option.description && <span style={{display:'block',color:color.secondary,fontSize:13}}>{option.description}</span>}</span>
      </label>
    })}
  </div>
}
