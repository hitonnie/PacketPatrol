const { spawn } = require('node:child_process');
const { setTimeout: wait } = require('node:timers/promises');

const [, , executable, ...packageArgs] = process.argv;
const child = spawn(executable, [...packageArgs, '--remote-debugging-pipe'], {
  stdio: ['ignore', 'ignore', 'inherit', 'pipe', 'pipe'],
});

let sequence = 0;
let buffered = '';
const pending = new Map();

function command(method, params = {}, sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + '\0', (error) => {
      if (error) reject(error);
    });
  });
}

child.stdio[4].setEncoding('utf8');
child.stdio[4].on('data', (data) => {
  buffered += data;
  let boundary;
  while ((boundary = buffered.indexOf('\0')) !== -1) {
    const response = JSON.parse(buffered.slice(0, boundary));
    buffered = buffered.slice(boundary + 1);
    const request = pending.get(response.id);
    if (!request) continue;
    pending.delete(response.id);
    if (response.error) request.reject(new Error(response.error.message));
    else request.resolve(response.result);
  }
});

async function verify() {
  let sessionId;
  for (;;) {
    if (!sessionId) {
      const { targetInfos } = await command('Target.getTargets');
      const game = targetInfos.find((target) => target.type === 'page' && target.url === 'app://netops/index.html');
      if (game) ({ sessionId } = await command('Target.attachToTarget', { targetId: game.targetId, flatten: true }));
    }
    if (sessionId) {
      const { result } = await command('Runtime.evaluate', {
        expression: 'Boolean(document.querySelector("[data-menu-item=new]") && window.packetPatrolDesktop?.saveLocation?.endsWith("autosave.json"))',
        returnByValue: true,
      }, sessionId);
      if (result.value) {
        console.log('Verified packaged desktop menu and autosave bridge.');
        return;
      }
    }
    await wait(250);
  }
}

function verifyWithTimeout() {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => reject(new Error('Desktop launch timed out')), 45_000);
    child.once('error', reject);
    child.once('exit', (code) => reject(new Error('Desktop app exited before verification: ' + code)));
    verify().then(resolve, reject).finally(() => clearTimeout(deadline));
    child.once('close', () => {
      clearTimeout(deadline);
      for (const request of pending.values()) request.reject(new Error('Desktop app closed'));
      pending.clear();
    });
  });
}

verifyWithTimeout().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => child.kill());
