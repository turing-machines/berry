import {fileURLToPath} from 'node:url'

export const browserInstallTimeout = 10 * 60 * 1000

export const browserTools = [
  'browser_navigate', 'browser_navigate_back', 'browser_snapshot', 'browser_click', 'browser_type',
  'browser_press_key', 'browser_select_option', 'browser_file_upload', 'browser_tabs',
  'browser_handle_dialog', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests', 'browser_network_request',
] as const

// The process owner supplies the executable and script paths for its placement.
export function headlessBrowser(command = process.execPath, script = fileURLToPath(new URL('./server.mjs', import.meta.url))) {
  return {id: 'browser', transport: 'stdio', command, args: [script], tools: browserTools} as const
}
