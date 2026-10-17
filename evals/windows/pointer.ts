import {spawn} from 'node:child_process'

// Real pointer input on the Windows desktop: the cursor moves and the left
// button is pressed and released through user32, as a person's mouse does, so
// the operating system's own drag and drop runs between windows and frames.
// Points are physical screen pixels. The script runs once per gesture.
const source = String.raw`
using System;
using System.Runtime.InteropServices;
using System.Threading;
public static class BerryPointer {
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint flags, int dx, int dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  public static void Run(string script) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    foreach (var step in script.Split(';')) {
      var parts = step.Trim().Split(' ');
      if (parts[0] == "move") {SetCursorPos(int.Parse(parts[1]), int.Parse(parts[2])); mouse_event(0x0001, 0, 0, 0, UIntPtr.Zero);}
      else if (parts[0] == "down") mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
      else if (parts[0] == "up") mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
      else if (parts[0] == "wait") Thread.Sleep(int.Parse(parts[1]));
    }
  }
}`

export type Point = Readonly<{x: number; y: number}>

/** Presses at one point, moves in steps to another and releases there. */
export async function dragPointer(from: Point, to: Point, signal: AbortSignal, steps = 16): Promise<void> {
  const path = Array.from({length: steps}, (_, index) => {
    const share = (index + 1) / steps
    return `move ${Math.round(from.x + (to.x - from.x) * share)} ${Math.round(from.y + (to.y - from.y) * share)}; wait 40`
  })
  const script = [`move ${Math.round(from.x)} ${Math.round(from.y)}`, 'wait 150', 'down', 'wait 150', `move ${Math.round(from.x) + 6} ${Math.round(from.y) + 3}`, 'wait 120',
    ...path, 'wait 400', 'up', 'wait 300'].join('; ')
  const command = `Add-Type -TypeDefinition @'\n${source}\n'@; [BerryPointer]::Run('${script}')`
  await new Promise<void>((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, signal})
    let error = ''
    child.stderr.on('data', chunk => {error += chunk})
    child.once('error', reject)
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(`The pointer gesture failed (${code}): ${error.slice(0, 500)}`)))
  })
}
