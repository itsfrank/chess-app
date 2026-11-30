import { spawn } from 'node:child_process';
import { createServer } from 'node:net';

function probePort(port) {
  return new Promise(resolve => {
    const srv = createServer();
    srv.unref();
    srv.on('error', () => resolve(false));
    srv.listen(port, '127.0.0.1', () => {
      srv.close(() => resolve(true));
    });
  });
}

async function findFreePort(start) {
  for (let port = start; port < start + 20; port++) {
    if (await probePort(port)) return port;
  }
  throw new Error(`Could not find a free port starting at ${start}`);
}

const requestedPort = Number(process.env.PORT || 3001);
const apiPort = await findFreePort(requestedPort);
if (apiPort !== requestedPort) {
  console.log(`Port ${requestedPort} is busy; starting API on 127.0.0.1:${apiPort}`);
}

const sharedEnv = {
  ...process.env,
  DEV_AUTH_BYPASS: 'true',
  PORT: String(apiPort),
  API_PORT: String(apiPort),
};

const children = [
  spawn('npx', ['tsx', 'watch', 'server/index.ts'], {
    stdio: 'inherit',
    env: sharedEnv,
  }),
  spawn('npx', ['vite', '--host', '127.0.0.1'], {
    stdio: 'inherit',
    env: sharedEnv,
  }),
];

let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const child of children) {
    if (!child.killed) child.kill('SIGTERM');
  }
  process.exitCode = code;
}

for (const child of children) {
  child.on('exit', (code, signal) => {
    if (!exiting) shutdown(signal ? 0 : (code ?? 0));
  });
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
