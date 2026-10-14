export function installApplicationMenu(Menu, platform, open) {
  if (platform !== 'darwin') return
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {role: 'appMenu'},
    {label: 'File', submenu: [{label: 'Open Berry', accelerator: 'Cmd+0', click: open}, {role: 'close'}]},
    {role: 'editMenu'},
    {label: 'View', submenu: [{role: 'resetZoom'}, {role: 'zoomIn'}, {role: 'zoomOut'}, {role: 'togglefullscreen'}]},
    {role: 'windowMenu'},
  ]))
}
