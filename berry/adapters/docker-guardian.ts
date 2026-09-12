/** Runs as the container's trusted parent. User work has another UID and no access to this stdin. */
export const GUARDIAN = `
const {spawn}=require('node:child_process');
const fs=require('node:fs');
if(process.env.BERRY_WORKSPACE_BYTES){
  const limit=BigInt(process.env.BERRY_WORKSPACE_BYTES), stat=fs.statfsSync('/workspace',{bigint:true});
  // runsc exposes its gofer (9p) type while preserving the backing filesystem's capacity.
  const types=process.env.BERRY_SANDBOX_RUNTIME==='runsc'?[0x1021997n]:[0xef53n,0x58465342n];
  if(limit<=0n||stat.blocks<=0n||stat.bsize<=0n||stat.blocks*stat.bsize>limit||!types.includes(stat.type))throw new Error('workspace filesystem exceeds its bound or has an unreviewed type');
}
fs.chmodSync('/workspace',0o1777);
let timer, pending='', stopped=false;
const stop=()=>{if(stopped)return;stopped=true;process.exit(0)};
const renew=deadline=>{const left=deadline-Date.now();if(!Number.isSafeInteger(deadline)||left<=0||left>20000)return stop();clearTimeout(timer);timer=setTimeout(stop,left)};
renew(Date.now()+20000);
process.stdin.setEncoding('utf8');
process.stdin.on('data',chunk=>{
  pending+=chunk;if(pending.length>256)return stop();
  let at;while((at=pending.indexOf('\\n'))>=0){
    const line=pending.slice(0,at);pending=pending.slice(at+1);
    if(!/^renew [0-9]{13,16}$/.test(line))return stop();renew(Number(line.slice(6)));
  }
});
process.stdin.on('end',stop);process.stdin.on('error',stop);
process.on('SIGTERM',stop);process.on('SIGINT',stop);
const child=spawn(process.argv[1],process.argv.slice(2),{uid:65534,gid:65534,stdio:['ignore','inherit','inherit'],env:{HOME:'/workspace',TMPDIR:'/tmp',PATH:'/usr/local/bin:/usr/bin:/bin'}});
child.on('error',stop);child.on('exit',stop);
process.stdout.write('berry-worker-ready\\n');
`
