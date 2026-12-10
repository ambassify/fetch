// Child-process fixture; mocha's recursive spec glob also loads it.
if (require.main !== module)
    return;

const http = require('http');
const fetch = require('../..');

const server = http.createServer((req, res) => res.end('hello world'));

server.listen(0, '127.0.0.1', async () => {
    const res = await fetch('http://127.0.0.1:' + server.address().port);
    await res.buffer();
    server.closeAllConnections();
    server.close();
});
