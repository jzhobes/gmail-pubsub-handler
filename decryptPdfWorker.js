import { parentPort, workerData } from 'node:worker_threads';
import createQpdf from '@neslinesli93/qpdf-wasm';

const qpdf = await createQpdf({ noInitialRun: true });
qpdf.FS.writeFile('/statement.pdf', workerData.buffer);
qpdf.FS.writeFile('/password', workerData.password ?? '');

const status = qpdf.callMain(['--password-file=/password', '--decrypt', '/statement.pdf', '/unlocked.pdf']);
if (status === 0) {
  parentPort.postMessage(qpdf.FS.readFile('/unlocked.pdf'));
}
