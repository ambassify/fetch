const assert = require('assert');
const path = require('path');
const { Readable } = require('stream');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const mock = require('mock-require');
const FormData = require('form-data');
const nodeFetch = require('node-fetch');
const { startServer, closedPortUrl, sink } = require('./helpers/server');
const { recordWarnings } = require('./helpers/warnings');

const PKG = path.resolve(__dirname, '..');
const FETCH_DESCRIPTOR = Object.getOwnPropertyDescriptor(global, 'fetch');

const OPTION_INPUTS = [
    { timeout: 1000 },
    { agent: () => undefined },
    { size: 1000 },
    { compress: true },
    { follow: 5 },
    { highWaterMark: 16384 },
    { insecureHTTPParser: true },
    { timeout: undefined }
];

const noop = () => {};

const BODY_METHODS = [
    [ 'pipe', () => [ sink() ] ],
    [ 'unpipe', () => [] ],
    [ 'on', () => [ 'afetch-test', noop ] ],
    [ 'once', () => [ 'afetch-test', noop ] ],
    [ 'addListener', () => [ 'afetch-test', noop ] ],
    [ 'off', () => [ 'afetch-test', noop ] ],
    [ 'removeListener', () => [ 'afetch-test', noop ] ],
    [ 'read', () => [] ],
    [ 'setEncoding', () => [ 'utf8' ] ],
    [ 'pause', () => [] ],
    [ 'resume', () => [] ],
    [ 'isPaused', () => [] ],
    [ 'destroy', () => [] ],
    [ 'wrap', () => [ new EventEmitter() ] ],
    [ 'toArray', () => [] ],
    [ 'map', () => [ c => c ] ],
    [ 'filter', () => [ () => true ] ],
    [ 'forEach', () => [ noop ] ],
    [ 'reduce', () => [ (n, c) => n + c.length, 0 ] ],
    [ 'some', () => [ () => false ] ],
    [ 'every', () => [ () => true ] ],
    [ 'find', () => [ () => false ] ],
    [ 'flatMap', () => [ c => [ c ] ] ],
    [ 'take', () => [ 1 ] ],
    [ 'drop', () => [ 0 ] ],
    [ 'iterator', () => [] ],
    [ 'compose', () => [ async function* (src) { for await (const c of src) yield c; } ] ],
    [ 'prependListener', () => [ 'afetch-test', noop ] ],
    [ 'prependOnceListener', () => [ 'afetch-test', noop ] ],
    [ 'removeAllListeners', () => [ 'afetch-test' ] ],
    [ 'listeners', () => [ 'afetch-test' ] ],
    [ 'listenerCount', () => [ 'afetch-test' ] ],
    [ 'rawListeners', () => [ 'afetch-test' ] ],
    [ 'eventNames', () => [] ],
    [ 'setMaxListeners', () => [ 20 ] ],
    [ 'getMaxListeners', () => [] ]
];

function formBody() {
    const form = new FormData();
    form.append('a', 'b');
    return form;
}

async function readErrorFields(fetch, url, options) {
    const err = await fetch(url, options).then(() => assert.fail('request should reject'), e => e);
    return [ err.type, err.errno ];
}

async function exerciseNodeFetchOnlyFeatures(fetch, url) {
    for (const options of OPTION_INPUTS)
        await (await fetch(url + '/hello', options)).text();

    await (await fetch(url + '/echo', { method: 'POST', body: formBody() })).text();

    for (const method of [ 'patch', 'Patch', 'propfind' ])
        await (await fetch(url + '/echo', { method })).text();

    for (const [ method, args ] of BODY_METHODS) {
        const res = await fetch(url + '/hello');
        const out = res.body[method](...args());
        if (out && typeof out.then === 'function')
            await out;
    }

    const res = await fetch(url + '/hello');
    res.headers.raw();
    void res.size;
    void res.timeout;
    await res.buffer();
    await (await fetch(url + '/hello')).textConverted().catch(noop);

    const original = await fetch(url + '/hello');
    const clone = original.clone();
    clone.headers.raw();
    void clone.size;
    await clone.clone().buffer();
    original.body.pipe(sink());
    clone.body.pipe(sink());
    await (await fetch(url + '/hello')).clone().buffer();

    await readErrorFields(fetch, await closedPortUrl());
    await readErrorFields(fetch, url + '/slow', { timeout: 20 });
}

