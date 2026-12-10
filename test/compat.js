const assert = require('assert');
const fs = require('fs');
const path = require('path');
const util = require('util');
const stream = require('stream');
const { spawnSync } = require('child_process');
const EventEmitter = require('events');
const mock = require('mock-require');
const FormData = require('form-data');
const nodeFetch = require('node-fetch');
const { startServer, closedPortUrl, sink } = require('./helpers/server');
const { recordWarnings, here } = require('./helpers/warnings');

const ROOT = fs.realpathSync(path.resolve(__dirname, '..'));
const SERVED = 'hello world';
const CODES = [
    'AFETCH_TIMEOUT', 'AFETCH_AGENT', 'AFETCH_SIZE', 'AFETCH_COMPRESS', 'AFETCH_FOLLOW', 'AFETCH_HWM',
    'AFETCH_INSECURE_PARSER', 'AFETCH_FORM_DATA', 'AFETCH_METHOD_CASE', 'AFETCH_NODE_STREAM', 'AFETCH_BUFFER',
    'AFETCH_TEXT_CONVERTED', 'AFETCH_HEADERS_RAW', 'AFETCH_RES_SIZE', 'AFETCH_RES_TIMEOUT', 'AFETCH_ERR_TYPE',
    'AFETCH_ERR_ERRNO'
];

const noop = () => {};
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const settle = promise => promise.then(value => ({ value }), error => ({ error: error.message }));
const rejection = promise => promise.then(() => assert.fail('request should reject'), err => err);
const readAll = async readable => Buffer.concat(await readable.toArray()).toString();

function assertWarnedAt(warning, code, feature, at) {
    assert.strictEqual(warning.name, 'DeprecationWarning');
    assert.strictEqual(warning.code, code);
    assert.ok(CODES.includes(code));
    assert.ok(warning.message.includes(feature), `"${warning.message}" names ${feature}`);
    assert.ok(warning.message.includes(at), `"${warning.message}" points at ${at}`);

    const outsideTests = warning.message.split(path.join(ROOT, 'test') + path.sep).join('');
    assert.ok(!outsideTests.includes(ROOT + path.sep), `"${warning.message}" names no file of this package`);
}

function assertWarnedOnce(warnings, code, feature, at) {
    assert.deepStrictEqual(warnings.map(w => w.code), [ code ]);
    assertWarnedAt(warnings[0], code, feature, at);
}

