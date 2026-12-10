const assert = require('assert');
const http = require('http');
const mock = require('mock-require');
const nodeFetch = require('node-fetch');
const { startServer, warningsDuring } = require('./helpers');

describe('compat-warn', () => {

    let fetch, server;

    before(async () => {
        server = await startServer();

        process.env.AMBASSIFY_FETCH_MODE = 'compat-warn';
        fetch = mock.reRequire('..');
        delete process.env.AMBASSIFY_FETCH_MODE;
    });

    after(() => server.close());

    it('should warn about node-fetch request options', async () => {
        const codes = await warningsDuring(() => fetch(server.url, { timeout: 1000 }));

        assert.deepStrictEqual(codes, [ 'AFETCH_TIMEOUT' ]);
    });

    it('should warn about node-fetch response members', async () => {
        const res = await fetch(server.url);
        assert.ok(res instanceof nodeFetch.Response);

        const codes = await warningsDuring(() => res.buffer());

        assert.deepStrictEqual(codes, [ 'AFETCH_BUFFER' ]);
    });

    it('should warn about node-fetch error fields', async () => {
        const closed = http.createServer();
        await new Promise(resolve => closed.listen(0, '127.0.0.1', resolve));
        const { port } = closed.address();
        await new Promise(resolve => closed.close(resolve));

        const err = await fetch(`http://127.0.0.1:${port}`).then(() => assert.fail('should reject'), e => e);
        const codes = await warningsDuring(() => err.type);

        assert.deepStrictEqual(codes, [ 'AFETCH_ERR_TYPE' ]);
    });

    it('should warn once per call site', async () => {
        const codes = await warningsDuring(async () => {
            for (let i = 0; i < 2; i++)
                await fetch(server.url, { timeout: 1000 });
        });

        assert.deepStrictEqual(codes, [ 'AFETCH_TIMEOUT' ]);
    });

    it('should not warn about portable usage', async () => {
        const codes = await warningsDuring(async () => {
            const res = await fetch(server.url);
            await res.json();
        });

        assert.deepStrictEqual(codes, []);
    });

});