describe('node', () => {

    let server, url, warnings;
    const backupEnv = process.env;

    function load(mode) {
        if (mode !== undefined)
            process.env.AMBASSIFY_FETCH_MODE = mode;

        return mock.reRequire(PKG);
    }

    function runFixture(fixture, flag, mode) {
        return spawnSync(process.execPath, [ flag, path.join(__dirname, 'fixtures', fixture) ], {
            cwd: PKG,
            encoding: 'utf8',
            timeout: 10000,
            env: { PATH: backupEnv.PATH, AMBASSIFY_FETCH_MODE: mode }
        });
    }

    before(async () => {
        server = await startServer();
        url = server.url;
        warnings = recordWarnings();
    });

    after(async () => {
        warnings.stop();
        await server.close();
    });

    beforeEach(async () => {
        process.env = Object.assign({}, backupEnv);
        delete process.env.AMBASSIFY_FETCH_MODE;
        delete process.env.WORKER_NAME;
        process.env.APP_NAME = 'Test 123 (test)';
        mock.stopAll();
        mock('uuid', { v4: () => 'uuid-v4-1234' });
        await warnings.take();
    });

    afterEach(() => {
        process.env = backupEnv;
        Object.defineProperty(global, 'fetch', FETCH_DESCRIPTOR);
        mock.stopAll();
    });

    it('uses global fetch when the mode is unset', async () => {
        const fetch = load();
        const res = await fetch(url + '/hello');

        assert.ok(res.body instanceof global.ReadableStream);
        assert.strictEqual(res.buffer, undefined);
    });

    it('falls back to node-fetch when global fetch is missing', async () => {
        delete global.fetch;
        const fetch = load();
        const res = await fetch(url + '/hello');

        assert.ok(res.body instanceof Readable);
        assert.strictEqual(typeof res.buffer, 'function');
    });

    const modes = [ undefined, 'compat' ];
    modes.forEach(mode => {
        it(`sends identification headers and streams bodies (mode ${mode})`, async () => {
            const fetch = load(mode);

            const res = await fetch(url + '/echo');
            if (mode === 'compat')
                assert.ok(res instanceof nodeFetch.Response, 'compat mode serves node-fetch responses');

            const { headers } = await res.json();
            assert.strictEqual(headers['user-agent'], 'Ambassify Test 123 (test) - dev@ambassify.com');
            assert.strictEqual(headers['x-request-id'], 'test-123-test+uuid-v4-1234');

            const custom = await (await fetch(url + '/echo', { headers: { 'user-agent': 'custom' } })).json();
            assert.strictEqual(custom.headers['user-agent'], 'custom');

            const posted = await fetch(url + '/echo', { method: 'POST', body: Readable.from([ 'streamed body' ]) });
            assert.strictEqual((await posted.json()).body, 'streamed body');
        });
    });

    it('emits no warnings in default mode when node-fetch serves the request', async () => {
        delete global.fetch;
        const fetch = load();

        await exerciseNodeFetchOnlyFeatures(fetch, url);

        assert.deepStrictEqual(await warnings.take(), []);
    });

    it('emits no warnings in default mode on builtin fetch', async () => {
        const fetch = load();

        for (const options of OPTION_INPUTS)
            await (await fetch(url + '/hello', options)).text();
        await (await fetch(url + '/echo', { method: 'POST', body: formBody() })).text();
        await readErrorFields(fetch, await closedPortUrl());

        assert.deepStrictEqual(await warnings.take(), []);
    });

    it('serves node-fetch in compat mode without touching global fetch', async () => {
        const builtin = global.fetch;
        const spy = (...args) => {
            spy.calls++;
            return builtin(...args);
        };
        spy.calls = 0;
        global.fetch = spy;

        const fetch = load('compat');
        const res = await fetch(url + '/hello');

        assert.ok(res instanceof nodeFetch.Response);
        assert.ok(res.body instanceof Readable);
        assert.strictEqual(typeof res.buffer, 'function');
        assert.strictEqual(spy.calls, 0);
        assert.strictEqual(global.fetch, spy);
    });

    it('serves node-fetch in compat mode without global fetch and warns', async () => {
        delete global.fetch;
        const fetch = load('compat');
        const res = await fetch(url + '/hello', { timeout: 1000 });

        assert.ok(res instanceof nodeFetch.Response);
        assert.ok(res.body instanceof Readable);
        assert.strictEqual(typeof res.buffer, 'function');
        assert.deepStrictEqual((await warnings.take()).map(w => w.code), [ 'AFETCH_TIMEOUT' ]);
    });

    it('ignores a mode set after the module loaded', async () => {
        const fetch = load();
        process.env.AMBASSIFY_FETCH_MODE = 'compat';

        const res = await fetch(url + '/hello');

        assert.ok(res.body instanceof global.ReadableStream);
    });

    it('keeps compat mode when the variable is removed after load', async () => {
        const fetch = load('compat');
        delete process.env.AMBASSIFY_FETCH_MODE;

        const res = await fetch(url + '/hello');

        assert.ok(res instanceof nodeFetch.Response);
    });

    it('treats an empty mode as unset', async () => {
        const fetch = load('');
        const res = await fetch(url + '/hello');

        assert.ok(res.body instanceof global.ReadableStream);
        assert.strictEqual(res.buffer, undefined);
        assert.deepStrictEqual(await warnings.take(), []);
    });

    const unknownModes = [ 'nodefetch', 'COMPAT', ' compat', 'compat ', ' ' ];
    unknownModes.forEach(mode => {
        it(`warns once and falls back to default mode for unknown mode ${JSON.stringify(mode)}`, async () => {
            const fetch = load(mode);
            const loaded = await warnings.take();

            assert.deepStrictEqual(loaded.map(w => [ w.name, w.code ]), [ [ 'Warning', 'AFETCH_MODE_UNKNOWN' ] ]);
            assert.ok(loaded[0].message.includes('AMBASSIFY_FETCH_MODE'), loaded[0].message);
            assert.ok(loaded[0].message.includes('compat'), loaded[0].message);

            const res = await fetch(url + '/hello');
            assert.ok(res.body instanceof global.ReadableStream);
            for (const options of OPTION_INPUTS)
                await (await fetch(url + '/hello', options)).text();
            assert.deepStrictEqual(await warnings.take(), []);
        });
    });

    it('warns again for an unknown mode on every module load', async () => {
        load('nodefetch');
        load('nodefetch');

        assert.deepStrictEqual((await warnings.take()).map(w => w.code), [ 'AFETCH_MODE_UNKNOWN', 'AFETCH_MODE_UNKNOWN' ]);
    });

    const deprecationFlags = [ '--throw-deprecation', '--no-deprecation' ];
    deprecationFlags.forEach(flag => {
        it(`reports an unknown mode without failing under ${flag}`, function() {
            this.timeout(10000);
            const child = runFixture('require-only.cjs', flag, 'nodefetch');

            assert.strictEqual(child.status, 0, 'stderr: ' + child.stderr);
            assert.ok(child.stderr.includes('AFETCH_MODE_UNKNOWN'), 'stderr: ' + child.stderr);
        });
    });

});
