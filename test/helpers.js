const http = require('http');

const tick = () => new Promise(resolve => setImmediate(resolve));

// Responds with the request headers as JSON.
async function startServer() {
    const server = http.createServer((req, res) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(req.headers));
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

    return {
        url: `http://127.0.0.1:${server.address().port}`,
        close() {
            server.closeAllConnections();
            return new Promise(resolve => server.close(resolve));
        }
    };
}

// Returns the AFETCH_* warning codes emitted while fn runs; emitWarning delivers on a later tick.
async function warningsDuring(fn) {
    const codes = [];
    const listener = warning => {
        if (String(warning.code).startsWith('AFETCH_'))
            codes.push(warning.code);
    };

    process.on('warning', listener);
    try {
        await fn();
        await tick();
        await tick();
    } finally {
        process.removeListener('warning', listener);
    }

    return codes;
}

module.exports = { startServer, warningsDuring };
