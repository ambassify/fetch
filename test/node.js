const assert = require('assert');
const mock = require('mock-require');
const nodeFetch = require('node-fetch');
const { startServer, warningsDuring } = require('./helpers');

describe('node', () => {

    let server;
    const backupEnv = process.env;

    function load(mode) {
        if (mode)
            process.env.AMBASSIFY_FETCH_MODE = mode;
        return mock.reRequire('..');
    }

    before(async () => {
        server = await startServer();
    });

    after(() => server.close());

    beforeEach(() => {
        process.env = Object.assign({}, backupEnv, { APP_NAME: 'Test 123 (test)' });
        delete process.env.WORKER_NAME;
        delete process.env.AMBASSIFY_FETCH_MODE;
        mock('uuid', { v4: () => 'uuid-v4-1234' });
    });

    afterEach(() => {
        process.env = backupEnv;
        mock.stopAll();
    });

    it('should set identification headers', async () => {
        const fetch = load();

        const headers = await (await fetch(server.url)).json();

        assert.strictEqual(headers['user-agent'], 'Ambassify Test 123 (test) - dev@ambassify.com');
        assert.strictEqual(headers['x-request-id'], 'test-123-test+uuid-v4-1234');
    });

    it('should let the caller override the user-agent', async () => {
        const fetch = load();

        const headers = await (await fetch(server.url, { headers: { 'user-agent': 'custom' } })).json();

        assert.strictEqual(headers['user-agent'], 'custom');
    });

    it('should use node-fetch without warnings in compat mode', async () => {
        const codes = await warningsDuring(async () => {
            const fetch = load('compat');
            const res = await fetch(server.url, { timeout: 1000 });

            assert.ok(res instanceof nodeFetch.Response);
            await res.buffer();
        });

        assert.deepStrictEqual(codes, []);
    });

    it('should warn about an unknown mode and use the default mode', async () => {
        let res;
        const codes = await warningsDuring(async () => {
            const fetch = load('nodefetch');
            res = await fetch(server.url);
        });

        assert.deepStrictEqual(codes, [ 'AFETCH_MODE_UNKNOWN' ]);
        assert.ok(!(res instanceof nodeFetch.Response));
    });

});
