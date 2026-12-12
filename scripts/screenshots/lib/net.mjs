// Free-port picker.
//
// Neither `mobile-app` nor `serve` reports the port it actually bound: both
// read PORT (or --port) and hand that string straight to ListenAndServe/Run
// (cmd/mobile_app.go, cmd/serve.go). So there is nothing to read back, and the
// harness has to choose the port itself. Asking the kernel for one beats a
// hardcoded 81xx, which collides with whatever else is running locally.
import net from 'node:net';

export function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

// HALL_HOST is a name the capture browser resolves to this computer
// (run.mjs maps it with Chromium's --host-resolver-rules). A page opened by it
// reaches the server over loopback, as every capture does, but its Host is not
// a loopback name, so the server answers it as it answers a device in the
// hall: launch mode's auth-config says it may not choose the folder
// (canChooseFolder false, the same judgement that refuses a rebound name).
export const HALL_HOST = 'hall.test';

// hallBase turns a capture's http://localhost:<port> into the hall name.
export const hallBase = (base) => base.replace('//localhost:', `//${HALL_HOST}:`);
