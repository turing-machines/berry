import {guardWorkload} from './workload.ts'
import {buildBridgeCorrections} from '../components/acp/bridges/release.ts'

await guardWorkload()
buildBridgeCorrections()
