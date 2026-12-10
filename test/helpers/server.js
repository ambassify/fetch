const http = require('http');
const { Writable } = require('stream');

function handle(req, res) {
    res.sendDate = false;

    if (req.url === '/slow')
        return setTimeout(() => res.end('late'), 300);

    if (req.url === '/json') {
        res.setHeader('content-type', 'application/json');
        return res.end('{"a":1}');
    }

    if (req.url === '/echo') {
        const chunks = [];
        req.on('data', chunk => chunks.push(chunk));
        req.on('end', () => {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({
                method: req.method,
                headers: req.headers,
                body: Buffer.concat(chunks).toString()
            }));
        });
        return;
    }

    res.setHeader('set-cookie', [ 'a=1', 'b=2' ]);
    res.end('hello world');
}

async function startServer() {
    const server = http.createServer(handle);
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    return {
        url: 'http://127.0.0.1:' + server.address().port,
        close() {
            server.closeAllConnections();
            return new Promise(resolve => server.close(resolve));
        }
    };
}

async function closedPortUrl() {
    const server = http.createServer();
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port;
    await new Promise(resolve => server.close(resolve));
    return url;
}

function sink() {
    const chunks = [];
    const writable = new Writable({
        write(chunk, encoding, callback) {
            chunks.push(Buffer.from(chunk));
            callback();
        }
    });
    writable.done = new Promise((resolve, reject) => {
        writable.on('finish', () => resolve(Buffer.concat(chunks).toString()));
        writable.on('error', reject);
    });
    return writable;
}

module.exports = { startServer, closedPortUrl, sink };
