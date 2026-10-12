import {StrictMode, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {View} from 'react-native'
import {ThemeProvider, useTheme} from '../../clients/app/src/ui/theme.tsx'
import {SettingsPage, SettingsSection, SettingsField} from '../../clients/app/src/ui/settings.tsx'
import {PermissionList} from '../../clients/app/src/components/permission-list.tsx'
import {ConfigurationForm} from '../../clients/app/src/components/configuration-form.tsx'
import {CloudAccount} from '../../clients/app/src/components/cloud-account.tsx'
import {AppearanceSettings} from '../../clients/app/src/components/application-shell.tsx'

const audit = window.settingsAudit = {writes: [], selection: ['files.read'], configuration: {calls: 8, enabled: true}}
const permissions = [
  {id: 'files.read', title: 'Read files', description: 'Read files retained in this workspace.'},
  {id: 'files.write', title: 'Write files', description: 'Create and replace files in the workspace. Existing contents may be overwritten.'},
  {id: 'web.search', title: 'Search the web', description: 'Find current information from public sources.'},
  {id: 'mail.send', title: 'Send email', description: 'Send messages from your connected account. Messages are delivered to their recipients.'},
  {id: 'computer.run', title: 'Run commands', description: 'Run commands on the connected computer. Commands can modify files and installed programs. ' + 'Only allow access when you trust the agent and understand the scope of the requested work. '.repeat(4)},
  {id: 'images.create', title: 'Create images', description: 'Generate images using the connected provider.', available: false, reason: 'Connect an image provider in Components.'},
  {id: 'models.reason', title: 'Use reasoning models', description: 'Use your connected model account. Provider usage may incur charges.'},
  {id: 'calendar.read', title: 'Read calendar', description: 'Read events in your connected calendar.'},
  {id: 'agent.prepare', title: 'Prepare agents', description: 'Bind a program under an explicitly granted resource set.',
    delegation: {permissions: ['files.read', 'files.write'], defaults: ['files.read']}},
]
const schema = {type: 'object', additionalProperties: false, required: ['calls', 'enabled'], properties: {
  calls: {type: 'integer', minimum: 0, description: 'Maximum calls admitted by one task.'},
  timeout: {type: 'integer', minimum: 1, description: 'Task duration in milliseconds.'},
  enabled: {type: 'boolean', description: 'Allow new tasks to use this connection.'},
  endpoint: {type: 'string', description: 'The service address used by this component.'},
  options: {type: 'object', additionalProperties: false, properties: {region: {type: 'string', description: 'The region where new work runs.'}}},
}}
function Example() {
  const theme = useTheme(), [page, setPage] = useState('settings'), [narrow, setNarrow] = useState(false)
  const [selected, setSelected] = useState(audit.selection), [configuration, setConfiguration] = useState(audit.configuration)
  const [profile, setProfile] = useState({name: 'Alex Morgan', email: 'alex@example.com'})
  const account = {scope: 'browser', connected: true, disabled: false, error: '',
    value: {phase: 'connected', profile, email: profile.email, quotas: [{available: '12500', charged: '7500', reserved: '0', unit: 'credits'}]},
    async act(input) {audit.writes.push(input); if (input.action === 'profile') setProfile({...profile, name: input.name})},
  }
  return <div style={{height: '100vh', background: theme.color.ground, color: theme.color.ink, fontFamily: 'sans-serif'}}>
    <nav style={{display: 'flex', gap: 12, padding: 12}}>
      <button onClick={() => setPage('settings')}>Example settings</button><button onClick={() => setPage('account')}>Example account</button>
      <button onClick={() => theme.setMode(theme.scheme === 'dark' ? 'light' : 'dark')}>Toggle theme</button>
      <button onClick={() => setNarrow(!narrow)}>Resize pane</button>
    </nav>
    <View testID="settings-pane" style={{height: 'calc(100% - 56px)', width: narrow ? 360 : '100%', maxWidth: '100%'}}>
      {page === 'account' ? <CloudAccount account={account} environment={{identity: () => 'fixture'}} /> : <SettingsPage title="Settings" description="Make Berry work the way you do.">
        <AppearanceSettings taskbar={{position: 'left', ready: true, setPosition() {}}} />
        <SettingsSection title="Profile" description="Your identity across Berry.">
          <SettingsField label="Display name" accessibilityLabel="Display name" defaultValue="Alex Morgan" />
        </SettingsSection>
        <SettingsSection title="Execution limits" description="Control the work allowed for each new task.">
          <ConfigurationForm label="Connection" schema={schema} defaults={{timeout: 30000, options: {region: 'Europe'}}}
            value={configuration} onChange={value => {audit.configuration = value; setConfiguration(value)}} />
        </SettingsSection>
        <SettingsSection title="Agent access" description="Choose what this agent may use. Existing conversations keep their accepted permissions.">
          <PermissionList items={permissions} selected={selected} disabledFor={item => item.available === false}
            change={id => {audit.selection = selected.includes(id) ? selected.filter(item => item !== id) : [...selected, id]; setSelected(audit.selection)}} />
        </SettingsSection>
      </SettingsPage>}
    </View>
  </div>
}
createRoot(document.getElementById('root')).render(<StrictMode><ThemeProvider storage={{read: async () => 'light', write: async () => {}}}><Example /></ThemeProvider></StrictMode>)
