import type {DesktopSession} from '../windows/session.ts'
import {runWorkspace} from './agent-workspace.ts'
export default (session:DesktopSession) => runWorkspace(session,true)
