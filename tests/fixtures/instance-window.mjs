import {mkdtempSync,mkdirSync,readdirSync,linkSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join} from 'node:path'

// Exercise the installed Windows Electron engine with an isolated web client.
// No user profile, machine, preload or provider credentials are opened. Linking
// the runtime avoids copying it; linked files are never modified by this test.
export function instanceWindow(executable) {
  if(process.platform!=='win32')throw Error('The desktop window witness requires native Windows Node')
  const installed=dirname(executable),directory=mkdtempSync(join(tmpdir(),'berry-instance-window-'))
  for(const item of readdirSync(installed,{withFileTypes:true})) {
    if(item.name==='resources'||item.name.startsWith('.'))continue
    if(item.isDirectory())symlinkSync(join(installed,item.name),join(directory,item.name),'junction')
    else linkSync(join(installed,item.name),join(directory,item.name))
  }
  mkdirSync(join(directory,'resources/app'),{recursive:true})
  writeFileSync(join(directory,'resources/app/package.json'),JSON.stringify({name:'berry-instance-witness',version:'1.0.0',main:'main.cjs'}))
  writeFileSync(join(directory,'resources/app/main.cjs'),`
const {app,BrowserWindow}=require('electron');
app.setPath('userData',app.commandLine.getSwitchValue('user-data-dir'));
app.whenReady().then(async()=>{
  const window=new BrowserWindow({width:1140,height:900,x:-20000,y:-20000,show:false,skipTaskbar:true,
    backgroundColor:'#f2f4f7',webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true}});
  window.setMenu(null);
  await window.loadURL('about:blank');
  window.showInactive();
});
app.on('window-all-closed',()=>app.quit());
`)
  return join(directory,basename(executable))
}
