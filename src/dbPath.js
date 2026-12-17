// The worker's connection to the 3D jobs database through the genshape3d server, over the internet:
// it works from any network, whatever address the server's machine has. Give it to pg as `stream`.
// The server's side, and what it allows: genshape3d/server/src/dbPath.ts.
// This machine's private key stays on this machine (DB_PATH_KEY); the server knows its public half.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createPrivateKey, sign } = require('crypto');
const { Duplex } = require('stream');
const WebSocket = require('ws');

const address = process.env.DB_PATH_URL || 'wss://api.genshape3d.com/api/db-path';
const keyFile = process.env.DB_PATH_KEY || path.join(os.homedir(), '.genshape3d', 'db_path_key.pem');
const signedPrefix = 'genshape3d-db-path:';
const quietMs = 75000; // the server pings every 30 s: silence this long is a dead line

class DbPathStream extends Duplex {
  // pg asks for an address and a port; the path has only one place to go
  connect() {
    let step = 'nonce';
    const ws = new WebSocket(address, { handshakeTimeout: 10000, perMessageDeflate: false });
    this.ws = ws;
    const isAlive = () => {
      clearTimeout(this.quiet);
      this.quiet = setTimeout(() => this.destroy(fail('the path went silent')), quietMs);
      this.quiet.unref();
    };
    ws.on('open', isAlive);
    ws.on('ping', isAlive);
    ws.on('message', (data, isBinary) => {
      isAlive();
      if (step === 'open') {
        if (isBinary && !this.push(data)) ws.pause();
        return;
      }
      if (step === 'nonce') {
        try {
          const signature = sign(null, Buffer.from(signedPrefix + data.toString()), createPrivateKey(fs.readFileSync(keyFile)));
          ws.send(JSON.stringify({ machine: process.env.WORKER_ID || 'win-3090', signature: signature.toString('base64') }));
          step = 'proof';
        } catch (error) {
          this.destroy(error);
        }
        return;
      }
      step = 'open';
      this.emit('connect');
    });
    ws.on('error', (error) => this.destroy(fail(error.message)));
    ws.on('close', (code) => {
      if (code === 1008) { this.destroy(fail('the server refused this machine')); return; }
      this.push(null);
      this.destroy(step === 'open' ? undefined : fail('the path closed before it opened'));
    });
    return this;
  }
  _read() { if (this.ws && this.ws.isPaused) this.ws.resume(); }
  _write(chunk, _encoding, done) { this.ws.send(chunk, { binary: true }, done); }
  _final(done) { this.ws.close(); done(); }
  _destroy(error, done) { clearTimeout(this.quiet); if (this.ws) this.ws.terminate(); done(error); }
  setNoDelay() { return this; }
  setKeepAlive() { return this; }
  ref() { return this; }
  unref() { return this; }
}

function fail(message) {
  const error = new Error(`database path: ${message}`);
  error.code = 'ECONNRESET';
  return error;
}

module.exports = { openDbPath: () => new DbPathStream() };