describe('compat', () => {

    let fetch, server, url, warnings;
    const backupMode = process.env.AMBASSIFY_FETCH_MODE;

    async function get(pathname = '/hello') {
        const res = await fetch(url + pathname);
        assert.ok(res instanceof nodeFetch.Response, 'compat mode serves node-fetch responses');
        return res;
    }

    before(async () => {
        server = await startServer();
        url = server.url;
        warnings = recordWarnings();
        mock('uuid', { v4: () => 'uuid-v4-1234' });
        process.env.AMBASSIFY_FETCH_MODE = 'compat-warn';
        fetch = mock.reRequire(ROOT);
    });

    after(async () => {
        if (backupMode === undefined)
            delete process.env.AMBASSIFY_FETCH_MODE;
        else
            process.env.AMBASSIFY_FETCH_MODE = backupMode;
        mock.stopAll();
        warnings.stop();
        await server.close();
    });

    beforeEach(() => warnings.take());

    describe('request options', () => {
        const cases = [
            [ 'timeout', 'AFETCH_TIMEOUT', () => fetch(url + '/hello', { timeout: 1000 }), here() ],
            [ 'agent', 'AFETCH_AGENT', () => fetch(url + '/hello', { agent: () => undefined }), here() ],
            [ 'size', 'AFETCH_SIZE', () => fetch(url + '/hello', { size: 1000 }), here() ],
            [ 'compress', 'AFETCH_COMPRESS', () => fetch(url + '/hello', { compress: true }), here() ],
            [ 'follow', 'AFETCH_FOLLOW', () => fetch(url + '/hello', { follow: 5 }), here() ],
            [ 'highWaterMark', 'AFETCH_HWM', () => fetch(url + '/hello', { highWaterMark: 16384 }), here() ],
            [ 'insecureHTTPParser', 'AFETCH_INSECURE_PARSER', () => fetch(url + '/hello', { insecureHTTPParser: true }), here() ],
            [ 'timeout', 'AFETCH_TIMEOUT', () => fetch(url + '/hello', { timeout: undefined }), here(), 'set to undefined' ]
        ];

        cases.forEach(([ option, code, request, at, label = '' ]) => {
            it(`warns once for the "${option}" option ${label}`, async () => {
                await (await request()).text();
                assertWarnedOnce(await warnings.take(), code, `"${option}"`, at);
            });
        });

        it('still applies node-fetch options', async () => {
            const err = await rejection(fetch(url + '/slow', { timeout: 20 }));

            assert.ok(err instanceof nodeFetch.FetchError);
            assert.strictEqual(err.type, 'request-timeout');
        });

        it('warns once for a form-data body and still sends it as multipart', async () => {
            const form = new FormData();
            form.append('a', 'b');

            const at = here(); const res = await fetch(url + '/echo', { method: 'POST', body: form });
            const echo = await res.json();

            assertWarnedOnce(await warnings.take(), 'AFETCH_FORM_DATA', 'form-data', at);
            assert.match(echo.headers['content-type'], /^multipart\/form-data;\s*boundary=/);
            assert.match(echo.body, /name="a"\r\n\r\nb\r\n/);
        });
    });

    describe('request method', () => {
        const cases = [
            [ 'patch', '"patch"', () => fetch(url + '/echo', { method: 'patch' }), here() ],
            [ 'Patch', 'Patch', () => fetch(url + '/echo', { method: 'Patch' }), here() ],
            [ 'propfind', 'propfind', () => fetch(url + '/echo', { method: 'propfind' }), here() ]
        ];

        cases.forEach(([ method, feature, request, at ]) => {
            it(`warns once for method "${method}" and sends it upper-cased`, async () => {
                const echo = await (await request()).json();

                assertWarnedOnce(await warnings.take(), 'AFETCH_METHOD_CASE', feature, at);
                assert.strictEqual(echo.method, method.toUpperCase());
            });
        });

        it('does not warn for methods builtin fetch normalises', async () => {
            for (const method of [ 'delete', 'get', 'PATCH', '', undefined ])
                await (await fetch(url + '/echo', { method })).text();

            assert.deepStrictEqual(await warnings.take(), []);
        });

        it('rejects a non-string method like node-fetch, without warning', async () => {
            let pending;
            assert.doesNotThrow(() => { pending = fetch(url + '/echo', { method: 5 }); });

            const err = await rejection(pending);
            const plain = await rejection(nodeFetch(url + '/echo', { method: 5 }));

            assert.ok(err instanceof TypeError);
            assert.strictEqual(err.message, plain.message);
            assert.deepStrictEqual(await warnings.take(), []);
        });
    });

    describe('response body methods', () => {
        const returnsBody = (out, body) => assert.strictEqual(out, body);
        const viaPrototype = (method, ...args) => (out, body) =>
            assert.deepStrictEqual(out, stream.Readable.prototype[method].call(body, ...args));
        const readsServed = async out => {
            assert.ok(out instanceof stream.Readable);
            assert.strictEqual(await readAll(out), SERVED);
        };

        // [method, call, call site, check]; checks without a fixed result compare with a plain node-fetch body.
        const cases = [
            [ 'pipe', (b, w) => b.pipe(w), here() ],
            [ 'unpipe', b => b.unpipe(), here() ],
            [ 'on', b => b.on('afetch-test', noop), here() ],
            [ 'once', b => b.once('afetch-test', noop), here() ],
            [ 'addListener', b => b.addListener('afetch-test', noop), here() ],
            [ 'off', b => b.off('afetch-test', noop), here() ],
            [ 'removeListener', b => b.removeListener('afetch-test', noop), here() ],
            [ 'read', b => b.read(), here() ],
            [ 'setEncoding', b => b.setEncoding('utf8'), here() ],
            [ 'pause', b => b.pause(), here() ],
            [ 'resume', b => b.resume(), here() ],
            [ 'isPaused', b => b.isPaused(), here() ],
            [ 'destroy', b => b.destroy(), here() ],
            [ 'wrap', (b, w, ee) => b.wrap(ee), here() ],
            [ 'toArray', b => b.toArray(), here(), async out => assert.strictEqual(Buffer.concat(await out).toString(), SERVED) ],
            [ 'map', b => b.map(c => c), here(), readsServed ],
            [ 'filter', b => b.filter(() => true), here(), readsServed ],
            [ 'forEach', b => b.forEach(() => {}), here(), async out => assert.strictEqual(await out, undefined) ],
            [ 'reduce', b => b.reduce((n, c) => n + c.length, 0), here(), async out => assert.strictEqual(await out, 11) ],
            [ 'some', b => b.some(() => false), here(), async out => assert.strictEqual(await out, false) ],
            [ 'every', b => b.every(() => true), here(), async out => assert.strictEqual(await out, true) ],
            [ 'find', b => b.find(() => false), here(), async out => assert.strictEqual(await out, undefined) ],
            [ 'flatMap', b => b.flatMap(c => [ c ]), here(), readsServed ],
            [ 'take', b => b.take(1), here(), async out => {
                const prefix = await readAll(out);
                assert.ok(prefix.length > 0 && SERVED.startsWith(prefix), prefix);
            } ],
            [ 'drop', b => b.drop(0), here(), readsServed ],
            [ 'iterator', b => b.iterator(), here(), out => assert.strictEqual(typeof out.next, 'function') ],
            [ 'compose', b => b.compose(async function* (src) { for await (const c of src) yield c; }), here(), readsServed ],
            [ 'prependListener', b => b.prependListener('afetch-test', noop), here(), returnsBody ],
            [ 'prependOnceListener', b => b.prependOnceListener('afetch-test', noop), here(), returnsBody ],
            [ 'removeAllListeners', b => b.removeAllListeners('afetch-test'), here(), returnsBody ],
            [ 'listeners', b => b.listeners('afetch-test'), here(), viaPrototype('listeners', 'afetch-test') ],
            [ 'listenerCount', b => b.listenerCount('afetch-test'), here(), viaPrototype('listenerCount', 'afetch-test') ],
            [ 'rawListeners', b => b.rawListeners('afetch-test'), here(), viaPrototype('rawListeners', 'afetch-test') ],
            [ 'eventNames', b => b.eventNames(), here(), viaPrototype('eventNames') ],
            [ 'setMaxListeners', b => b.setMaxListeners(20), here(), returnsBody ],
            [ 'getMaxListeners', b => b.getMaxListeners(), here(), viaPrototype('getMaxListeners') ]
        ];

        cases.forEach(([ method, call, at, check ]) => {
            it(`warns once for res.body.${method}() and keeps its result`, async () => {
                const res = await get();
                const w = sink();
                const ee = new EventEmitter();
                await pause(20);

                const out = call(res.body, w, ee);

                if (check) {
                    await check(out, res.body);
                } else {
                    const plain = await nodeFetch(url + '/hello');
                    const plainSink = sink();
                    await pause(20);
                    const plainOut = call(plain.body, plainSink, new EventEmitter());

                    if (plainOut === plain.body)
                        assert.strictEqual(out, res.body);
                    else if (plainOut === plainSink)
                        assert.strictEqual(out, w);
                    else
                        assert.deepStrictEqual(out, plainOut);
                }

                assertWarnedOnce(await warnings.take(), 'AFETCH_NODE_STREAM', `res.body.${method}(`, at);
            });
        });

        it('does not warn for emit() and unshift()', async () => {
            const res = await get();

            res.body.emit('afetch-test');
            res.body.unshift(Buffer.alloc(0));

            assert.deepStrictEqual(await warnings.take(), []);
        });
    });

    describe('response methods and fields', () => {
        it('warns once for res.buffer() and resolves the served bytes', async () => {
            const res = await get();

            const at = here(); const out = await res.buffer();

            assert.ok(Buffer.isBuffer(out));
            assert.strictEqual(out.toString(), SERVED);
            assertWarnedOnce(await warnings.take(), 'AFETCH_BUFFER', 'res.buffer()', at);
        });

        it('warns once for res.textConverted() and settles like node-fetch', async () => {
            const res = await get();
            const plain = await nodeFetch(url + '/hello');

            const at = here(); const out = await settle(res.textConverted());

            assert.deepStrictEqual(out, await settle(plain.textConverted()));
            assertWarnedOnce(await warnings.take(), 'AFETCH_TEXT_CONVERTED', 'res.textConverted()', at);
        });

        it('warns once for res.headers.raw() and returns node-fetch raw headers', async () => {
            const res = await get();
            const plain = await nodeFetch(url + '/hello');

            const at = here(); const out = res.headers.raw();

            assert.deepStrictEqual(out, plain.headers.raw());
            assertWarnedOnce(await warnings.take(), 'AFETCH_HEADERS_RAW', 'headers.raw()', at);
        });

        it('warns once for res.size and res.timeout and returns their values', async () => {
            const res = await get();

            const atSize = here(); const size = res.size;
            const atTimeout = here(); const timeout = res.timeout;

            assert.strictEqual(size, 0);
            assert.strictEqual(timeout, 0);
            const [ sizeWarning, timeoutWarning, ...rest ] = await warnings.take();
            assert.deepStrictEqual(rest, []);
            assertWarnedAt(sizeWarning, 'AFETCH_RES_SIZE', 'res.size', atSize);
            assertWarnedAt(timeoutWarning, 'AFETCH_RES_TIMEOUT', 'res.timeout', atTimeout);
        });

        it('returns the size option from res.size', async () => {
            const res = await fetch(url + '/hello', { size: 1000 });

            assert.strictEqual(res.size, 1000);
        });

        it('keeps res keys and JSON like node-fetch, and res.size assignable', async () => {
            const res = await get();
            const plain = await nodeFetch(url + '/hello');

            assert.deepStrictEqual(Object.keys(res), Object.keys(plain));
            assert.strictEqual(JSON.stringify(res), JSON.stringify(plain));
            assert.deepStrictEqual(await warnings.take(), []);

            assert.strictEqual(Reflect.set(res, 'size', 5), true);
            assert.strictEqual(res.size, 5);
        });
    });

    describe('errors', () => {
        let refusedUrl;

        before(async () => {
            refusedUrl = await closedPortUrl();
        });

        it('warns once for err.type and err.errno on a system error', async () => {
            const err = await rejection(fetch(refusedUrl));
            const plain = await rejection(nodeFetch(refusedUrl));

            assert.ok(err instanceof nodeFetch.FetchError);
            assert.deepStrictEqual([ err.name, err.message, err.code ], [ plain.name, plain.message, plain.code ]);
            assert.deepStrictEqual(await warnings.take(), []);

            const atType = here(); const type = err.type;
            const atErrno = here(); const errno = err.errno;

            assert.strictEqual(type, 'system');
            assert.strictEqual(errno, 'ECONNREFUSED');
            const [ typeWarning, errnoWarning, ...rest ] = await warnings.take();
            assert.deepStrictEqual(rest, []);
            assertWarnedAt(typeWarning, 'AFETCH_ERR_TYPE', 'err.type', atType);
            assertWarnedAt(errnoWarning, 'AFETCH_ERR_ERRNO', 'err.errno', atErrno);
        });

        it('warns once for err.type on a timeout and has no errno', async () => {
            const err = await rejection(fetch(url + '/slow', { timeout: 20 }));
            await warnings.take();

            const at = here(); const type = err.type;

            assert.strictEqual(type, 'request-timeout');
            assert.strictEqual('errno' in err, false);
            assertWarnedOnce(await warnings.take(), 'AFETCH_ERR_TYPE', 'err.type', at);
        });

        const keyedFailures = [
            [ 'a system error', () => refusedUrl, undefined ],
            [ 'a timeout', () => url + '/slow', { timeout: 20 } ]
        ];
        keyedFailures.forEach(([ label, target, options ]) => {
            it(`keeps error keys and JSON like node-fetch for ${label}`, async () => {
                const err = await rejection(fetch(target(), options));
                const plain = await rejection(nodeFetch(target(), options));
                await warnings.take();

                assert.deepStrictEqual(Object.keys(err), Object.keys(plain));
                assert.strictEqual(JSON.stringify(err), JSON.stringify(plain));
                assert.deepStrictEqual(await warnings.take(), []);
            });
        });

        it('keeps err.type and err.errno assignable', async () => {
            const err = await rejection(fetch(refusedUrl));
            assert.ok(err instanceof nodeFetch.FetchError, 'compat mode rejects with node-fetch errors');

            assert.strictEqual(Reflect.set(err, 'type', 'x'), true);
            assert.strictEqual(Reflect.set(err, 'errno', 'y'), true);

            assert.strictEqual(err.type, 'x');
            assert.strictEqual(err.errno, 'y');
        });
    });

    describe('portable usage', () => {
        const pipeline = util.promisify(stream.pipeline);
        const cases = [
            [ 'res.json()', res => res.json(), '/json' ],
            [ 'res.text()', res => res.text() ],
            [ 'res.arrayBuffer()', res => res.arrayBuffer() ],
            [ 'res.blob()', res => res.blob() ],
            [ 'res.clone()', res => res.clone() ],
            [ 'res.clone().text()', res => res.clone().text() ],
            [ 'for await over res.body', async res => { for await (const c of res.body) void c; } ],
            [ 'stream.pipeline', res => pipeline(res.body, sink()) ],
            [ 'stream/promises pipeline', res => require('stream/promises').pipeline(res.body, sink()) ],
            [ 'Readable.toWeb', async res => {
                const reader = stream.Readable.toWeb(res.body).getReader();
                while (!(await reader.read()).done);
            } ],
            [ 'Readable.from', async res => { for await (const c of stream.Readable.from(res.body)) void c; } ],
            [ 'headers.get() and spread', res => [ res.headers.get('content-length'), ...res.headers ] ],
            [ 'JSON.stringify(res)', res => JSON.stringify(res) ],
            [ 'util.inspect(res)', res => util.inspect(res) ]
        ];

        cases.forEach(([ label, use, pathname ]) => {
            it(`does not warn for ${label}`, async () => {
                await use(await get(pathname));

                assert.deepStrictEqual(await warnings.take(), []);
            });
        });

        it('does not warn when serialising or reading portable error fields', async () => {
            const err = await rejection(fetch(await closedPortUrl()));
            assert.ok(err instanceof nodeFetch.FetchError, 'compat mode rejects with node-fetch errors');

            JSON.stringify(err);
            util.inspect(err);
            Object.assign({}, err);
            Object.keys(err);
            void [ err.message, err.name, err.code, err.stack ];

            assert.deepStrictEqual(await warnings.take(), []);
        });
    });

    describe('clones', () => {
        // [label, code, feature, call, call site, check]
        const cases = [
            [ 'c.buffer()', 'AFETCH_BUFFER', 'res.buffer()', res => res.clone().buffer(), here(), async out => assert.strictEqual((await out).toString(), SERVED) ],
            [ 'c.body.pipe()', 'AFETCH_NODE_STREAM', 'res.body.pipe(', (res, w) => res.clone().body.pipe(w), here(), async (out, w) => assert.strictEqual(await w.done, SERVED) ],
            [ 'res.body.pipe() after clone', 'AFETCH_NODE_STREAM', 'res.body.pipe(', (res, w) => res.clone() && res.body.pipe(w), here(), async (out, w) => assert.strictEqual(await w.done, SERVED) ],
            [ 'c.headers.raw()', 'AFETCH_HEADERS_RAW', 'headers.raw()', res => res.clone().headers.raw(), here(), noop ],
            [ 'c.clone().buffer()', 'AFETCH_BUFFER', 'res.buffer()', res => res.clone().clone().buffer(), here(), async out => assert.strictEqual((await out).toString(), SERVED) ],
            [ 'c.size', 'AFETCH_RES_SIZE', 'res.size', res => res.clone().size, here(), out => assert.strictEqual(out, 0) ]
        ];

        cases.forEach(([ label, code, feature, call, at, check ]) => {
            it(`warns once for ${label} on a clone`, async () => {
                const res = await get();
                const w = sink();

                const out = call(res, w);
                await check(out, w);

                assertWarnedOnce(await warnings.take(), code, feature, at);
            });
        });

        it('returns node-fetch clones with the same keys', async () => {
            const clone = (await get()).clone();
            const plain = (await nodeFetch(url + '/hello')).clone();

            assert.ok(clone instanceof nodeFetch.Response);
            assert.deepStrictEqual(Object.keys(clone), Object.keys(plain));
        });
    });

    describe('call sites', () => {
        it('warns once per call site', async () => {
            const responses = [ await get(), await get(), await get() ];
            const fourth = await get();

            const atLoop = here(); for (const res of responses) await res.buffer();
            assertWarnedOnce(await warnings.take(), 'AFETCH_BUFFER', 'res.buffer()', atLoop);

            const atFourth = here(); await fourth.buffer();
            assertWarnedOnce(await warnings.take(), 'AFETCH_BUFFER', 'res.buffer()', atFourth);
        });

        it('warns once per code on a shared line', async () => {
            const res = await get();

            const at = here(); res.headers.raw(); await res.buffer();

            const byCode = (await warnings.take()).sort((a, b) => a.code.localeCompare(b.code));
            assert.deepStrictEqual(byCode.map(w => w.code), [ 'AFETCH_BUFFER', 'AFETCH_HEADERS_RAW' ]);
            assertWarnedAt(byCode[0], 'AFETCH_BUFFER', 'res.buffer()', at);
            assertWarnedAt(byCode[1], 'AFETCH_HEADERS_RAW', 'headers.raw()', at);
        });

        it('returns member values when read inside an Error.prepareStackTrace hook', async () => {
            const refusedUrl = await closedPortUrl();
            const res = await get();
            const err = await rejection(fetch(refusedUrl));
            const plain = await nodeFetch(url + '/hello');
            const plainErr = await rejection(nodeFetch(refusedUrl));
            const { prepareStackTrace } = Error;
            const read = {};

            // V8 ignores a prepareStackTrace override made while one is already running.
            Error.prepareStackTrace = () => {
                try {
                    read.size = res.size;
                    read.on = res.body.on('afetch-test', noop);
                    read.type = err.type;
                } catch (error) {
                    read.error = error;
                }
                return 'hooked';
            };
            let stack;
            try {
                stack = new Error('probe').stack;
            } finally {
                Error.prepareStackTrace = prepareStackTrace;
            }

            assert.strictEqual(stack, 'hooked');
            assert.ifError(read.error);
            assert.strictEqual(read.size, plain.size);
            assert.strictEqual(read.on, res.body);
            assert.strictEqual(plain.body.on('afetch-test', noop), plain.body);
            assert.strictEqual(read.type, plainErr.type);
        });
    });

    describe('node-fetch parity', () => {
        const pipeline = util.promisify(stream.pipeline);
        const snapshot = res => ({
            status: res.status,
            headers: [ ...res.headers ],
            keys: [ Object.keys(res), Object.keys(res.headers), Object.keys(res.body) ]
        });
        const pipedBytes = async res => {
            const w = sink();
            res.body.pipe(w);
            return w.done;
        };
        const iteratedBytes = async res => {
            const chunks = [];
            for await (const c of res.body) chunks.push(c);
            return Buffer.concat(chunks).toString();
        };
        const pipelinedBytes = async res => {
            const w = sink();
            await pipeline(res.body, w);
            return w.done;
        };

        const responses = [
            [ 'pipe to a writable', pipedBytes ],
            [ 'json()', res => res.json() ],
            [ 'buffer()', async res => (await res.buffer()).toString() ],
            [ 'for await', iteratedBytes ],
            [ 'stream.pipeline', pipelinedBytes ]
        ];

        responses.forEach(([ label, consume ]) => {
            it(`returns what node-fetch returns for ${label}`, async () => {
                const pathname = label === 'json()' ? '/json' : '/hello';
                const run = async request => {
                    const res = await request(url + pathname);
                    const before = snapshot(res);
                    return Object.assign(before, { body: await consume(res) });
                };

                const compat = await run(target => get(target.slice(url.length)));
                const plain = await run(nodeFetch);

                assert.deepStrictEqual(compat, plain);
            });
        });

        const rejections = [
            [ 'a timeout rejection', () => url + '/slow', { timeout: 20 } ],
            [ 'an ECONNREFUSED rejection', () => closedPortUrl(), undefined ]
        ];
        rejections.forEach(([ label, target, options ]) => {
            it(`rejects like node-fetch for ${label}`, async () => {
                const failingUrl = await target();
                const describeError = err => ({
                    instance: err instanceof nodeFetch.FetchError,
                    fields: [ err.name, err.message, err.type, err.code, err.errno ],
                    keys: Object.keys(err)
                });

                const compat = describeError(await rejection(fetch(failingUrl, options)));
                const plain = describeError(await rejection(nodeFetch(failingUrl, options)));

                assert.deepStrictEqual(compat, plain);
            });
        });
    });

    describe('process flags', () => {
        const runFixture = flag => spawnSync(process.execPath, [ flag, path.join(__dirname, 'fixtures', 'compat-buffer.cjs') ], {
            cwd: ROOT,
            encoding: 'utf8',
            timeout: 10000,
            env: { PATH: process.env.PATH, AMBASSIFY_FETCH_MODE: 'compat-warn' }
        });

        it('stays silent under --no-deprecation', function() {
            this.timeout(10000);
            const child = runFixture('--no-deprecation');

            assert.strictEqual(child.status, 0, 'stderr: ' + child.stderr);
            assert.ok(!child.stderr.includes('AFETCH_'), 'stderr: ' + child.stderr);
        });

        it('fails under --throw-deprecation', function() {
            this.timeout(10000);
            const child = runFixture('--throw-deprecation');

            assert.notStrictEqual(child.status, 0);
            assert.ok(child.stderr.includes('AFETCH_BUFFER'), 'stderr: ' + child.stderr);
        });
    });

});
