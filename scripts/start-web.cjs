const { spawn } = require('node:child_process');
const net = require('node:net');
const electron = require('electron');

// A liveness line for the app to hold on to. If this launcher dies — killed,
// crashed — the socket closes and the app shuts itself down, instead of
// staying behind with its port and its data locked. (Not stdin: Electron's
// main process reads a piped stdin as ended at once.)
const lifeline = net.createServer((socket) => {
  socket.on('error', () => undefined);
});

lifeline.listen(0, '127.0.0.1', () => {
  const child = spawn(electron, ['.'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      ASAKI_WEB_MODE: '1',
      ASAKI_WEB_LAUNCHER_PORT: String(lifeline.address().port)
    }
  });
  child.on('error', (error) => {
    console.error('ASAKI 本地 Web 无法启动：', error.message);
    process.exit(1);
  });

  // Ctrl+C reaches the app through the shared console, where it writes out its
  // pending state and exits on its own; killing it here would throw that work
  // away. Only an app that has not left after a while is taken down.
  let stopping = false;
  function stop() {
    if (stopping) return;
    stopping = true;
    const force = setTimeout(() => child.kill(), 10_000);
    child.once('exit', () => clearTimeout(force));
  }
  process.on('SIGINT', stop);
  process.on('SIGBREAK', stop);
  process.on('SIGTERM', stop);

  child.on('exit', (code, signal) => {
    lifeline.close();
    process.exit(code ?? (signal ? 1 : 0));
  });
});
